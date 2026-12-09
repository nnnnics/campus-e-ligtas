from urllib.parse import parse_qs

from channels.db import database_sync_to_async
from channels.generic.websocket import AsyncJsonWebsocketConsumer
from django.contrib.auth import get_user_model
from rest_framework_simplejwt.tokens import AccessToken

# Who may receive live emergency notifications
ALLOWED_ROLES = ["safety_admin", "drrm_admin", "university_admin", "main_admin",
                 "responder", "student"]

# These roles also receive every update sent to their role.
# Responders and students only get updates about their own incidents,
# sent to their personal group (see emergencies/views.py notify_people).
# Main admin gets only the "data changed" messages (see emergencies/live_updates.py).
ROLE_GROUP_ROLES = ["safety_admin", "drrm_admin", "university_admin", "main_admin"]


@database_sync_to_async
def get_user_from_token(token):
    validated_token = AccessToken(token)

    User = get_user_model()

    user = User.objects.get(id=validated_token["user_id"])

    if not user.is_active:
        raise ValueError("Inactive user")

    return user


class EmergencyNotificationConsumer(AsyncJsonWebsocketConsumer):

    async def connect(self):
        query_string = self.scope["query_string"].decode()
        query_params = parse_qs(query_string)

        tokens = query_params.get("token", [])

        if not tokens:
            await self.close(code=4401)
            return

        try:
            self.user = await get_user_from_token(tokens[0])
        except Exception:
            await self.close(code=4401)
            return

        # Safety Office gets new alerts, DRRM gets Level 2 escalations,
        # USTP Admin gets dispatch notifications. Responders get their
        # assigned incidents, students get updates on their own alerts.
        role = getattr(self.user, "role", None)
        if role not in ALLOWED_ROLES:
            await self.close(code=4403)
            return

        self.group_names = [f"emergency_user_{self.user.id}"]
        if role in ROLE_GROUP_ROLES:
            self.group_names.append(f"emergency_notifications_{role}")

        for group in self.group_names:
            await self.channel_layer.group_add(group, self.channel_name)

        await self.accept()

    async def disconnect(self, close_code):
        for group in getattr(self, "group_names", []):
            await self.channel_layer.group_discard(group, self.channel_name)

    async def emergency_notification(self, event):
        await self.send_json({
            "type": "emergency_notification",
            "emergency": event["emergency"]
        })

    async def data_changed(self, event):
        # Staff only: one kind of data changed, reload that list
        await self.send_json({"type": "data_changed", "kind": event["kind"]})

    async def node_seen(self, event):
        # Staff only: a wearable reported (at most once a minute per wearable)
        await self.send_json({"type": "node_seen", "node": event["node"]})

    async def device_location(self, event):
        # A device with an open alert reported a new GPS position
        await self.send_json({
            "type": "device_location",
            "location": event["location"]
        })