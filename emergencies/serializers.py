import secrets

from rest_framework import serializers

from .models import (
    Building,
    Node,
    Incident,
    IncidentLog,
    SystemSetting,
    ResponderLocation,
)


class BuildingSerializer(serializers.ModelSerializer):
    class Meta:
        model = Building
        fields = "__all__"


class NodeSerializer(serializers.ModelSerializer):
    building_name = serializers.ReadOnlyField(source="building.name")

    class Meta:
        model = Node
        exclude = ["device_key"]  # never expose the device secret


class IncidentLogSerializer(serializers.ModelSerializer):
    performed_by_name = serializers.SerializerMethodField()

    class Meta:
        model = IncidentLog
        fields = ["id", "action", "remarks", "performed_by_name", "created_at"]

    def get_performed_by_name(self, obj):
        return obj.performed_by.username if obj.performed_by else None


class IncidentSerializer(serializers.ModelSerializer):
    building_name = serializers.ReadOnlyField(source="building.name")
    status_label = serializers.CharField(source="get_status_display", read_only=True)
    level_label = serializers.CharField(source="get_level_display", read_only=True)
    student_name = serializers.SerializerMethodField()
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

    def get_student_name(self, obj):
        return obj.node.student_name if obj.node else None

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
            node = Node.objects.select_related("building").get(pk=attrs["node_id"])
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

        # If the GPS had no fix, fall back to the node's registered location
        if latitude is None or longitude is None:
            latitude, longitude = node.latitude, node.longitude

        incident = Incident.objects.create(
            node=node,
            building=node.building,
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