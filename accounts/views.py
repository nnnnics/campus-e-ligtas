from django.contrib.auth import get_user_model
from rest_framework import viewsets
from rest_framework.throttling import AnonRateThrottle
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


class CustomLoginView(TokenObtainPairView):
    serializer_class = CustomTokenObtainPairSerializer
    throttle_classes = [LoginThrottle]