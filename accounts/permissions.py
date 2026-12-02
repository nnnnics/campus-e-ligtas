from rest_framework.permissions import BasePermission


class IsUniversityAdminOrMainAdmin(BasePermission):
    """
    Allows only University Admin and Main Admin accounts.
    """

    def has_permission(self, request, view):
        return (
            request.user
            and request.user.is_authenticated
            and request.user.role in [
                'university_admin',
                'main_admin'
            ]
        )
