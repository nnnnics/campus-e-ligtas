"""Responder and student access: what each role sees and receives."""

import asyncio

from asgiref.sync import async_to_sync
from channels.layers import get_channel_layer
from channels.testing import WebsocketCommunicator
from django.contrib.auth import get_user_model
from django.test import TestCase, TransactionTestCase
from rest_framework.test import APIClient
from rest_framework_simplejwt.tokens import AccessToken

from campus_eligtas_backend.asgi import application
from .models import Incident, IncidentLog, Node

User = get_user_model()
def make_user(username, role, **extra):
    # No password: the tests sign in with force_authenticate or a token,
    # and skipping password hashing keeps the tests fast.
    return User.objects.create_user(username=username, password=None, role=role, **extra)


def client_for(user):
    client = APIClient()
    client.force_authenticate(user)
    return client


class Fixtures:
    def make_world(self):
        self.safety = make_user("safety", "safety_admin")
        self.drrm = make_user("drrm", "drrm_admin")
        self.ustp = make_user("ustp", "university_admin")
        self.responder = make_user("guard1", "responder", first_name="Ana", last_name="Cruz")
        self.other_responder = make_user("guard2", "responder")
        self.student = make_user("stud1", "student", student_number="2021-00001")
        self.other_student = make_user("stud2", "student", student_number="2021-00002")
        self.no_number_student = make_user("stud3", "student")

        self.node = Node.objects.create(node_id="ELN-001", student_number="2021-00001")
        self.other_node = Node.objects.create(node_id="ELN-002", student_number="2021-00002")

        self.mine = Incident.objects.create(
            node=self.node, trigger_type="Medical", level=1, status="verified",
            latitude=8.486, longitude=124.657,
        )
        self.theirs = Incident.objects.create(
            node=self.other_node, trigger_type="Earthquake", level=1, status="verified",
        )


class IncidentVisibilityTests(Fixtures, TestCase):
    def setUp(self):
        self.make_world()

    def ids(self, user):
        response = client_for(user).get("/api/incidents/")
        self.assertEqual(response.status_code, 200)
        data = response.json()
        rows = data["results"] if isinstance(data, dict) else data
        return {row["id"] for row in rows}

    def test_safety_sees_all(self):
        self.assertEqual(self.ids(self.safety), {self.mine.id, self.theirs.id})

    def test_responder_sees_only_assigned(self):
        self.assertEqual(self.ids(self.responder), set())
        self.mine.assigned_to = self.responder
        self.mine.save()
        self.assertEqual(self.ids(self.responder), {self.mine.id})
        self.assertEqual(self.ids(self.other_responder), set())

    def test_responder_cannot_open_other_incident(self):
        response = client_for(self.responder).get(f"/api/incidents/{self.theirs.id}/")
        self.assertEqual(response.status_code, 404)

    def test_student_sees_only_own_wearable(self):
        self.assertEqual(self.ids(self.student), {self.mine.id})
        self.assertEqual(self.ids(self.other_student), {self.theirs.id})

    def test_student_number_match_ignores_case_and_spaces(self):
        self.node.student_number = " 2021-00001 "
        self.node.save()
        self.assertEqual(self.ids(self.student), {self.mine.id})

    def test_student_without_number_sees_nothing(self):
        self.assertEqual(self.ids(self.no_number_student), set())

    def test_responder_and_student_cannot_act(self):
        for user in (self.responder, self.student):
            response = client_for(user).post(f"/api/incidents/{self.mine.id}/resolve/")
            self.assertEqual(response.status_code, 403)

    def test_student_number_is_unique(self):
        from django.db import IntegrityError, transaction
        with self.assertRaises(IntegrityError), transaction.atomic():
            make_user("dup", "student", student_number="2021-00001")

    def test_blank_student_numbers_are_allowed_many_times(self):
        make_user("blank1", "student")
        make_user("blank2", "responder")


