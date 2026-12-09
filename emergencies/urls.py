from django.urls import path
from .views import (
    AuditLogView,
    DeviceAlertView,
    DeviceStatusView,
    ResponderListView,
    ResponderLocationView,
)
from .push_views import PushKeyView, PushSubscribeView, PushUnsubscribeView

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
    path("push/key/", PushKeyView.as_view(), name="push-key"),
    path("push/subscribe/", PushSubscribeView.as_view(), name="push-subscribe"),
    path("push/unsubscribe/", PushUnsubscribeView.as_view(), name="push-unsubscribe"),
    path(
        "device/status/",
        DeviceStatusView.as_view(),
        name="device-status"
    ),
]