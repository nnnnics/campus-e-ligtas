
from django.urls import path
from .consumers import EmergencyNotificationConsumer

websocket_urlpatterns = [
    path(
        "ws/emergency/",
        EmergencyNotificationConsumer.as_asgi()
    ),
]