class DispatchTests(Fixtures, TestCase):
    def setUp(self):
        self.make_world()
        self.client = client_for(self.safety)

    def dispatch(self, **data):
        return self.client.post(f"/api/incidents/{self.mine.id}/dispatch/", data, format="json")

    def test_dispatch_needs_a_responder(self):
        response = self.dispatch(response_unit="Team Alpha")
        self.assertEqual(response.status_code, 400)
        self.mine.refresh_from_db()
        self.assertEqual(self.mine.status, "verified")

    def test_dispatch_rejects_non_responder(self):
        response = self.dispatch(assigned_to=self.student.id)
        self.assertEqual(response.status_code, 400)

    def test_dispatch_rejects_inactive_responder(self):
        self.responder.is_active = False
        self.responder.save()
        self.assertEqual(self.dispatch(assigned_to=self.responder.id).status_code, 400)

    def test_dispatch_assigns_responder_and_note_is_optional(self):
        response = self.dispatch(assigned_to=self.responder.id)
        self.assertEqual(response.status_code, 200)
        incident = response.json()["incident"]
        self.assertEqual(incident["status"], "dispatched")
        self.assertEqual(incident["assigned_to"], self.responder.id)
        self.assertEqual(incident["assigned_to_name"], "Ana Cruz")
        self.assertEqual(incident["response_unit"], "")
        self.assertTrue(
            IncidentLog.objects.filter(incident=self.mine, action="Dispatched",
                                       remarks="Dispatched: Ana Cruz").exists()
        )

    def test_dispatch_keeps_unit_as_note(self):
        response = self.dispatch(assigned_to=str(self.responder.id), response_unit="Team Alpha")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["incident"]["response_unit"], "Team Alpha")

    def test_responder_list(self):
        response = self.client.get("/api/responders/")
        self.assertEqual(response.status_code, 200)
        names = {row["username"] for row in response.json()}
        self.assertEqual(names, {"guard1", "guard2"})

    def test_responder_list_is_staff_only(self):
        for user in (self.responder, self.student, self.drrm):
            self.assertEqual(client_for(user).get("/api/responders/").status_code, 403)


class AuditLogTests(Fixtures, TestCase):
    def setUp(self):
        self.make_world()
        IncidentLog.objects.create(incident=self.mine, action="Verified", performed_by=self.safety)

    def test_ustp_admin_reads_audit_log(self):
        response = client_for(self.ustp).get("/api/audit-log/")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()[0]["action"], "Verified")
        self.assertEqual(response.json()[0]["performed_by"], "safety")

    def test_main_admin_reads_audit_log(self):
        main = make_user("main", "main_admin")
        self.assertEqual(client_for(main).get("/api/audit-log/").status_code, 200)

    def test_others_cannot_read_audit_log(self):
        for user in (self.safety, self.responder, self.student):
            self.assertEqual(client_for(user).get("/api/audit-log/").status_code, 403)


class ResponderGpsTests(Fixtures, TestCase):
    def setUp(self):
        self.make_world()

    def test_responder_can_share_location(self):
        response = client_for(self.responder).post(
            "/api/responder-location/", {"latitude": 8.486, "longitude": 124.657}, format="json"
        )
        self.assertEqual(response.status_code, 200)

    def test_student_cannot_share_location(self):
        response = client_for(self.student).post(
            "/api/responder-location/", {"latitude": 8.486, "longitude": 124.657}, format="json"
        )
        self.assertEqual(response.status_code, 403)


