"""Open dashboards reload only when something changed (no polling while live)."""
from datetime import timedelta
from unittest import mock

from asgiref.sync import async_to_sync
from channels.layers import get_channel_layer
from channels.testing import WebsocketCommunicator
from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.test import TestCase, TransactionTestCase
from django.utils import timezone
from rest_framework.test import APIClient
from rest_framework_simplejwt.tokens import AccessToken

from . import device_presence, live_updates
from .models import Building, Incident, Node, ResponderLocation
from .tests_presence import LAT, LNG, THREE_M, listen, receive

User = get_user_model()
STAFF = ("safety_admin", "drrm_admin", "university_admin", "main_admin")


def drain(channel):
    """Every message waiting on a channel."""
    messages = []
    while True:
        try:
            messages.append(receive(channel, seconds=0.05))
        except TimeoutError:
            return messages


class DataChangedTests(TestCase):
    def setUp(self):
        self.channels = {role: listen(f"emergency_notifications_{role}") for role in STAFF}
        self.student = listen("emergency_user_999")

    def changed(self, role="safety_admin"):
        return [m["kind"] for m in drain(self.channels[role]) if m["type"] == "data_changed"]

    def test_new_incident_tells_every_staff_dashboard(self):
        node = Node.objects.create(node_id="ELN-001")
        drain(self.channels["safety_admin"])
        with self.captureOnCommitCallbacks(execute=True):
            Incident.objects.create(node=node, trigger_type="Medical", level=1)
        for role in STAFF:
            self.assertIn("incidents", self.changed(role), role)
        self.assertEqual(drain(self.student), [])   # students get only their own updates

    def test_message_waits_for_the_commit(self):
        node = Node.objects.create(node_id="ELN-001")
        drain(self.channels["safety_admin"])
        with self.captureOnCommitCallbacks(execute=False) as callbacks:
            Incident.objects.create(node=node, trigger_type="Medical", level=1)
            self.assertEqual(self.changed(), [])
        self.assertTrue(callbacks)

    def test_each_kind_of_change(self):
        cases = [
            ("nodes", lambda: Node.objects.create(node_id="ELN-002")),
            ("buildings", lambda: Building.objects.create(name="Test hall", latitude=LAT, longitude=LNG)),
            ("accounts", lambda: User.objects.create_user("someone", password="x-pass-12345")),
        ]
        for kind, change in cases:
            with self.subTest(kind), self.captureOnCommitCallbacks(execute=True):
                change()
            self.assertIn(kind, self.changed())

    def test_responder_location_and_stop_tracking(self):
        responder = User.objects.create_user("resp1", password="x-pass-12345", role="responder")
        client = APIClient()
        client.force_authenticate(responder)
        drain(self.channels["safety_admin"])

        with self.captureOnCommitCallbacks(execute=True):
            client.post("/api/responder-location/", {"latitude": LAT, "longitude": LNG}, format="json")
        self.assertIn("responders", self.changed())

        with self.captureOnCommitCallbacks(execute=True):
            response = client.post("/api/responder-location/", {"is_tracking": False}, format="json")
        self.assertEqual(response.status_code, 200)
        self.assertFalse(ResponderLocation.objects.get(user=responder).is_tracking)
        self.assertIn("responders", self.changed())

    def test_login_time_update_is_not_a_change(self):
        user = User.objects.create_user("someone", password="x-pass-12345")
        drain(self.channels["safety_admin"])
        with self.captureOnCommitCallbacks(execute=True):
            user.last_login = timezone.now()
            user.save(update_fields=["last_login"])
        self.assertEqual(self.changed(), [])


class NodeSeenTests(TestCase):
    def setUp(self):
        cache.clear()
        device_presence.reset()
        self.client = APIClient()
        self.node = Node.objects.create(node_id="ELN-001")
        self.key = self.node.device_key
        self.status(LAT, LNG)            # first report: loads the device
        self.safety = listen("emergency_notifications_safety_admin")

    def status(self, lat, lng):
        return self.client.post(
            "/api/device/status/",
            {"node_id": "ELN-001", "device_key": self.key, "latitude": lat, "longitude": lng},
            format="json",
        )

    def seen(self):
        return [m["node"] for m in drain(self.safety) if m["type"] == "node_seen"]

    def test_reporting_device_is_announced_once_a_minute_without_the_database(self):
        with self.assertNumQueries(0):
            self.status(LAT + THREE_M, LNG)
        self.assertEqual(self.seen(), [])     # announced on the first report already

        later = timezone.now() + timedelta(seconds=device_presence.ANNOUNCE_SECONDS + 1)
        with mock.patch("django.utils.timezone.now", return_value=later):
            with self.assertNumQueries(0):
                self.status(LAT + 2 * THREE_M, LNG)
        [node] = self.seen()
        self.assertEqual(node["node_id"], "ELN-001")
        self.assertEqual(node["connection"], "online")
        self.assertAlmostEqual(node["latitude"], LAT + 2 * THREE_M)
        self.assertAlmostEqual(node["longitude"], LNG)
        self.assertTrue(node["last_update"])

    def test_move_of_10_m_is_announced_right_away(self):
        self.status(LAT + 0.0001, LNG)
        [node] = self.seen()
        self.assertAlmostEqual(node["latitude"], LAT + 0.0001)


class MainAdminLiveTests(TransactionTestCase):
    def test_main_admin_receives_changes_live(self):
        from campus_eligtas_backend.asgi import application

        admin = User.objects.create_user("boss", password="x-pass-12345", role="main_admin")
        token = str(AccessToken.for_user(admin))

        async def scenario():
            communicator = WebsocketCommunicator(application, f"/ws/emergency/?token={token}")
            connected, _ = await communicator.connect()
            self.assertTrue(connected)
            await get_channel_layer().group_send(
                "emergency_notifications_main_admin", {"type": "data_changed", "kind": "accounts"}
            )
            message = await communicator.receive_json_from(timeout=2)
            await communicator.disconnect()
            return message

        self.assertEqual(async_to_sync(scenario)(), {"type": "data_changed", "kind": "accounts"})

    def test_send_to_staff_never_breaks_the_request(self):
        with mock.patch.object(live_updates, "get_channel_layer", side_effect=RuntimeError("down")):
            with self.assertLogs("emergencies.live_updates", level="ERROR"):
                live_updates.send_to_staff({"type": "data_changed", "kind": "nodes"})   # no exception
