import logging
import secrets
from datetime import timedelta

from asgiref.sync import async_to_sync
from channels.layers import get_channel_layer
from django.db import transaction
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework import status, viewsets
from rest_framework.decorators import action
from rest_framework.permissions import AllowAny, BasePermission
from rest_framework.response import Response
from rest_framework.throttling import AnonRateThrottle
from rest_framework.views import APIView

from .models import (
    Building,
    Node,
    Incident,
    IncidentLog,
    SystemSetting,
    ResponderLocation,
)
from .serializers import (
    BuildingSerializer,
    NodeSerializer,
    IncidentSerializer,
    DeviceAlertSerializer,
    SystemSettingSerializer,
    ResponderLocationSerializer,
)

logger = logging.getLogger(__name__)

# ---------------------------------------------------------------
# ROLES
# ---------------------------------------------------------------
SAFETY = "safety_admin"        # Safety Office Admin
DRRM = "drrm_admin"            # DRRM Team
USTP = "university_admin"      # USTP Admin
MAIN = "main_admin"

STAFF_ROLES = (SAFETY, DRRM, USTP, MAIN)
ADMIN_ROLES = (USTP, MAIN)


class HasRole(BasePermission):
    allowed_roles = ()

    def has_permission(self, request, view):
        user = request.user
        return bool(
            user
            and user.is_authenticated
            and getattr(user, "role", None) in self.allowed_roles
        )


def roles(*names):
    """roles('safety_admin') -> a permission class for those roles."""
    return type("RolePermission", (HasRole,), {"allowed_roles": names})


class StaffReadAdminWrite:
    """Staff roles may read. Only USTP Admin / main admin may change data."""

    def get_permissions(self):
        if self.action in ("list", "retrieve"):
            return [roles(*STAFF_ROLES)()]
        return [roles(*ADMIN_ROLES)()]


# ---------------------------------------------------------------
# HELPERS
# ---------------------------------------------------------------
def get_settings():
    setting, _ = SystemSetting.objects.get_or_create(id=1)
    return setting


def emergency_data(incident, message):
    return {
        "id": incident.id,
        "node_id": incident.node_id,
        "building": incident.building.name if incident.building else None,
        "trigger_type": incident.trigger_type,
        "level": incident.level,
        "latitude": float(incident.latitude) if incident.latitude is not None else None,
        "longitude": float(incident.longitude) if incident.longitude is not None else None,
        "status": incident.status,
        "message": message,
        "created_at": incident.created_at.isoformat(),
    }


def notify(role, incident, message):
    """Send a live notification to every connected user of one role."""
    try:
        if not get_settings().enable_notifications:
            return

        layer = get_channel_layer()
        if layer is None:
            return

        async_to_sync(layer.group_send)(
            f"emergency_notifications_{role}",
            {
                "type": "emergency_notification",
                "emergency": emergency_data(incident, message),
            },
        )
    except Exception:
        # A notification problem must never break the main request.
        logger.exception("Could not send live notification")


def notify_device_location(node_id, incident, latitude, longitude):
    """Tell the live maps that a device with an open alert has moved."""
    try:
        layer = get_channel_layer()
        if layer is None:
            return

        location = {
            "node_id": node_id,
            "incident_id": incident.id,
            "latitude": float(latitude),
            "longitude": float(longitude),
            "status": incident.status,
            "at": timezone.now().isoformat(),
        }

        for role in (SAFETY, DRRM, USTP):
            async_to_sync(layer.group_send)(
                f"emergency_notifications_{role}",
                {"type": "device_location", "location": location},
            )
    except Exception:
        logger.exception("Could not send live device location")


def authenticate_node(data):
    """Return the Node if node_id and device_key match, otherwise None."""
    node_id = str(data.get("node_id", ""))
    device_key = str(data.get("device_key", ""))

    node = Node.objects.filter(pk=node_id).first()

    if (
        node
        and node.device_key
        and secrets.compare_digest(
            node.device_key.encode(), device_key.encode()
        )
    ):
        return node

    return None


class DeviceThrottle(AnonRateThrottle):
    scope = "device"
    rate = "120/min"


