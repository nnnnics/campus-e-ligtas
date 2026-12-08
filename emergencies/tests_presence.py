"""Device status reports: the database is skipped unless the device moved,
SOS alerts are always saved, and the live maps still get every move."""

import asyncio
import time
from datetime import timedelta

from asgiref.sync import async_to_sync
from channels.layers import get_channel_layer
from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from . import device_presence
from .models import Incident, Node

User = get_user_model()

LAT, LNG = 8.4857, 124.6567
THREE_M = 0.000027   # about 3 m of latitude
ELEVEN_M = 0.0001    # about 11 m of latitude


def receive(channel, seconds=1):
    layer = get_channel_layer()

    async def wait():
        return await asyncio.wait_for(layer.receive(channel), seconds)

    return async_to_sync(wait)()


def listen(group):
    layer = get_channel_layer()
    channel = async_to_sync(layer.new_channel)()
    async_to_sync(layer.group_add)(group, channel)
    return channel


class DevicePresenceTests(TestCase):
    def setUp(self):
        cache.clear()  # request throttle counters
        device_presence.reset()
        self.client = APIClient()
        self.node = Node.objects.create(node_id="ELN-001")
        self.key = self.node.device_key

    def status(self, lat=None, lng=None, node_id="ELN-001", key=None):
        data = {"node_id": node_id, "device_key": key or self.key}
        if lat is not None:
            data.update(latitude=lat, longitude=lng)
        return self.client.post("/api/device/status/", data, format="json")

    def alert(self, lat=LAT, lng=LNG):
        return self.client.post(
            "/api/device/alert/",
            {
                "node_id": "ELN-001",
                "device_key": self.key,
                "trigger_type": "Medical",
                "level": 1,
                "latitude": lat,
                "longitude": lng,
            },
            format="json",
        )

    def saved(self):
        return Node.objects.get(pk="ELN-001")

    # -- database writes ------------------------------------------------
    def test_first_report_is_saved(self):
        self.assertEqual(self.status(LAT, LNG).json(), {"status": "idle"})

        node = self.saved()
        self.assertEqual(node.connection, "online")
        self.assertAlmostEqual(float(node.latitude), LAT)
        self.assertAlmostEqual(float(node.longitude), LNG)

    def test_small_move_skips_the_database(self):
        self.status(LAT, LNG)

        with self.assertNumQueries(0):
            response = self.status(LAT + THREE_M, LNG)

        self.assertEqual(response.json(), {"status": "idle"})
        self.assertAlmostEqual(float(self.saved().latitude), LAT)

    def test_report_without_gps_skips_the_database(self):
        self.status(LAT, LNG)

        with self.assertNumQueries(0):
            self.assertEqual(self.status().json(), {"status": "idle"})

    def test_move_of_10_m_is_saved(self):
        self.status(LAT, LNG)

        with self.assertNumQueries(1):
            self.status(LAT + ELEVEN_M, LNG)

        self.assertAlmostEqual(float(self.saved().latitude), LAT + ELEVEN_M)

    def test_heartbeat_marks_reporting_devices_online_in_one_query(self):
        other = Node.objects.create(node_id="ELN-002")
        self.status(LAT, LNG)
        self.status(LAT, LNG, node_id="ELN-002", key=other.device_key)

        old = timezone.now() - timedelta(minutes=30)
        Node.objects.update(last_update=old, connection="offline")

        # Heartbeat interval has passed
        device_presence._last_heartbeat = time.monotonic() - 10_000

        with self.assertNumQueries(1):
            self.status(LAT, LNG)

        for node in Node.objects.all():
            self.assertEqual(node.connection, "online")
            self.assertGreater(node.last_update, old)

        # Not again until the next interval
        with self.assertNumQueries(0):
            self.status(LAT, LNG)

    # -- dashboards -----------------------------------------------------
    def test_dashboards_show_the_newest_report(self):
        self.status(LAT, LNG)
        self.status(LAT + THREE_M, LNG)  # not saved
        Node.objects.update(last_update=timezone.now() - timedelta(minutes=5))

        staff = User.objects.create_user("safety", password=None, role="safety_admin")
        client = APIClient()
        client.force_authenticate(staff)
        data = client.get("/api/nodes/ELN-001/").json()

        self.assertEqual(data["connection"], "online")
        self.assertAlmostEqual(float(data["latitude"]), LAT + THREE_M)
        self.assertNotIn("device_key", data)

    def test_device_that_stopped_reporting_shows_offline(self):
        self.status(LAT, LNG)
        state = device_presence._devices["ELN-001"]
        state.seen_at = timezone.now() - timedelta(minutes=5)
        Node.objects.update(last_update=state.seen_at)

        self.assertFalse(device_presence.is_online(self.saved()))

    # -- SOS and live maps ----------------------------------------------
    def test_sos_is_always_saved_and_sent_live(self):
        self.status(LAT, LNG)
        self.status(LAT, LNG)  # memory says: no open alert
        safety = listen("emergency_notifications_safety_admin")

        response = self.alert()

        self.assertEqual(response.status_code, 201)
        incident = Incident.objects.get(pk=response.json()["id"])
        message = receive(safety)
        self.assertEqual(message["type"], "emergency_notification")
        self.assertEqual(message["emergency"]["id"], incident.id)

        # The device learns about its alert on the next report
        self.assertEqual(
            self.status(LAT, LNG).json(),
            {"incident_id": incident.id, "status": "pending", "level": 1},
        )

    def test_sos_without_gps_uses_newest_reported_position(self):
        self.status(LAT, LNG)
        self.status(LAT + THREE_M, LNG)  # not saved

        response = self.client.post(
            "/api/device/alert/",
            {"node_id": "ELN-001", "device_key": self.key, "trigger_type": "Medical", "level": 2},
            format="json",
        )

        incident = Incident.objects.get(pk=response.json()["id"])
        self.assertAlmostEqual(float(incident.latitude), LAT + THREE_M)

    def test_moves_of_open_alert_are_sent_live_without_the_database(self):
        incident_id = self.alert().json()["id"]
        self.status(LAT, LNG)  # loads the open alert
        safety = listen("emergency_notifications_safety_admin")

        with self.assertNumQueries(0):
            response = self.status(LAT + THREE_M, LNG)

        self.assertEqual(
            response.json(), {"incident_id": incident_id, "status": "pending", "level": 1}
        )
        message = receive(safety)
        self.assertEqual(message["type"], "device_location")
        self.assertAlmostEqual(message["location"]["latitude"], LAT + THREE_M)

    def test_same_position_is_not_sent_twice(self):
        self.alert()
        self.status(LAT, LNG)
        safety = listen("emergency_notifications_safety_admin")

        self.status(LAT, LNG)

        with self.assertRaises(asyncio.TimeoutError):
            receive(safety, seconds=0.2)

    def test_status_change_reaches_the_device(self):
        incident_id = self.alert().json()["id"]
        self.assertEqual(self.status(LAT, LNG).json()["status"], "pending")

        incident = Incident.objects.get(pk=incident_id)
        incident.status = "verified"
        incident.save()
        self.assertEqual(self.status(LAT, LNG).json()["status"], "verified")

        incident.status = "resolved"
        incident.save()
        self.assertEqual(self.status(LAT, LNG).json(), {"status": "idle"})

    # -- device keys ----------------------------------------------------
    def test_wrong_key_is_refused(self):
        self.assertEqual(self.status(LAT, LNG, key="wrong").status_code, 401)

    def test_rotated_key_is_refused(self):
        self.status(LAT, LNG)

        self.node.device_key = ""
        self.node.save()

        self.assertEqual(self.status(LAT, LNG).status_code, 401)
        self.assertEqual(self.status(LAT, LNG, key=self.node.device_key).status_code, 200)

    def test_unknown_node_is_not_looked_up_on_every_report(self):
        self.assertEqual(self.status(node_id="ELN-404").status_code, 401)

        with self.assertNumQueries(0):
            self.assertEqual(self.status(node_id="ELN-404").status_code, 401)

        # Registering it works at once
        node = Node.objects.create(node_id="ELN-404")
        response = self.status(node_id="ELN-404", key=node.device_key)
        self.assertEqual(response.status_code, 200)


