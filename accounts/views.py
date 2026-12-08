from django.contrib.auth import get_user_model
from rest_framework import viewsets
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.throttling import AnonRateThrottle
from rest_framework.views import APIView
from rest_framework_simplejwt.views import TokenObtainPairView

from .permissions import IsUniversityAdminOrMainAdmin
from .serializers import CustomTokenObtainPairSerializer, UserSerializer

User = get_user_model()


class LoginThrottle(AnonRateThrottle):
    scope = "login"
    rate = "20/min"


class UserViewSet(viewsets.ReadOnlyModelViewSet):
    """USTP Admin can view the accounts. Accounts are not created from the website."""

    queryset = User.objects.all().order_by('-created_at')  # needed by the router
    serializer_class = UserSerializer
    permission_classes = [IsUniversityAdminOrMainAdmin]

    def get_queryset(self):
        queryset = User.objects.all().order_by('-created_at')

        # Only the main admin can see main admin accounts
        if self.request.user.role != "main_admin":
            queryset = queryset.exclude(role="main_admin")

        return queryset


class MeView(APIView):
    """The signed-in account. For students, also the wearables linked to them."""

    permission_classes = [IsAuthenticated]

    def get(self, request):
        user = request.user
        data = {
            "id": user.id,
            "username": user.username,
            "name": user.get_full_name() or user.username,
            "role": user.role,
            "student_number": user.student_number,
        }

        if user.role == "student":
            from emergencies.device_presence import is_online
            from emergencies.models import Node

            number = (user.student_number or "").strip()
            nodes = Node.objects.filter(student_number__iexact=number) if number else []
            data["devices"] = [
                {
                    "node_id": node.node_id,
                    "connection": "online" if is_online(node) else "offline",
                    "status": node.status,
                }
                for node in nodes
            ]

        return Response(data)


class CustomLoginView(TokenObtainPairView):
    serializer_class = CustomTokenObtainPairSerializer
    throttle_classes = [LoginThrottle]