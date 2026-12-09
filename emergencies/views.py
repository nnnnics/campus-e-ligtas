import logging
from datetime import timedelta

from asgiref.sync import async_to_sync
from channels.layers import get_channel_layer
from django.contrib.auth import get_user_model
from django.db import transaction
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework import status, viewsets
from rest_framework.decorators import action
from rest_framework.permissions import AllowAny, BasePermission
from rest_framework.response import Response
from rest_framework.throttling import SimpleRateThrottle
from rest_framework.views import APIView

from . import device_presence, live_updates, push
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
User = get_user_model()

# ---------------------------------------------------------------
# ROLES
# ---------------------------------------------------------------
SAFETY = "safety_admin"        # Safety Office Admin
DRRM = "drrm_admin"            # DRRM Team
USTP = "university_admin"      # USTP Admin
MAIN = "main_admin"
RESPONDER = "responder"        # Security Team: sees incidents assigned to them
STUDENT = "student"            # sees alerts from their own wearable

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
    """Send a live notification to every connected user of one role,
    and a push alert to their phones (see push.py)."""
    try:
        if not get_settings().enable_notifications:
            return

        push.to_role(role, incident, message)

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


def user_group(user_id):
    """Websocket group of one person (see consumers.py)."""
    return f"emergency_user_{user_id}"


def student_ids(incident):
    """Student accounts linked to the wearable that sent this alert."""
    number = (incident.node.student_number if incident.node else "").strip()
    if not number:
        return []
    return list(
        User.objects
        .filter(role=STUDENT, is_active=True, student_number__iexact=number)
        .values_list("id", flat=True)
    )


def notify_people(incident, message):
    """Send an update to the responder assigned to this incident and to the
    student whose wearable sent it. Nobody else receives it."""
    try:
        if not get_settings().enable_notifications:
            return

        people = set(student_ids(incident))
        if incident.assigned_to_id:
            people.add(incident.assigned_to_id)

        push.to_users(people, incident, message)

        layer = get_channel_layer()
        if layer is None:
            return

        for user_id in people:
            async_to_sync(layer.group_send)(
                user_group(user_id),
                {
                    "type": "emergency_notification",
                    "emergency": emergency_data(incident, message),
                },
            )
    except Exception:
        logger.exception("Could not send live notification to people")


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

        groups = [f"emergency_notifications_{role}" for role in (SAFETY, DRRM, USTP)]
        if incident.assigned_to_id:
            groups.append(user_group(incident.assigned_to_id))

        for group in groups:
            async_to_sync(layer.group_send)(
                group,
                {"type": "device_location", "location": location},
            )
    except Exception:
        logger.exception("Could not send live device location")


class DeviceThrottle(SimpleRateThrottle):
    """Limit per wearable. The wearables on campus Wi-Fi share one public
    address, so a limit per address would block them once enough are on."""
    scope = "device"
    rate = "120/min"

    def get_cache_key(self, request, view):
        try:
            node_id = str(request.data.get("node_id", ""))[:40]
        except Exception:
            node_id = ""
        ident = f"{node_id}|{self.get_ident(request)}"
        return self.cache_format % {"scope": self.scope, "ident": ident}


