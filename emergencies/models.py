import secrets

from django.conf import settings
from django.db import models


class Building(models.Model):
    code = models.CharField(max_length=20, blank=True)  # official number, e.g. "BLDG 16"
    name = models.CharField(max_length=100)
    latitude = models.DecimalField(max_digits=9, decimal_places=6)
    longitude = models.DecimalField(max_digits=9, decimal_places=6)
    # An SOS within this distance (meters) of the point counts as inside this building.
    # Only used when the campus building outlines file is missing.
    radius_m = models.PositiveIntegerField(default=40)
    # The building's id in "Campus Eligtas/data/campus_buildings.geojson"
    # (properties.building_id). Empty for buildings added by hand.
    map_id = models.CharField(max_length=40, blank=True, db_index=True)
    created_at = models.DateTimeField(auto_now_add=True)

    def __str__(self):
        return f"{self.code} {self.name}".strip()


class Node(models.Model):
    CONNECTION_CHOICES = (
        ("online", "Online"),
        ("offline", "Offline"),
    )

    STATUS_CHOICES = (
        ("normal", "Normal"),
        ("monitoring", "Monitoring"),
        ("maintenance", "Maintenance"),
        ("disabled", "Disabled"),
    )

    node_id = models.CharField(max_length=20, primary_key=True)  # e.g., ELN-001
    sensors = models.JSONField(default=list)  # Example: ["Button", "Vibration", "GPS"]
    connection = models.CharField(max_length=20, choices=CONNECTION_CHOICES, default="offline")
    status = models.CharField(max_length=20, choices=STATUS_CHOICES, default="normal")
    last_update = models.DateTimeField(auto_now=True)

    # Last known GPS location, sent by the device while it is connected
    latitude = models.DecimalField(max_digits=9, decimal_places=6, null=True, blank=True)
    longitude = models.DecimalField(max_digits=9, decimal_places=6, null=True, blank=True)

    # Registered by the USTP Admin
    student_name = models.CharField(max_length=100, blank=True)
    student_number = models.CharField(max_length=20, blank=True)
    year_level = models.CharField(max_length=20, blank=True)   # e.g., "3rd Year"
    section = models.CharField(max_length=20, blank=True)      # e.g., "BSIT 3A"
    guardian_name = models.CharField(max_length=100, blank=True)
    guardian_number = models.CharField(max_length=20, blank=True)

    # Secret the ESP32 sends with each alert. Never expose it in the API.
    device_key = models.CharField(max_length=64, blank=True, editable=False)

    def save(self, *args, **kwargs):
        # Matched against the student's account (User.student_number)
        self.student_number = (self.student_number or "").strip()
        if not self.device_key:
            self.device_key = secrets.token_hex(16)
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.node_id} - {self.student_name or 'unassigned'}"


class Incident(models.Model):
    TYPE_CHOICES = (
        ("Medical", "Medical"),
        ("Earthquake", "Earthquake"),
    )

    LEVEL_CHOICES = (
        (1, "Level 1"),
        (2, "Level 2"),
    )

    # Level 1: pending -> verified -> dispatched -> resolved
    # Level 2: pending -> verified -> escalated -> drrm_confirmed -> dispatched -> resolved
    # Rejected: pending -> false_alarm
    STATUS_CHOICES = (
        ("pending", "Pending Verification"),
        ("verified", "Verified"),
        ("escalated", "Escalated to DRRM"),
        ("drrm_confirmed", "Confirmed by DRRM"),
        ("dispatched", "Personnel Dispatched"),
        ("resolved", "Resolved"),
        ("false_alarm", "False Alarm"),
    )

    node = models.ForeignKey(Node, on_delete=models.SET_NULL, null=True, blank=True)

    # The building that contains the SOS location. Empty when the SOS is
    # outside every registered building.
    building = models.ForeignKey(
        Building, on_delete=models.SET_NULL, null=True, blank=True
    )

    trigger_type = models.CharField(max_length=50, choices=TYPE_CHOICES)  # Medical or Earthquake
    level = models.PositiveSmallIntegerField(choices=LEVEL_CHOICES, default=1)
    status = models.CharField(max_length=30, choices=STATUS_CHOICES, default="pending")

    # GPS sent by the wearable device
    latitude = models.DecimalField(max_digits=9, decimal_places=6, null=True, blank=True)
    longitude = models.DecimalField(max_digits=9, decimal_places=6, null=True, blank=True)

    created_at = models.DateTimeField(auto_now_add=True)

    # Step 1: Safety Office verifies (also used for rejecting a false alarm)
    verified_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL,
        null=True, blank=True
    )
    verified_at = models.DateTimeField(null=True, blank=True)
    location_confirmed = models.BooleanField(default=False)

    # Step 2 (Level 2 only): Safety Office escalates, DRRM confirms
    escalated_at = models.DateTimeField(null=True, blank=True)
    drrm_confirmed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL,
        null=True, blank=True, related_name="drrm_confirmed_incidents"
    )
    drrm_confirmed_at = models.DateTimeField(null=True, blank=True)

    # Step 3: Safety Office dispatches personnel
    dispatched_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL,
        null=True, blank=True, related_name="dispatched_incidents"
    )
    dispatched_at = models.DateTimeField(null=True, blank=True)
    # The responder (Security Team account) sent to this incident. Only they see it.
    assigned_to = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL,
        null=True, blank=True, related_name="assigned_incidents",
        limit_choices_to={"role": "responder"},
    )
    response_unit = models.CharField(max_length=100, blank=True)  # optional note, e.g. "Team Alpha"

    resolved_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ["-created_at"]

    def __str__(self):
        place = self.building.name if self.building else "outside registered buildings"
        return f"{self.trigger_type} L{self.level} at {place} ({self.status})"


