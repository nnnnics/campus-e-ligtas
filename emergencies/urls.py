from django.urls import path
from .views import ResponderLocationView

urlpatterns = [
    path(
        "responder-location/",
        ResponderLocationView.as_view(),
        name="responder-location"
    ),
]