class DeploymentTests(TestCase):
    def setUp(self):
        cache.clear()
        device_presence.reset()

    def test_health_check_does_not_touch_the_database(self):
        with self.assertNumQueries(0):
            response = self.client.get("/health/")

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"status": "ok"})
        self.assertEqual(self.client.head("/health/").status_code, 200)
        self.assertEqual(self.client.post("/health/").status_code, 405)

    def test_device_limit_is_per_wearable_not_per_campus_address(self):
        from rest_framework.test import APIRequestFactory
        from rest_framework.request import Request
        from rest_framework.parsers import JSONParser
        from .views import DeviceThrottle

        factory = APIRequestFactory()

        def key(node_id):
            raw = factory.post(
                "/api/device/status/", {"node_id": node_id}, format="json",
                REMOTE_ADDR="203.0.113.7",
            )
            return DeviceThrottle().get_cache_key(Request(raw, parsers=[JSONParser()]), None)

        self.assertNotEqual(key("ELN-001"), key("ELN-002"))
        self.assertEqual(key("ELN-001"), key("ELN-001"))

    def test_admin_can_register_a_wearable_for_a_student(self):
        admin_user = User.objects.create_superuser("root", password=None)
        self.client.force_login(admin_user)

        response = self.client.post("/admin/emergencies/node/add/", {
            "node_id": "ELN-050",
            "status": "normal",
            "sensors": "[]",
            "student_name": "Juan Dela Cruz",
            "student_number": " 2021-00050 ",
            "year_level": "", "section": "", "guardian_name": "", "guardian_number": "",
        })

        self.assertEqual(response.status_code, 302, response.content[:2000])
        node = Node.objects.get(pk="ELN-050")
        self.assertEqual(node.student_number, "2021-00050")
        self.assertEqual(len(node.device_key), 32)
        page = self.client.get(f"/admin/emergencies/node/{node.pk}/change/").content.decode()
        self.assertIn(node.device_key, page)