class IncidentLog(models.Model):
    """Audit trail: one row for every action taken on an incident."""

    incident = models.ForeignKey(Incident, on_delete=models.CASCADE, related_name="logs")
    action = models.CharField(max_length=100)  # e.g., "Verified", "Escalated", "Dispatched"
    performed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL,
        null=True, blank=True, related_name="incident_logs"
    )
    remarks = models.TextField(blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["created_at"]

    def __str__(self):
        return f"Incident {self.incident_id}: {self.action}"


class SystemSetting(models.Model):
    system_name = models.CharField(max_length=100, default="Campus E-LIGTAS")
    campus_location = models.CharField(max_length=100, default="University Campus")
    system_description = models.TextField(default="Geospatial IoT-based Emergency Response System")

    # Alert Toggles
    enable_notifications = models.BooleanField(default=True)
    send_to_emergency_office = models.BooleanField(default=True)  # Safety Office alerts
    forward_to_drrm = models.BooleanField(default=True)           # Level 2 escalations to DRRM

    # Node Defaults
    node_update_interval = models.IntegerField(default=5)  # in seconds
    sensor_monitoring = models.CharField(max_length=100, default="Medical + Earthquake")
    default_node_status = models.CharField(max_length=20, default="Active")

    # Security Switches
    enable_rbac = models.BooleanField(default=True)
    enable_activity_logging = models.BooleanField(default=True)

    def __str__(self):
        return "Global System Configuration"


class ResponderLocation(models.Model):
    user = models.OneToOneField(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name="responder_location"
    )
    latitude = models.DecimalField(max_digits=9, decimal_places=6)
    longitude = models.DecimalField(max_digits=9, decimal_places=6)
    is_tracking = models.BooleanField(default=True)
    last_updated = models.DateTimeField(auto_now=True)

    def __str__(self):
        return f"{self.user.username} - Latest GPS Location"


class PushSubscription(models.Model):
    """A browser or installed app that asked for alerts while closed (Web Push).
    The endpoint is the push service address the browser gave; p256dh and auth
    encrypt the message so only that browser can read it."""
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name="push_subscriptions"
    )
    endpoint = models.URLField(max_length=1000, unique=True)
    p256dh = models.CharField(max_length=200)
    auth = models.CharField(max_length=100)
    created_at = models.DateTimeField(auto_now_add=True)
    last_sent_at = models.DateTimeField(null=True, blank=True)

    def __str__(self):
        return f"Push for {self.user}"


class WebPushKey(models.Model):
    """Server key pair (VAPID) that signs push messages. Made automatically the
    first time it is needed, unless VAPID_PRIVATE_KEY and VAPID_PUBLIC_KEY are
    set in the environment. Changing it stops every existing subscription."""
    private_key = models.CharField(max_length=100)
    public_key = models.CharField(max_length=200)
    created_at = models.DateTimeField(auto_now_add=True)

    def __str__(self):
        return "Web push key"
