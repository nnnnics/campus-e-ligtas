import math
import secrets
from datetime import timedelta

from django.utils import timezone
from rest_framework import serializers

from .models import (
    Building,
    Node,
    Incident,
    IncidentLog,
    SystemSetting,
    ResponderLocation,
)

# A node that has not reported for this long is shown as offline
NODE_TIMEOUT_SECONDS = 120


# ---------------------------------------------------------------
# Which building is the SOS in?
# ---------------------------------------------------------------
def distance_m(lat1, lon1, lat2, lon2):
    """Distance in meters between two GPS points."""
    radius = 6371000
    p1, p2 = math.radians(lat1), math.radians(lat2)
    d_phi = p2 - p1
    d_lambda = math.radians(lon2 - lon1)

    a = (
        math.sin(d_phi / 2) ** 2
        + math.cos(p1) * math.cos(p2) * math.sin(d_lambda / 2) ** 2
    )
    return 2 * radius * math.asin(math.sqrt(a))


def find_building(latitude, longitude):
    """The nearest building whose radius contains the point, or None."""
    if latitude is None or longitude is None:
        return None

    lat, lng = float(latitude), float(longitude)
    best, best_distance = None, None

    for building in Building.objects.all():
        d = distance_m(lat, lng, float(building.latitude), float(building.longitude))

        if d <= building.radius_m and (best is None or d < best_distance):
            best, best_distance = building, d

    return best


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

        # No report for 2 minutes means the device is not connected
        limit = timezone.now() - timedelta(seconds=NODE_TIMEOUT_SECONDS)
        if instance.connection == "online" and instance.last_update < limit:
            data["connection"] = "offline"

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

        # If the GPS had no fix, use the device's last known location
        if latitude is None or longitude is None:
            latitude, longitude = node.latitude, node.longitude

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
        if latitude is not None and longitude is not None:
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