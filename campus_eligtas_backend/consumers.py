from urllib.parse import parse_qs

from channels.db import database_sync_to_async
from channels.generic.websocket import AsyncJsonWebsocketConsumer
from django.contrib.auth import get_user_model
from rest_framework_simplejwt.tokens import AccessToken


@database_sync_to_async
def get_user_from_token(token):
    validated_token = AccessToken(token)

    User = get_user_model()

    return User.objects.get(
        id=validated_token["user_id"]
    )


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

        # Only DRRM and USTP Admin may receive emergency notifications.
        if self.user.role not in ["drrm_admin", "university_admin"]:
            await self.close(code=4403)
            return

        self.group_name = (
            f"emergency_notifications_{self.user.role}"
        )

        await self.channel_layer.group_add(
            self.group_name,
            self.channel_name
        )

        await self.accept()

    async def disconnect(self, close_code):
        if hasattr(self, "group_name"):
            await self.channel_layer.group_discard(
                self.group_name,
                self.channel_name
            )

    async def emergency_notification(self, event):
        await self.send_json({
            "type": "emergency_notification",
            "emergency": event["emergency"]
        })
