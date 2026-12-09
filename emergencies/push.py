"""Web Push: alerts that reach a phone or computer even when no E-LIGTAS page is open.

Free: each browser's own push service (Google, Mozilla, Apple, Microsoft) carries
the message. The message is encrypted for that one browser, so the push service
cannot read it. Sending happens after the database change is saved and in a
background thread, so a slow push service never delays an alert or a dashboard.

Who gets a push is decided by the callers in views.py (the same people who get
the live dashboard notification).
"""
import base64
import json
import logging
import threading
from urllib.parse import urlsplit

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec
from django.conf import settings
from django.db import connection, transaction
from django.utils import timezone
from py_vapid import Vapid
from pywebpush import WebPushException, webpush

from .models import PushSubscription, WebPushKey

logger = logging.getLogger(__name__)

# The page each role opens when they tap the notification
ROLE_PAGE = {
    "safety_admin": "verification.html",
    "drrm_admin": "verification.html",
    "university_admin": "university-dashboard.html",
    "main_admin": "admin-dashboard.html",
    "responder": "responder-dashboard.html",
    "student": "student-dashboard.html",
}

# Only real browser push services: the server never posts to an address a user
# could point at something else (for example a machine inside Render's network).
PUSH_HOSTS = {"fcm.googleapis.com", "android.googleapis.com", "updates.push.services.mozilla.com"}
PUSH_HOST_SUFFIXES = (".push.apple.com", ".notify.windows.com", ".push.services.mozilla.com")

MAX_PER_USER = 10          # browsers/phones one account may register
TTL_SECONDS = 60 * 60      # an alert older than an hour is no longer useful
SEND_TIMEOUT = 10

# Tests switch this off to send in the same thread
run_in_background = True


def b64url(data):
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def b64url_decode(text):
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def new_key_pair():
    """A fresh P-256 key pair, both halves base64url (raw private value, uncompressed public point)."""
    key = ec.generate_private_key(ec.SECP256R1())
    private = key.private_numbers().private_value.to_bytes(32, "big")
    public = key.public_key().public_bytes(
        serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint
    )
    return b64url(private), b64url(public)


def key_pair():
    """(private, public) from the environment, else from the database (made once)."""
    if settings.VAPID_PRIVATE_KEY and settings.VAPID_PUBLIC_KEY:
        return settings.VAPID_PRIVATE_KEY, settings.VAPID_PUBLIC_KEY
    row = WebPushKey.objects.order_by("id").first()
    if row is None:
        private, public = new_key_pair()
        WebPushKey.objects.create(private_key=private, public_key=public)
        # If two requests raced, both use the oldest row
        row = WebPushKey.objects.order_by("id").first()
    return row.private_key, row.public_key


def public_key():
    return key_pair()[1]


def allowed_endpoint(endpoint):
    try:
        parts = urlsplit(endpoint)
    except ValueError:
        return False
    host = (parts.hostname or "").lower()
    if parts.scheme != "https" or not host or parts.username or parts.password:
        return False
    if parts.port not in (None, 443):
        return False
    return host in PUSH_HOSTS or host.endswith(PUSH_HOST_SUFFIXES)


def incident_message(incident, message):
    """Title, body and tag shown on the phone. Same tag = a newer update replaces the older one."""
    kind = incident.trigger_type or "Emergency"
    place = incident.building.name if getattr(incident, "building", None) else "Outside registered buildings"
    return {
        "title": f"E-LIGTAS: Level {incident.level} {kind} SOS",
        "body": f"{message} ({place})",
        "tag": f"incident-{incident.id}",
        "incident": incident.id,
    }


def to_role(role, incident, message):
    """Push to every active account of one role."""
    queue({"user__role": role, "user__is_active": True}, incident_message(incident, message))


def to_users(user_ids, incident, message):
    """Push to these accounts only."""
    user_ids = [user_id for user_id in user_ids if user_id]
    if user_ids:
        queue({"user_id__in": user_ids, "user__is_active": True}, incident_message(incident, message))


def queue(filters, message):
    """Send once the current database change is saved; never raises."""
    def start():
        try:
            targets = list(
                PushSubscription.objects.filter(**filters)
                .values("id", "endpoint", "p256dh", "auth", "user__role")
            )
            if not targets:
                return
            private, _public = key_pair()
        except Exception:
            logger.exception("Could not prepare push messages")
            return
        if run_in_background:
            threading.Thread(target=deliver, args=(targets, message, private), daemon=True).start()
        else:
            deliver(targets, message, private)

    transaction.on_commit(start)


def deliver(targets, message, private):
    vapid = Vapid.from_raw(private.encode("ascii"))   # takes the base64url text itself
    sent, gone = [], []
    for target in targets:
        payload = dict(message, url=ROLE_PAGE.get(target["user__role"], "index.html"))
        try:
            webpush(
                subscription_info={
                    "endpoint": target["endpoint"],
                    "keys": {"p256dh": target["p256dh"], "auth": target["auth"]},
                },
                data=json.dumps(payload),
                vapid_private_key=vapid,
                vapid_claims={"sub": settings.VAPID_SUBJECT},
                ttl=TTL_SECONDS,
                headers={"Urgency": "high"},
                timeout=SEND_TIMEOUT,
            )
            sent.append(target["id"])
        except WebPushException as error:
            code = getattr(error.response, "status_code", None)
            if code in (404, 410):
                gone.append(target["id"])      # the browser unsubscribed or was reset
            else:
                logger.warning("Push to subscription %s failed: %s", target["id"], code or error)
        except Exception:
            logger.exception("Push to subscription %s failed", target["id"])

    try:
        if gone:
            PushSubscription.objects.filter(id__in=gone).delete()
        if sent:
            PushSubscription.objects.filter(id__in=sent).update(last_sent_at=timezone.now())
    except Exception:
        logger.exception("Could not record push results")
    finally:
        if run_in_background:
            connection.close()   # this thread's own database connection