# ---------------------------------------------------------------
# BUILDINGS AND NODES (USTP Admin manages, staff can read)
# ---------------------------------------------------------------
class BuildingViewSet(StaffReadAdminWrite, viewsets.ModelViewSet):
    queryset = Building.objects.all()
    serializer_class = BuildingSerializer


class NodeViewSet(StaffReadAdminWrite, viewsets.ModelViewSet):
    queryset = Node.objects.all()
    serializer_class = NodeSerializer

    # The ESP32 needs this key. Only USTP Admin can see it.
    @action(detail=True, methods=["get"], url_path="device-key")
    def device_key(self, request, pk=None):
        node = self.get_object()

        if not node.device_key:
            node.save()  # save() generates a key when it is empty

        return Response({
            "node_id": node.node_id,
            "device_key": node.device_key,
        })

    @action(detail=True, methods=["post"], url_path="rotate-key")
    def rotate_key(self, request, pk=None):
        node = self.get_object()
        node.device_key = ""
        node.save()

        return Response({
            "node_id": node.node_id,
            "device_key": node.device_key,
        })


# ---------------------------------------------------------------
# INCIDENTS (workflow)
#
# Level 1: confirm -> dispatch -> resolve
# Level 2: confirm -> escalate -> drrm-confirm -> dispatch -> resolve
# Reject:  pending -> false alarm
# ---------------------------------------------------------------
class IncidentViewSet(viewsets.ReadOnlyModelViewSet):
    queryset = Incident.objects.all()  # needed by the router
    serializer_class = IncidentSerializer
    permission_classes = [roles(*STAFF_ROLES)]

    def get_queryset(self):
        queryset = (
            Incident.objects
            .select_related(
                "building", "node", "verified_by",
                "drrm_confirmed_by", "dispatched_by",
            )
            .prefetch_related("logs__performed_by")
            .order_by("-created_at")
        )

        # DRRM only sees Level 2 incidents that the Safety Office escalated
        if getattr(self.request.user, "role", None) == DRRM:
            queryset = queryset.filter(level=2, escalated_at__isnull=False)

        return queryset

    # ----- shared logic for every workflow step -----
    def _transition(self, pk, expected, new_status, label, apply,
                    remarks="", level=None):
        with transaction.atomic():
            incident = get_object_or_404(
                self.get_queryset().select_for_update(of=("self",)),
                pk=pk,
            )

            if level is not None and incident.level != level:
                return None, Response(
                    {"error": f"Only Level {level} incidents can be {label.lower()}."},
                    status=status.HTTP_400_BAD_REQUEST,
                )

            allowed = (
                expected[incident.level]
                if isinstance(expected, dict)
                else expected
            )

            if incident.status not in allowed:
                return None, Response(
                    {
                        "error": (
                            f"This incident is {incident.get_status_display().lower()} "
                            f"and cannot be {label.lower()} right now."
                        )
                    },
                    status=status.HTTP_400_BAD_REQUEST,
                )

            apply(incident)
            incident.status = new_status
            incident.save()

            IncidentLog.objects.create(
                incident=incident,
                action=label,
                performed_by=self.request.user,
                remarks=remarks,
            )

        return incident, None

    def _respond(self, incident, message):
        fresh = self.get_queryset().get(pk=incident.pk)
        return Response({
            "message": message,
            "incident": self.get_serializer(fresh).data,
        })

    # ----- Safety Office: verify and confirm location -----
    @action(detail=True, methods=["post"], url_path="confirm",
            permission_classes=[roles(SAFETY)])
    def confirm(self, request, pk=None):
        now = timezone.now()

        def apply(incident):
            incident.verified_by = request.user
            incident.verified_at = now
            incident.location_confirmed = True

        incident, error = self._transition(
            pk, ("pending",), "verified", "Verified", apply,
            remarks="Emergency verified and location confirmed.",
        )
        if error:
            return error

        if incident.level == 2:
            message = "Emergency confirmed. Escalate it to DRRM before dispatching."
        else:
            message = "Emergency confirmed. You can dispatch personnel now."

        return self._respond(incident, message)

    # ----- Safety Office: reject (false alarm) -----
    @action(detail=True, methods=["post"], url_path="reject",
            permission_classes=[roles(SAFETY)])
    def reject(self, request, pk=None):
        now = timezone.now()
        remarks = str(request.data.get("remarks", "")).strip()[:500]

        def apply(incident):
            incident.verified_by = request.user
            incident.verified_at = now

        incident, error = self._transition(
            pk, ("pending",), "false_alarm", "Rejected as false alarm",
            apply, remarks=remarks,
        )
        if error:
            return error

        return self._respond(incident, "Alert marked as a false alarm.")

    # ----- Safety Office: escalate Level 2 to DRRM -----
    @action(detail=True, methods=["post"], url_path="escalate",
            permission_classes=[roles(SAFETY)])
    def escalate(self, request, pk=None):
        if not get_settings().forward_to_drrm:
            return Response(
                {"error": "Forwarding to DRRM is turned off in Settings."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        now = timezone.now()

        def apply(incident):
            incident.escalated_at = now

        incident, error = self._transition(
            pk, ("verified",), "escalated", "Escalated", apply,
            remarks="Escalated to DRRM Team.", level=2,
        )
        if error:
            return error

        notify(DRRM, incident,
               "Level 2 emergency escalated by the Safety Office. Please confirm.")

        return self._respond(incident, "Escalated. Waiting for DRRM confirmation.")

    # ----- DRRM: confirm a Level 2 escalation -----
    @action(detail=True, methods=["post"], url_path="drrm-confirm",
            permission_classes=[roles(DRRM)])
    def drrm_confirm(self, request, pk=None):
        now = timezone.now()

        def apply(incident):
            incident.drrm_confirmed_by = request.user
            incident.drrm_confirmed_at = now

        incident, error = self._transition(
            pk, ("escalated",), "drrm_confirmed", "Confirmed by DRRM",
            apply, remarks="DRRM confirmed the Level 2 emergency.", level=2,
        )
        if error:
            return error

        notify(SAFETY, incident,
               "DRRM confirmed the Level 2 emergency. You may dispatch personnel.")

        return self._respond(incident, "Level 2 emergency confirmed by DRRM.")

    # ----- Safety Office: dispatch personnel -----
    @action(detail=True, methods=["post"], url_path="dispatch",
            permission_classes=[roles(SAFETY)])
    def dispatch_personnel(self, request, pk=None):
        unit = str(request.data.get("response_unit", "")).strip()[:100]

        if not unit:
            return Response(
                {"error": "Enter the response unit or personnel being dispatched."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        now = timezone.now()

        def apply(incident):
            incident.dispatched_by = request.user
            incident.dispatched_at = now
            incident.response_unit = unit

        # Level 1 can be dispatched once verified.
        # Level 2 must be confirmed by DRRM first.
        incident, error = self._transition(
            pk,
            {1: ("verified",), 2: ("drrm_confirmed",)},
            "dispatched", "Dispatched", apply,
            remarks=f"Dispatched: {unit}",
        )
        if error:
            return error

        notify(USTP, incident, f"Personnel dispatched: {unit}")

        return self._respond(incident, f"Personnel dispatched: {unit}")

    # ----- Safety Office: mark resolved -----
    @action(detail=True, methods=["post"], url_path="resolve",
            permission_classes=[roles(SAFETY)])
    def resolve(self, request, pk=None):
        now = timezone.now()

        def apply(incident):
            incident.resolved_at = now

        incident, error = self._transition(
            pk, ("dispatched",), "resolved", "Resolved", apply,
            remarks="Incident resolved.",
        )
        if error:
            return error

        return self._respond(incident, "Incident marked as resolved.")


# ---------------------------------------------------------------
# DEVICE (ESP32) ENDPOINTS - no user login, uses node_id + device_key
# ---------------------------------------------------------------
class DeviceAlertView(APIView):
    authentication_classes = []
    permission_classes = [AllowAny]
    throttle_classes = [DeviceThrottle]

    def post(self, request):
        serializer = DeviceAlertSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        node = serializer.validated_data["node"]

        # The device may resend the same alert. Do not create duplicates.
        duplicate = Incident.objects.filter(
            node=node,
            status="pending",
            trigger_type=serializer.validated_data["trigger_type"],
            level=serializer.validated_data["level"],
            created_at__gte=timezone.now() - timedelta(minutes=2),
        ).first()

        if duplicate:
            return Response(
                {"id": duplicate.id, "status": duplicate.status, "duplicate": True},
                status=status.HTTP_200_OK,
            )

        incident = serializer.save()

        if get_settings().send_to_emergency_office:
            notify(SAFETY, incident, f"New Level {incident.level} SOS alert.")

        return Response(
            {"id": incident.id, "status": incident.status},
            status=status.HTTP_201_CREATED,
        )


class DeviceStatusView(APIView):
    """The device asks what is happening with its alert (for the LED).
    It can also send its GPS location, which keeps its green dot current."""

    authentication_classes = []
    permission_classes = [AllowAny]
    throttle_classes = [DeviceThrottle]

    def post(self, request):
        node = authenticate_node(request.data)

        if node is None:
            return Response(
                {"error": "Invalid node or device key."},
                status=status.HTTP_401_UNAUTHORIZED,
            )

        # Heartbeat: shows the node as online, and records where the device is
        updates = {"connection": "online", "last_update": timezone.now()}

        try:
            latitude = round(float(request.data.get("latitude")), 6)
            longitude = round(float(request.data.get("longitude")), 6)

            if -90 <= latitude <= 90 and -180 <= longitude <= 180:
                updates["latitude"] = latitude
                updates["longitude"] = longitude
        except (TypeError, ValueError):
            pass

        Node.objects.filter(pk=node.pk).update(**updates)

        incident = (
            Incident.objects
            .filter(node=node)
            .exclude(status__in=("resolved", "false_alarm"))
            .order_by("-created_at")
            .first()
        )

        if incident is None:
            return Response({"status": "idle"})

        # The device with an open alert moved: update its marker on the live maps
        if "latitude" in updates and (
            node.latitude is None
            or node.longitude is None
            or round(float(node.latitude), 6) != updates["latitude"]
            or round(float(node.longitude), 6) != updates["longitude"]
        ):
            notify_device_location(
                node.node_id, incident, updates["latitude"], updates["longitude"]
            )

        return Response({
            "incident_id": incident.id,
            "status": incident.status,
            "level": incident.level,
        })


# ---------------------------------------------------------------
# SYSTEM SETTINGS (USTP Admin)
# ---------------------------------------------------------------
class SystemSettingViewSet(viewsets.ViewSet):

    def get_permissions(self):
        if self.action == "list":
            return [roles(*STAFF_ROLES)()]
        return [roles(*ADMIN_ROLES)()]

    def list(self, request):
        serializer = SystemSettingSerializer(get_settings())
        return Response(serializer.data)

    def update(self, request, pk=None):
        serializer = SystemSettingSerializer(
            get_settings(),
            data=request.data,
            partial=True,
        )

        if serializer.is_valid():
            serializer.save()
            return Response(serializer.data)

        return Response(
            serializer.errors,
            status=status.HTTP_400_BAD_REQUEST,
        )

    def partial_update(self, request, pk=None):
        return self.update(request, pk)


# ---------------------------------------------------------------
# SAFETY OFFICE GPS TRACKING  (no longer used; removed in the cleanup step)
# ---------------------------------------------------------------
class ResponderLocationView(APIView):

    def get_permissions(self):
        if self.request.method == "POST":
            return [roles(SAFETY)()]
        return [roles(*STAFF_ROLES)()]

    def get(self, request):
        locations = ResponderLocation.objects.filter(
            is_tracking=True
        ).select_related("user")

        serializer = ResponderLocationSerializer(locations, many=True)
        return Response(serializer.data)

    def post(self, request):
        # "Stop GPS Tracking" sends only {"is_tracking": false}
        if request.data.get("is_tracking") is False:
            ResponderLocation.objects.filter(
                user=request.user
            ).update(is_tracking=False)

            return Response({"message": "GPS tracking stopped."})

        try:
            latitude = round(float(request.data.get("latitude")), 6)
            longitude = round(float(request.data.get("longitude")), 6)
        except (TypeError, ValueError):
            return Response(
                {"error": "Latitude and longitude are required."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        if not (-90 <= latitude <= 90 and -180 <= longitude <= 180):
            return Response(
                {"error": "Latitude or longitude is out of range."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        ResponderLocation.objects.update_or_create(
            user=request.user,
            defaults={
                "latitude": latitude,
                "longitude": longitude,
                "is_tracking": True,
                "last_updated": timezone.now(),
            },
        )

        return Response({"message": "GPS location updated successfully."})