class PeopleNotificationTests(Fixtures, TestCase):
    """notify_people: only the assigned responder and the wearable's student."""

    def setUp(self):
        self.make_world()
        self.layer = get_channel_layer()

    def listen(self, user):
        channel = async_to_sync(self.layer.new_channel)()
        async_to_sync(self.layer.group_add)(f"emergency_user_{user.id}", channel)
        return channel

    def received(self, channel, timeout=0.3):
        """The next message on the channel, or None if nothing arrives."""
        async def get():
            try:
                return await asyncio.wait_for(self.layer.receive(channel), timeout)
            except asyncio.TimeoutError:
                return None
        return async_to_sync(get)()

    def test_dispatch_notifies_responder_and_student_only(self):
        responder = self.listen(self.responder)
        student = self.listen(self.student)
        other_student = self.listen(self.other_student)
        other_responder = self.listen(self.other_responder)

        client_for(self.safety).post(
            f"/api/incidents/{self.mine.id}/dispatch/",
            {"assigned_to": self.responder.id}, format="json",
        )

        to_responder = self.received(responder)
        self.assertIsNotNone(to_responder)
        self.assertEqual(to_responder["type"], "emergency_notification")
        self.assertEqual(to_responder["emergency"]["id"], self.mine.id)
        self.assertIsNotNone(self.received(student))
        self.assertIsNone(self.received(other_student))
        self.assertIsNone(self.received(other_responder))

    def test_new_sos_notifies_its_student(self):
        student = self.listen(self.student)
        other_student = self.listen(self.other_student)

        response = APIClient().post("/api/device/alert/", {
            "node_id": "ELN-001", "device_key": self.node.device_key,
            "trigger_type": "Medical", "level": 1,
        }, format="json")
        self.assertEqual(response.status_code, 201)

        message = self.received(student)
        self.assertIsNotNone(message)
        self.assertIn("received", message["emergency"]["message"])
        self.assertIsNone(self.received(other_student))


class WebsocketAccessTests(Fixtures, TransactionTestCase):
    """Responders and students may connect but are not in the role groups."""

    def setUp(self):
        self.make_world()

    async def connect(self, user):
        token = str(AccessToken.for_user(user))
        communicator = WebsocketCommunicator(application, f"/ws/emergency/?token={token}")
        connected, _ = await communicator.connect()
        return communicator, connected

    def test_roles_can_connect(self):
        async def run():
            for user in (self.safety, self.responder, self.student):
                communicator, connected = await self.connect(user)
                self.assertTrue(connected, user.role)
                await communicator.disconnect()
        async_to_sync(run)()

    def test_main_admin_connects_but_gets_no_safety_alerts(self):
        # Main admin is live only for "data changed" messages (live_updates.py)
        main = make_user("main", "main_admin")

        async def run():
            communicator, connected = await self.connect(main)
            self.assertTrue(connected)
            await get_channel_layer().group_send(
                "emergency_notifications_safety_admin",
                {"type": "emergency_notification", "emergency": {"id": 1}},
            )
            self.assertTrue(await communicator.receive_nothing(timeout=0.3))
            await communicator.disconnect()
        async_to_sync(run)()

    def test_responder_does_not_get_safety_broadcast(self):
        async def run():
            safety, _ = await self.connect(self.safety)
            responder, _ = await self.connect(self.responder)

            await get_channel_layer().group_send(
                "emergency_notifications_safety_admin",
                {"type": "emergency_notification", "emergency": {"id": 1}},
            )

            self.assertEqual((await safety.receive_json_from(timeout=2))["emergency"]["id"], 1)
            self.assertTrue(await responder.receive_nothing(timeout=0.5))

            await get_channel_layer().group_send(
                f"emergency_user_{self.responder.id}",
                {"type": "emergency_notification", "emergency": {"id": 2}},
            )
            self.assertEqual((await responder.receive_json_from(timeout=2))["emergency"]["id"], 2)

            await safety.disconnect()
            await responder.disconnect()
        async_to_sync(run)()


class MeEndpointTests(Fixtures, TestCase):
    def setUp(self):
        self.make_world()

    def test_student_sees_linked_wearable(self):
        data = client_for(self.student).get("/api/accounts/me/").json()
        self.assertEqual(data["role"], "student")
        self.assertEqual([d["node_id"] for d in data["devices"]], ["ELN-001"])

    def test_student_without_number_has_no_devices(self):
        data = client_for(self.no_number_student).get("/api/accounts/me/").json()
        self.assertEqual(data["devices"], [])

    def test_staff_has_no_device_list(self):
        data = client_for(self.safety).get("/api/accounts/me/").json()
        self.assertNotIn("devices", data)

    def test_needs_login(self):
        self.assertEqual(APIClient().get("/api/accounts/me/").status_code, 401)
