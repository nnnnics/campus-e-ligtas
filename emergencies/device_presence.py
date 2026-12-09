"""Live device presence, kept in memory.

Each wearable reports to /api/device/status/ every 5 seconds. Saving every
report would keep the Neon database awake all day and use up its free
compute hours, so the reports are kept here and the database is written
only when it matters:

* the device moved DEVICE_MOVE_WRITE_M meters (default 10) or more from the
  position last saved, or it is the device's first report since the server
  started;
* every DEVICE_HEARTBEAT_SECONDS (default 10 minutes), one query marks all
  the devices that are still reporting as online (the heartbeat).

SOS alerts do not go through here. They are always saved and sent at once
(DeviceAlertView).

The dashboards read live status and position from here (NodeSerializer), so
they stay current between database writes. Moving markers of open alerts
are still sent over the websocket on every report.

This memory belongs to one server process. Render's free plan runs one
process, which is what this is built for. With more than one process, move
this state to a shared store such as Redis.
"""

import secrets
import threading
import time
from dataclasses import dataclass
from datetime import datetime, timedelta

from django.conf import settings
from django.db import transaction
from django.db.models.signals import post_delete, post_save
from django.dispatch import receiver
from django.utils import timezone

from .geo import distance_m
from .models import Incident, Node

FINAL_STATUSES = ("resolved", "false_alarm")

# A node that has not reported for this long is shown as offline
NODE_TIMEOUT_SECONDS = 120

# A reporting device is announced to the open dashboards ("node_seen") at
# most this often, so they keep it online without asking the database.
# Must stay below NODE_TIMEOUT_SECONDS.
ANNOUNCE_SECONDS = 60

# A node_id that does not exist is remembered for this long, so a
# misconfigured device does not query the database every 5 seconds
UNKNOWN_NODE_SECONDS = 60
UNKNOWN_NODE_LIMIT = 1000


def move_write_m():
    return float(getattr(settings, "DEVICE_MOVE_WRITE_M", 10))


def heartbeat_seconds():
    return float(getattr(settings, "DEVICE_HEARTBEAT_SECONDS", 600))


@dataclass
class OpenIncident:
    id: int
    status: str
    level: int
    assigned_to_id: int | None


@dataclass
class Device:
    node_id: str
    device_key: str
    saved_latitude: float | None = None   # position in the database
    saved_longitude: float | None = None
    saved_at: datetime | None = None      # last write by this process
    seen_at: datetime | None = None       # last report
    latitude: float | None = None         # last reported position
    longitude: float | None = None
    pushed_latitude: float | None = None  # last position sent to the live maps
    pushed_longitude: float | None = None
    incident: OpenIncident | None = None
    incident_loaded: bool = False
    incident_version: int = 0
    announced_at: datetime | None = None  # last "node_seen" to the dashboards


_lock = threading.Lock()
_devices = {}   # node_id -> Device
_unknown = {}   # node_id -> time.monotonic() until which it is known missing
_last_heartbeat = None


def reset():
    """Forget everything (used by the tests)."""
    global _last_heartbeat
    with _lock:
        _devices.clear()
        _unknown.clear()
        _last_heartbeat = None


def forget(node_id):
    """The node changed in the database (new key, deleted...): reload it."""
    with _lock:
        _devices.pop(str(node_id), None)
        _unknown.pop(str(node_id), None)


def drop_incident(node_id):
    """An incident of this node changed: look it up again next time."""
    with _lock:
        device = _devices.get(str(node_id))
        if device is not None:
            device.incident = None
            device.incident_loaded = False
            device.incident_version += 1


def _to_float(value):
    return float(value) if value is not None else None


# ---------------------------------------------------------------
# Status reports
# ---------------------------------------------------------------
def authenticate(node_id, device_key):
    """Return the Device if node_id and device_key match, otherwise None.
    Only the first report after a restart or a change reads the database."""
    node_id = str(node_id or "")
    device_key = str(device_key or "")

    with _lock:
        device = _devices.get(node_id)
        missing_until = _unknown.get(node_id)

    if device is None:
        if missing_until and missing_until > time.monotonic():
            return None

        node = (
            Node.objects
            .filter(pk=node_id)
            .only("node_id", "device_key", "latitude", "longitude")
            .first()
        )

        if node is None:
            with _lock:
                if len(_unknown) >= UNKNOWN_NODE_LIMIT:
                    _unknown.clear()
                _unknown[node_id] = time.monotonic() + UNKNOWN_NODE_SECONDS
            return None

        loaded = Device(
            node_id=node.node_id,
            device_key=node.device_key,
            saved_latitude=_to_float(node.latitude),
            saved_longitude=_to_float(node.longitude),
        )
        with _lock:
            device = _devices.setdefault(node_id, loaded)

    if device.device_key and secrets.compare_digest(
        device.device_key.encode(), device_key.encode()
    ):
        return device

    return None