class DeviceNetworkThrottle(SimpleRateThrottle):
    """Limit per address, high enough for every wearable on campus Wi-Fi."""
    scope = "device_network"
    rate = "6000/min"

    def get_cache_key(self, request, view):
        return self.cache_format % {"scope": self.scope, "ident": self.get_ident(request)}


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
    permission_classes = [roles(*STAFF_ROLES, RESPONDER, STUDENT)]

    def get_queryset(self):
        queryset = (
            Incident.objects
            .select_related(
                "building", "node", "verified_by",
                "drrm_confirmed_by", "dispatched_by", "assigned_to",
            )
            .prefetch_related("logs__performed_by")
            .order_by("-created_at")
        )

        user = self.request.user
        role = getattr(user, "role", None)

        # DRRM only sees Level 2 incidents that the Safety Office escalated
        if role == DRRM:
            queryset = queryset.filter(level=2, escalated_at__isnull=False)

        # A responder only sees the incidents assigned to them
        elif role == RESPONDER:
            queryset = queryset.filter(assigned_to=user)

        # A student only sees alerts from their own wearable
        elif role == STUDENT:
            number = (user.student_number or "").strip()
            if not number:
                return queryset.none()
            queryset = queryset.filter(node__student_number__iexact=number)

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

        # The assigned responder and the student get every status change
        notify_people(
            incident,
            f"{incident.trigger_type} Level {incident.level} alert #{incident.id}: {label}",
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

        # The responder account sent to the incident (required)
        raw_id = str(request.data.get("assigned_to", "")).strip()
        responder = (
            User.objects.filter(pk=int(raw_id), role=RESPONDER, is_active=True).first()
            if raw_id.isdigit() else None
        )

        if responder is None:
            return Response(
                {"error": "Choose the responder to dispatch."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        now = timezone.now()
        who = responder.get_full_name() or responder.username
        sent = f"{who} ({unit})" if unit else who

        def apply(incident):
            incident.dispatched_by = request.user
            incident.dispatched_at = now
            incident.assigned_to = responder
            incident.response_unit = unit

        # Level 1 can be dispatched once verified.
        # Level 2 must be confirmed by DRRM first.
        incident, error = self._transition(
            pk,
            {1: ("verified",), 2: ("drrm_confirmed",)},
            "dispatched", "Dispatched", apply,
            remarks=f"Dispatched: {sent}",
        )
        if error:
            return error

        notify(USTP, incident, f"Personnel dispatched: {sent}")

        return self._respond(incident, f"Personnel dispatched: {sent}")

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
    throttle_classes = [DeviceThrottle, DeviceNetworkThrottle]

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

        # The student whose wearable sent it sees that it was received
        notify_people(incident, "Your SOS alert was received by the Safety Office.")

        return Response(
            {"id": incident.id, "status": incident.status},
            status=status.HTTP_201_CREATED,
        )


class DeviceStatusView(APIView):
    """The device asks what is happening with its alert (for the LED).
    GPS is accepted from status reports only while an SOS is open.

    The device reports every 5 seconds, so this view only writes the active
    alert's location when the device moved 10 m or more, plus a heartbeat
    every few minutes (see device_presence.py). The live maps still get every
    move during an open alert."""

    authentication_classes = []
    permission_classes = [AllowAny]
    throttle_classes = [DeviceThrottle, DeviceNetworkThrottle]

    def post(self, request):
        device = device_presence.authenticate(
            request.data.get("node_id"), request.data.get("device_key")
        )

        if device is None:
            return Response(
                {"error": "Invalid node or device key."},
                status=status.HTTP_401_UNAUTHORIZED,
            )

        latitude = longitude = None
        try:
            lat = round(float(request.data.get("latitude")), 6)
            lng = round(float(request.data.get("longitude")), 6)

            if -90 <= lat <= 90 and -180 <= lng <= 180:
                latitude, longitude = lat, lng
        except (TypeError, ValueError):
            pass

        incident = device_presence.open_incident(device)

        # Wearable GPS is private while idle. Ignore coordinates on routine
        # status reports; location updates are accepted only during an SOS.
        if incident is None:
            latitude = longitude = None

        # Saved only when the device moved 10 m or more (or first report)
        updates = device_presence.report(device, latitude, longitude)
        if updates:
            Node.objects.filter(pk=device.node_id).update(**updates)
        if device_presence.announce_due(device, moved=bool(updates)):
            live_updates.node_seen(device)

        # Heartbeat: every few minutes, one query marks reporting devices online
        heartbeat = device_presence.heartbeat_due()
        if heartbeat:
            Node.objects.filter(pk__in=heartbeat).update(
                connection="online", last_update=timezone.now()
            )

        if incident is None:
            return Response({"status": "idle"})

        # The device with an open alert moved: update its marker on the live
        # maps, even when the database was not written
        if latitude is not None and device_presence.should_push(
            device, latitude, longitude
        ):
            notify_device_location(device.node_id, incident, latitude, longitude)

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
        # Safety Office staff and responders share their own GPS position
        if self.request.method == "POST":
            return [roles(SAFETY, RESPONDER)()]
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
            live_updates.data_changed("responders")   # update() sends no signal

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


# ---------------------------------------------------------------
# RESPONDERS (for the Safety Office dispatch form)
# ---------------------------------------------------------------
class ResponderListView(APIView):
    """Active responder accounts the Safety Office can dispatch."""

    permission_classes = [roles(SAFETY, USTP, MAIN)]

    def get(self, request):
        responders = (
            User.objects
            .filter(role=RESPONDER, is_active=True)
            .select_related("responder_location")
            .order_by("first_name", "last_name", "username")
        )

        data = []
        for user in responders:
            location = getattr(user, "responder_location", None)
            data.append({
                "id": user.id,
                "username": user.username,
                "name": user.get_full_name() or user.username,
                "phone": user.phone or "",
                "is_tracking": bool(location and location.is_tracking),
                "last_updated": location.last_updated if location else None,
                "open_incidents": user.assigned_incidents
                    .exclude(status__in=("resolved", "false_alarm")).count(),
            })

        return Response(data)


# ---------------------------------------------------------------
# AUDIT LOG (main admin and USTP Admin)
# ---------------------------------------------------------------
class AuditLogView(APIView):
    """Every action taken on every incident, newest first (latest 500)."""

    permission_classes = [roles(USTP, MAIN)]

    def get(self, request):
        logs = (
            IncidentLog.objects
            .select_related("incident", "incident__building", "performed_by")
            .order_by("-created_at")[:500]
        )

        return Response([
            {
                "id": log.id,
                "incident_id": log.incident_id,
                "incident": str(log.incident),
                "action": log.action,
                "remarks": log.remarks,
                "performed_by": log.performed_by.username if log.performed_by else None,
                "created_at": log.created_at,
            }
            for log in logs
        ])
