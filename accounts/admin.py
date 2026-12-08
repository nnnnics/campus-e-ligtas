
from django.contrib import admin
from django.contrib.auth.admin import UserAdmin
from .models import User


@admin.register(User)
class CustomUserAdmin(UserAdmin):
    model = User

    list_display = (
        "username",
        "email",
        "role",
        "student_number",
        "is_staff",
        "is_active",
    )

    search_fields = ("username", "first_name", "last_name", "email", "student_number")
    list_filter = ("role", "is_active")

    fieldsets = UserAdmin.fieldsets + (
        ("Campus E-LIGTAS Role", {
            "fields": ("role", "status", "phone", "student_number"),
            "description": "Students: the student number links the account to "
                           "their wearable (the device's student number).",
        }),
    )

    add_fieldsets = UserAdmin.add_fieldsets + (
        ("Campus E-LIGTAS Role", {
            "fields": ("role", "phone", "student_number"),
        }),
    )
