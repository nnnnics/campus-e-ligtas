from django.contrib import admin

from .models import Node, PushSubscription


@admin.register(Node)
class NodeAdmin(admin.ModelAdmin):
    """Wearables. The student number links a wearable to a student account
    (User.student_number), so the student sees the wearable's alerts."""

    list_display = ("node_id", "student_name", "student_number", "connection", "status", "last_update")
    search_fields = ("node_id", "student_name", "student_number")
    list_filter = ("status", "connection")
    readonly_fields = ("device_key", "connection", "last_update", "latitude", "longitude")

    fieldsets = (
        ("Wearable", {
            "fields": ("node_id", "status", "sensors"),
        }),
        ("Student", {
            "fields": (
                "student_name", "student_number", "year_level", "section",
                "guardian_name", "guardian_number",
            ),
            "description": "The student number must match the student's account "
                           "(Users > the student > Student number).",
        }),
        ("Device key", {
            "fields": ("device_key",),
            "description": "Put this key in the wearable's firmware with its node ID. "
                           "Created automatically when the wearable is saved.",
        }),
        ("Last report", {
            "fields": ("connection", "last_update", "latitude", "longitude"),
        }),
    )

    def get_form(self, request, obj=None, **kwargs):
        form = super().get_form(request, obj, **kwargs)
        # An empty list [] is a valid sensor list
        if "sensors" in form.base_fields:
            form.base_fields["sensors"].required = False
        return form


@admin.register(PushSubscription)
class PushSubscriptionAdmin(admin.ModelAdmin):
    """Browsers and phones that turned on push alerts. Delete one to stop its alerts."""

    list_display = ("user", "push_service", "created_at", "last_sent_at")
    list_filter = ("user__role",)
    search_fields = ("user__username",)
    readonly_fields = ("user", "endpoint", "p256dh", "auth", "created_at", "last_sent_at")

    @admin.display(description="Push service")
    def push_service(self, obj):
        from urllib.parse import urlsplit
        return urlsplit(obj.endpoint).hostname

    def has_add_permission(self, request):
        return False
