"""Tells the open staff dashboards when their data changed.

Dashboards no longer reload every 15 seconds while their live connection is
up: they reload one list only when the server says it changed. That keeps
the free Neon database asleep while nothing happens.

    {"type": "data_changed", "kind": "incidents"}   reload that list
    {"type": "node_seen", "node": {...}}            a wearable is online here

Kinds: incidents, nodes, responders, buildings, accounts. A message carries
no data, so it is safe to send to every staff role. "node_seen" carries the
same fields as /api/nodes/ shows publicly to staff (id, position, time).
"""
import logging

from asgiref.sync import async_to_sync
from channels.layers import get_channel_layer
from django.contrib.auth import get_user_model
from django.db import transaction
from django.db.models.signals import post_delete, post_save

from .models import Building, Incident, IncidentLog, Node, ResponderLocation

logger = logging.getLogger(__name__)

STAFF_LIVE_ROLES = ("safety_admin", "drrm_admin", "university_admin", "main_admin")
STAFF_GROUPS = [f"emergency_notifications_{role}" for role in STAFF_LIVE_ROLES]


def send_to_staff(event):
    """Send one message to every connected staff dashboard. Never raises:
    a live update must not break the request that caused it."""
    try:
        layer = get_channel_layer()
        if layer is None:
            return
        for group in STAFF_GROUPS:
            async_to_sync(layer.group_send)(group, event)
    except Exception:
        logger.exception("Could not send a live update")


def data_changed(kind):
    """After the current transaction commits, tell the dashboards that one
    kind of data changed (nothing is sent if the transaction rolls back)."""
    transaction.on_commit(lambda: send_to_staff({"type": "data_changed", "kind": kind}))


def node_seen(device):
    """A wearable reported: show it online at its latest position."""
    send_to_staff({
        "type": "node_seen",
        "node": {
            "node_id": device.node_id,
            "connection": "online",
            "last_update": device.seen_at.isoformat() if device.seen_at else None,
            "latitude": device.latitude,
            "longitude": device.longitude,
        },
    })


# ---------------------------------------------------------------
# Every save or delete of these models is a change of that kind
# ---------------------------------------------------------------
KINDS = {
    Incident: "incidents",
    IncidentLog: "incidents",
    Node: "nodes",
    ResponderLocation: "responders",
    Building: "buildings",
}


def _on_model_change(sender, **kwargs):
    data_changed(KINDS[sender])


def _on_user_change(sender, **kwargs):
    # Logging in only stamps last_login: not a change anyone needs to see
    if set(kwargs.get("update_fields") or ()) == {"last_login"}:
        return
    data_changed("accounts")


for _model in KINDS:
    post_save.connect(_on_model_change, sender=_model, dispatch_uid=f"live-{_model.__name__}-save")
    post_delete.connect(_on_model_change, sender=_model, dispatch_uid=f"live-{_model.__name__}-delete")

post_save.connect(_on_user_change, sender=get_user_model(), dispatch_uid="live-user-save")
post_delete.connect(_on_user_change, sender=get_user_model(), dispatch_uid="live-user-delete")
