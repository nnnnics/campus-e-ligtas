from django.urls import path
from .views import (
    AuditLogView,
    DeviceAlertView,
    DeviceStatusView,
    ResponderListView,
    ResponderLocationView,
)

urlpatterns = [
    path(
        "responder-location/",
        ResponderLocationView.as_view(),
        name="responder-location"
    ),
    path("responders/", ResponderListView.as_view(), name="responders"),
    path("audit-log/", AuditLogView.as_view(), name="audit-log"),
    path(
        "device/alert/",
        DeviceAlertView.as_view(),
        name="device-alert"
    ),
    path(
        "device/status/",
        DeviceStatusView.as_view(),
        name="device-status"
    ),
]