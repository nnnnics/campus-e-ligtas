from django.db import models
from django.conf import settings


class Building(models.Model):
    name = models.CharField(max_length=100)
    latitude = models.DecimalField(max_digits=9, decimal_places=6)
    longitude = models.DecimalField(max_digits=9, decimal_places=6)
    created_at = models.DateTimeField(auto_now_add=True)

    def __str__(self):
        return self.name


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
    building = models.ForeignKey(Building, on_delete=models.CASCADE, related_name="nodes")
    latitude = models.DecimalField(max_digits=9, decimal_places=6)
    longitude = models.DecimalField(max_digits=9, decimal_places=6)
    sensors = models.JSONField(default=list)  # Example: ["Fire", "Vibration", "Smoke"]
    connection = models.CharField(max_length=20, choices=CONNECTION_CHOICES, default="offline")
    status = models.CharField(max_length=20, choices=STATUS_CHOICES, default="normal")
    last_update = models.DateTimeField(auto_now=True)

    def __str__(self):
        return f"{self.node_id} - {self.building.name}"


class Incident(models.Model):
    STATUS_CHOICES = (
        ("pending", "Pending Verification"),
        ("verified", "Verified"),
        ("false_alarm", "False Alarm"),
        ("resolved", "Resolved"),
    )

    node = models.ForeignKey(Node, on_delete=models.SET_NULL, null=True, blank=True)
    building = models.ForeignKey(Building, on_delete=models.CASCADE)
    trigger_type = models.CharField(max_length=50)  # e.g., Fire, Vibration, Manual
    status = models.CharField(max_length=30, choices=STATUS_CHOICES, default="pending")
    verified_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    resolved_at = models.DateTimeField(null=True, blank=True)

    def __str__(self):
        return f"{self.trigger_type} at {self.building.name} ({self.status})"


class SystemSetting(models.Model):
    system_name = models.CharField(max_length=100, default="Campus E-LIGTAS")
    campus_location = models.CharField(max_length=100, default="University Campus")
    system_description = models.TextField(default="Geospatial IoT-based Emergency Response System")
    
    # Alert Toggles
    enable_notifications = models.BooleanField(default=True)
    send_to_emergency_office = models.BooleanField(default=True)
    forward_to_drrm = models.BooleanField(default=True)
    
    # Node Defaults
    node_update_interval = models.IntegerField(default=5)  # in seconds
    sensor_monitoring = models.CharField(max_length=100, default="Fire + Smoke + Vibration")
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
