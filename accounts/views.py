from django.contrib.auth import get_user_model
from rest_framework import generics, permissions, viewsets
from rest_framework.throttling import AnonRateThrottle
from rest_framework_simplejwt.views import TokenObtainPairView

from .permissions import IsUniversityAdminOrMainAdmin
from .serializers import (
    CustomTokenObtainPairSerializer,
    RegisterSerializer,
    UserSerializer,
)

User = get_user_model()


class LoginThrottle(AnonRateThrottle):
    scope = "login"
    rate = "20/min"


class RegisterThrottle(AnonRateThrottle):
    scope = "register"
    rate = "30/hour"


class UserViewSet(viewsets.ModelViewSet):
    """USTP Admin: view, add and edit accounts. Accounts are deactivated, not deleted."""

    queryset = User.objects.all().order_by('-created_at')
    serializer_class = UserSerializer
    permission_classes = [IsUniversityAdminOrMainAdmin]
    http_method_names = ["get", "post", "patch", "head", "options"]

    def get_queryset(self):
        queryset = User.objects.all().order_by('-created_at')

        # Only the main admin can see main admin accounts
        if self.request.user.role != "main_admin":
            queryset = queryset.exclude(role="main_admin")

        return queryset


class RegisterView(generics.CreateAPIView):
    queryset = User.objects.all()
    permission_classes = (permissions.AllowAny,)
    authentication_classes = []  # an old token in the browser must not block sign-up
    serializer_class = RegisterSerializer
    throttle_classes = [RegisterThrottle]


class CustomLoginView(TokenObtainPairView):
    serializer_class = CustomTokenObtainPairSerializer
    throttle_classes = [LoginThrottle]