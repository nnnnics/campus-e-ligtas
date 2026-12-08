from django.contrib.auth import password_validation
from rest_framework import exceptions, serializers
from rest_framework_simplejwt.serializers import TokenObtainPairSerializer

from .models import User


class UserSerializer(serializers.ModelSerializer):
    """Used by USTP Admin to view and manage accounts."""

    password = serializers.CharField(
        write_only=True,
        required=False,
        min_length=8
    )

    class Meta:
        model = User
        fields = [
            'id',
            'username',
            'email',
            'password',
            'first_name',
            'last_name',
            'role',
            'status',
            'phone',
            'student_number',
            'created_at'
        ]
        read_only_fields = ['id', 'created_at']

    def validate_password(self, value):
        password_validation.validate_password(value)
        return value

    def validate(self, attrs):
        request = self.context.get("request")

        # A new account must have a password
        if self.instance is None and not attrs.get("password"):
            raise serializers.ValidationError(
                {"password": "Password is required."}
            )

        # Only the main admin can create or assign the main admin role
        if (
            attrs.get("role") == "main_admin"
            and request
            and request.user.role != "main_admin"
        ):
            raise serializers.ValidationError(
                {"role": "Only the main admin can assign this role."}
            )

        # Admins cannot lock themselves out
        if self.instance and request and self.instance.pk == request.user.pk:
            if attrs.get("status") == "inactive" or (
                "role" in attrs and attrs["role"] != self.instance.role
            ):
                raise serializers.ValidationError(
                    "You cannot deactivate or change the role of your own account."
                )

        return attrs

    @staticmethod
    def _sync_active(validated_data):
        # Keep Django's is_active in step with the status field
        if "status" in validated_data:
            validated_data["is_active"] = validated_data["status"] == "active"

    def create(self, validated_data):
        self._sync_active(validated_data)
        return User.objects.create_user(**validated_data)

    def update(self, instance, validated_data):
        password = validated_data.pop('password', None)
        self._sync_active(validated_data)

        for attr, value in validated_data.items():
            setattr(instance, attr, value)

        if password:
            instance.set_password(password)

        instance.save()
        return instance


class RegisterSerializer(serializers.ModelSerializer):
    """Public sign-up. The role can NEVER be chosen by the person signing up."""

    password = serializers.CharField(
        write_only=True,
        required=True,
        min_length=8
    )

    class Meta:
        model = User
        fields = [
            'id',
            'username',
            'email',
            'password',
            'first_name',
            'last_name',
            'phone',
        ]
        read_only_fields = ['id']

    def validate_password(self, value):
        password_validation.validate_password(value)
        return value

    def create(self, validated_data):
        return User.objects.create_user(
            role='student',
            status='active',
            **validated_data
        )


class CustomTokenObtainPairSerializer(TokenObtainPairSerializer):

    @classmethod
    def get_token(cls, user):
        token = super().get_token(user)
        token["role"] = user.role
        return token

    def validate(self, attrs):
        data = super().validate(attrs)

        if self.user.status != "active":
            raise exceptions.AuthenticationFailed(
                "This account is inactive. Please contact the USTP Admin."
            )

        data["role"] = self.user.role
        data["username"] = self.user.username

        return data