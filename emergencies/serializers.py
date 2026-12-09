import secrets
from decimal import Decimal

from rest_framework import serializers

from . import device_presence
from .campus_buildings import find_building
from .models import (
    Building,
    Node,
    Incident,
    IncidentLog,
    SystemSetting,
    ResponderLocation,
)

# A node that has not reported for this long is shown as offline
NODE_TIMEOUT_SECONDS = device_presence.NODE_TIMEOUT_SECONDS


# ---------------------------------------------------------------
# Serializers
# ---------------------------------------------------------------
class BuildingSerializer(serializers.ModelSerializer):
    class Meta:
        model = Building
        fields = "__all__"


class NodeSerializer(serializers.ModelSerializer):
    class Meta:
        model = Node
        exclude = ["device_key"]  # never expose the device secret

    def to_representation(self, instance):
        data = super().to_representation(instance)

        # Wearable coordinates are visible on the node only while its SOS is
        # active. The incident record keeps the alert's location for review.
        has_open_incident = Incident.objects.filter(node=instance).exclude(
            status__in=device_presence.FINAL_STATUSES
        ).exists()
        if not has_open_incident:
            data["latitude"] = None
            data["longitude"] = None

        # Most 5-second reports are not saved (see device_presence.py):
        # show the newest report the server has in memory
        state = device_presence.live(instance.node_id)
        if (
            has_open_incident
            and state
            and (instance.last_update is None or state[0] > instance.last_update)
        ):
            seen_at, latitude, longitude = state
            data["last_update"] = self.fields["last_update"].to_representation(seen_at)
            if latitude is not None:
                data["latitude"] = self.fields["latitude"].to_representation(
                    Decimal(str(latitude))
                )
                data["longitude"] = self.fields["longitude"].to_representation(
                    Decimal(str(longitude))
                )

        # No report for 2 minutes means the device is not connected
        data["connection"] = "online" if device_presence.is_online(instance) else "offline"

        return data


class IncidentLogSerializer(serializers.ModelSerializer):
    performed_by_name = serializers.SerializerMethodField()

    class Meta:
        model = IncidentLog
        fields = ["id", "action", "remarks", "performed_by_name", "created_at"]

    def get_performed_by_name(self, obj):
        return obj.performed_by.username if obj.performed_by else None


class IncidentSerializer(serializers.ModelSerializer):
    building_name = serializers.SerializerMethodField()
    status_label = serializers.CharField(source="get_status_display", read_only=True)
    level_label = serializers.CharField(source="get_level_display", read_only=True)

    # Pulled up from the node (the "node" field already holds the node ID)
    student_name = serializers.SerializerMethodField()
    student_number = serializers.SerializerMethodField()
    year_section = serializers.SerializerMethodField()
    guardian_name = serializers.SerializerMethodField()
    guardian_number = serializers.SerializerMethodField()

    verified_by_name = serializers.SerializerMethodField()
    drrm_confirmed_by_name = serializers.SerializerMethodField()
    dispatched_by_name = serializers.SerializerMethodField()
    assigned_to_name = serializers.SerializerMethodField()
    logs = IncidentLogSerializer(many=True, read_only=True)

    class Meta:
        model = Incident
        fields = "__all__"
        # Workflow fields change only through the action endpoints in views.py
        read_only_fields = [
            "id",
            "status",
            "verified_by",
            "verified_at",
            "location_confirmed",
            "escalated_at",
            "drrm_confirmed_by",
            "drrm_confirmed_at",
            "dispatched_by",
            "dispatched_at",
            "assigned_to",
            "response_unit",
            "resolved_at",
            "created_at",
        ]

    def get_building_name(self, obj):
        return obj.building.name if obj.building else None

    def get_student_name(self, obj):
        return obj.node.student_name if obj.node else None

    def get_student_number(self, obj):
        return obj.node.student_number if obj.node else None

    def get_year_section(self, obj):
        if not obj.node:
            return None
        return " ".join(
            part for part in (obj.node.year_level, obj.node.section) if part
        ) or None

    def get_guardian_name(self, obj):
        return obj.node.guardian_name if obj.node else None

    def get_guardian_number(self, obj):
        return obj.node.guardian_number if obj.node else None

    def get_verified_by_name(self, obj):
        return obj.verified_by.username if obj.verified_by else None

    def get_drrm_confirmed_by_name(self, obj):
        return obj.drrm_confirmed_by.username if obj.drrm_confirmed_by else None

    def get_dispatched_by_name(self, obj):
        return obj.dispatched_by.username if obj.dispatched_by else None

    def get_assigned_to_name(self, obj):
        if not obj.assigned_to:
            return None
        return obj.assigned_to.get_full_name() or obj.assigned_to.username


class DeviceAlertSerializer(serializers.Serializer):
    """Alert sent by the ESP32 wearable. Authenticated by node_id + device_key."""

    node_id = serializers.CharField(max_length=20)
    device_key = serializers.CharField(max_length=64, write_only=True)
    trigger_type = serializers.ChoiceField(choices=Incident.TYPE_CHOICES)
    level = serializers.ChoiceField(choices=Incident.LEVEL_CHOICES)
    latitude = serializers.DecimalField(
        max_digits=9, decimal_places=6, required=False, allow_null=True
    )
    longitude = serializers.DecimalField(
        max_digits=9, decimal_places=6, required=False, allow_null=True
    )

    def validate(self, attrs):
        error = serializers.ValidationError("Invalid node or device key.")

        try:
            node = Node.objects.get(pk=attrs["node_id"])
        except Node.DoesNotExist:
            raise error

        if not node.device_key or not secrets.compare_digest(
            node.device_key, attrs["device_key"]
        ):
            raise error

        if node.status in ("disabled", "maintenance"):
            raise serializers.ValidationError("This node is not accepting alerts.")

        attrs["node"] = node
        return attrs

    def create(self, validated_data):
        node = validated_data["node"]

        latitude = validated_data.get("latitude")
        longitude = validated_data.get("longitude")

        # If the triggered SOS omitted coordinates, use only a location from
        # this server session while the device has been reporting for an alert.
        if latitude is None or longitude is None:
            latitude, longitude = device_presence.position(node.node_id) or (None, None)

        incident = Incident.objects.create(
            node=node,
            building=find_building(latitude, longitude),
            trigger_type=validated_data["trigger_type"],
            level=validated_data["level"],
            latitude=latitude,
            longitude=longitude,
        )

        IncidentLog.objects.create(
            incident=incident,
            action="Alert received",
            remarks=f"SOS from node {node.node_id}",
        )

        node.connection = "online"
        node.latitude, node.longitude = latitude, longitude
        node.save()

        return incident


class SystemSettingSerializer(serializers.ModelSerializer):
    class Meta:
        model = SystemSetting
        fields = "__all__"


class ResponderLocationSerializer(serializers.ModelSerializer):
    username = serializers.ReadOnlyField(source="user.username")

    class Meta:
        model = ResponderLocation
        fields = [
            "id",
            "username",
            "latitude",
            "longitude",
            "is_tracking",
            "last_updated",
        ]
