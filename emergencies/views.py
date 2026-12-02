
from rest_framework import viewsets, status
from rest_framework.response import Response
from rest_framework.permissions import IsAuthenticated
from rest_framework.views import APIView
from rest_framework.decorators import action
from django.utils import timezone
from asgiref.sync import async_to_sync
from channels.layers import get_channel_layer

from .models import Building, Node, Incident, SystemSetting, ResponderLocation
from .serializers import (
    BuildingSerializer,
    NodeSerializer,
    IncidentSerializer,
    SystemSettingSerializer,
    ResponderLocationSerializer
)


class BuildingViewSet(viewsets.ModelViewSet):
    queryset = Building.objects.all()
    serializer_class = BuildingSerializer


class NodeViewSet(viewsets.ModelViewSet):
    queryset = Node.objects.all()
    serializer_class = NodeSerializer


class IncidentViewSet(viewsets.ModelViewSet):
    queryset = Incident.objects.all().order_by('-created_at')
    serializer_class = IncidentSerializer

    @action(
        detail=True,
        methods=["post"],
        permission_classes=[IsAuthenticated],
        url_path="confirm"
    )
    def confirm(self, request, pk=None):

        # Only Safety Office can confirm emergencies
        if request.user.role != "safety_admin":
            return Response(
                {"error": "Only Safety Office can confirm emergencies."},
                status=status.HTTP_403_FORBIDDEN
            )

        incident = self.get_object()

        # Update emergency status
        incident.status = "verified"
        incident.verified_by = request.user
        incident.save()

        # Prepare notification details
        emergency_data = {
            "id": incident.id,
            "building": incident.building.name,
            "trigger_type": incident.trigger_type,
            "status": "verified",
            "message": "A new emergency has been confirmed by the Safety Office.",
            "created_at": incident.created_at.isoformat(),
        }

        # Send notification to DRRM Admin and USTP Admin
        channel_layer = get_channel_layer()

        notification_event = {
            "type": "emergency_notification",
            "emergency": emergency_data
        }

        # Notify DRRM Admin
        async_to_sync(channel_layer.group_send)(
            "emergency_notifications_drrm_admin",
            notification_event
        )

        # Notify USTP Admin
        async_to_sync(channel_layer.group_send)(
            "emergency_notifications_university_admin",
            notification_event
        )

        return Response({
            "message": "Emergency confirmed. DRRM and USTP Admin have been notified.",
            "emergency": emergency_data
        })


class SystemSettingViewSet(viewsets.ViewSet):

    def list(self, request):
        setting, _ = SystemSetting.objects.get_or_create(id=1)
        serializer = SystemSettingSerializer(setting)
        return Response(serializer.data)

    def update(self, request, pk=None):
        setting, _ = SystemSetting.objects.get_or_create(id=1)

        serializer = SystemSettingSerializer(
            setting,
            data=request.data,
            partial=True
        )

        if serializer.is_valid():
            serializer.save()
            return Response(serializer.data)

        return Response(
            serializer.errors,
            status=status.HTTP_400_BAD_REQUEST
        )


class ResponderLocationView(APIView):
    permission_classes = [IsAuthenticated]

    # Allow authorized staff dashboards to view active locations.
    def get(self, request):
        if request.user.role not in [
            "university_admin",
            "drrm_admin",
            "safety_admin"
        ]:
            return Response(
                {"error": "You are not allowed to view GPS locations."},
                status=status.HTTP_403_FORBIDDEN
            )

        locations = ResponderLocation.objects.filter(
            is_tracking=True
        ).select_related("user")

        serializer = ResponderLocationSerializer(
            locations,
            many=True
        )

        return Response(serializer.data)

    # Allow responders to submit their own GPS coordinates.
    def post(self, request):
        if request.user.role != "safety_admin":
            return Response(
                {"error": "Only responders can share GPS locations."},
                status=status.HTTP_403_FORBIDDEN
            )

        latitude = request.data.get("latitude")
        longitude = request.data.get("longitude")

        if latitude is None or longitude is None:
            return Response(
                {"error": "Latitude and longitude are required."},
                status=status.HTTP_400_BAD_REQUEST
            )

        location, _ = ResponderLocation.objects.update_or_create(
            user=request.user,
            defaults={
                "latitude": latitude,
                "longitude": longitude,
                "is_tracking": True,
                "last_updated": timezone.now()
            }
        )

        return Response({
            "message": "GPS location updated successfully."
        })