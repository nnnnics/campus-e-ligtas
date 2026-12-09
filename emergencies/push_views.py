"""API for js/push.js: get the server's public key, turn push alerts on or off
for this browser. Any signed-in account may register; what each account
receives is decided in views.py (notify / notify_people)."""
from django.db import transaction
from rest_framework import status
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from . import push
from .models import PushSubscription


class PushKeyView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        return Response({"public_key": push.public_key()})


def read_subscription(data):
    """(endpoint, p256dh, auth) from the browser's PushSubscription JSON, or an error text."""
    if not isinstance(data, dict):
        return None, "Send the subscription as JSON."
    endpoint = data.get("endpoint")
    keys = data.get("keys") if isinstance(data.get("keys"), dict) else {}
    p256dh, auth = keys.get("p256dh"), keys.get("auth")
    if not isinstance(endpoint, str) or len(endpoint) > 1000 or not push.allowed_endpoint(endpoint):
        return None, "This push address is not from a known browser push service."
    for value, limit in ((p256dh, 200), (auth, 100)):
        if not isinstance(value, str) or not value or len(value) > limit:
            return None, "The subscription keys are missing or too long."
        try:
            push.b64url_decode(value)
        except (ValueError, TypeError):
            return None, "The subscription keys are not valid."
    return (endpoint, p256dh, auth), None


class PushSubscribeView(APIView):
    permission_classes = [IsAuthenticated]

    def post(self, request):
        parsed, error = read_subscription(request.data)
        if error:
            return Response({"detail": error}, status=status.HTTP_400_BAD_REQUEST)
        endpoint, p256dh, auth = parsed

        with transaction.atomic():
            # The same browser used by a new person now belongs to that person
            PushSubscription.objects.update_or_create(
                endpoint=endpoint,
                defaults={"user": request.user, "p256dh": p256dh, "auth": auth},
            )
            extra = list(
                PushSubscription.objects.filter(user=request.user)
                .order_by("-created_at", "-id")
                .values_list("id", flat=True)[push.MAX_PER_USER:]
            )
            if extra:
                PushSubscription.objects.filter(id__in=extra).delete()

        return Response({"enabled": True}, status=status.HTTP_201_CREATED)


class PushUnsubscribeView(APIView):
    permission_classes = [IsAuthenticated]

    def post(self, request):
        endpoint = request.data.get("endpoint") if isinstance(request.data, dict) else None
        if isinstance(endpoint, str):
            PushSubscription.objects.filter(user=request.user, endpoint=endpoint).delete()
        return Response(status=status.HTTP_204_NO_CONTENT)
