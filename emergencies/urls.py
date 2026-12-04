from django.urls import path
from .views import ResponderLocationView, DeviceAlertView, DeviceStatusView

urlpatterns = [
    path(
        "responder-location/",
        ResponderLocationView.as_view(),
        name="responder-location"
    ),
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