def report(device, latitude=None, longitude=None):
    """Record one report. Returns the fields to save now, or None to skip
    the database."""
    now = timezone.now()

    with _lock:
        device.seen_at = now
        has_fix = latitude is not None and longitude is not None
        if has_fix:
            device.latitude, device.longitude = latitude, longitude

        write = device.saved_at is None
        if has_fix and (
            device.saved_latitude is None
            or distance_m(
                device.saved_latitude, device.saved_longitude, latitude, longitude
            ) >= move_write_m()
        ):
            write = True

        if not write:
            return None

        device.saved_at = now
        updates = {"connection": "online", "last_update": now}
        if has_fix:
            device.saved_latitude, device.saved_longitude = latitude, longitude
            updates["latitude"] = latitude
            updates["longitude"] = longitude
        return updates


def announce_due(device, moved):
    """True when the dashboards should hear about this device now: its first
    report, a saved move (10 m or more), or ANNOUNCE_SECONDS since the last
    announcement. Call after report()."""
    now = timezone.now()
    with _lock:
        due = (
            moved
            or device.announced_at is None
            or (now - device.announced_at).total_seconds() >= ANNOUNCE_SECONDS
        )
        if due:
            device.announced_at = now
        return due


def heartbeat_due():
    """Every DEVICE_HEARTBEAT_SECONDS, returns the node ids that reported
    recently, to mark them online with one query. Otherwise []."""
    global _last_heartbeat
    now = time.monotonic()

    with _lock:
        if _last_heartbeat is None:
            _last_heartbeat = now
            return []
        if now - _last_heartbeat < heartbeat_seconds():
            return []

        _last_heartbeat = now
        limit = timezone.now() - timedelta(seconds=NODE_TIMEOUT_SECONDS)
        return [
            device.node_id
            for device in _devices.values()
            if device.seen_at and device.seen_at >= limit
        ]


def open_incident(device):
    """The node's newest open incident, or None. Read from the database
    only after a change (see the signals below)."""
    with _lock:
        if device.incident_loaded:
            return device.incident
        version = device.incident_version

    row = (
        Incident.objects
        .filter(node_id=device.node_id)
        .exclude(status__in=FINAL_STATUSES)
        .order_by("-created_at")
        .values("id", "status", "level", "assigned_to_id")
        .first()
    )
    incident = OpenIncident(**row) if row else None

    with _lock:
        # Keep it only if nothing changed while it was being read
        if device.incident_version == version:
            device.incident = incident
            device.incident_loaded = True

    return incident


def should_push(device, latitude, longitude):
    """True once per new position, to move the marker on the live maps."""
    with _lock:
        if (device.pushed_latitude, device.pushed_longitude) == (latitude, longitude):
            return False
        device.pushed_latitude, device.pushed_longitude = latitude, longitude
        return True


# ---------------------------------------------------------------
# For the dashboards
# ---------------------------------------------------------------
def live(node_id):
    """(seen_at, latitude, longitude) from the last report, or None."""
    with _lock:
        device = _devices.get(str(node_id))
        if device is None or device.seen_at is None:
            return None
        return device.seen_at, device.latitude, device.longitude


def position(node_id):
    """The newest known (latitude, longitude) of a device, or None."""
    state = live(node_id)
    if state and state[1] is not None:
        return state[1], state[2]
    return None


def is_online(node):
    """Online if the node reported within NODE_TIMEOUT_SECONDS."""
    seen_at = node.last_update
    connection = node.connection

    state = live(node.node_id)
    if state and (seen_at is None or state[0] > seen_at):
        seen_at, connection = state[0], "online"

    limit = timezone.now() - timedelta(seconds=NODE_TIMEOUT_SECONDS)
    return connection == "online" and seen_at is not None and seen_at >= limit


# ---------------------------------------------------------------
# Keep the memory in step with the database
# ---------------------------------------------------------------
def _now_and_on_commit(func, *args):
    func(*args)
    # Again after the commit, so a report read during the transaction
    # cannot keep the old data
    transaction.on_commit(lambda: func(*args))


@receiver(post_save, sender=Node)
@receiver(post_delete, sender=Node)
def _node_changed(sender, instance, **kwargs):
    _now_and_on_commit(forget, instance.node_id)


@receiver(post_save, sender=Incident)
@receiver(post_delete, sender=Incident)
def _incident_changed(sender, instance, **kwargs):
    if instance.node_id:
        _now_and_on_commit(drop_incident, instance.node_id)
