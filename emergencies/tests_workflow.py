"""The whole incident workflow, from the wearable's SOS to the end:

Level 1: pending -> verified -> dispatched -> resolved
Level 2: pending -> verified -> escalated -> drrm_confirmed -> dispatched -> resolved
Any level: pending -> false_alarm (rejected)

Plus the HTTPS settings used on Render.
"""

import asyncio
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

from asgiref.sync import async_to_sync
from channels.layers import get_channel_layer
from django.conf import settings
from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.test import SimpleTestCase, TestCase, override_settings
from rest_framework.test import APIClient

from . import device_presence
from .models import Incident, Node, SystemSetting

User = get_user_model()
LAT, LNG = 8.4857, 124.6567


def receive_all(channel, seconds=0.3):
    """Every message waiting on a channel layer channel."""
    layer = get_channel_layer()
    messages = []

    async def drain():
        while True:
            try:
                messages.append(await asyncio.wait_for(layer.receive(channel), seconds))
            except asyncio.TimeoutError:
                return

    async_to_sync(drain)()
    return messages


class WorkflowTests(TestCase):
    def setUp(self):
        cache.clear()
        device_presence.reset()

        def person(username, role, **extra):
            user = User.objects.create_user(username, password=None, role=role, **extra)
            client = APIClient()
            client.force_authenticate(user)
            return user, client

        self.safety, self.safety_api = person("safety", "safety_admin")
        self.drrm, self.drrm_api = person("drrm", "drrm_admin")
        self.ustp, self.ustp_api = person("ustp", "university_admin")
        self.responder, self.responder_api = person(
            "guard1", "responder", first_name="Ana", last_name="Cruz"
        )
        self.student, self.student_api = person(
            "stud1", "student", student_number="2021-00001"
        )

        self.node = Node.objects.create(node_id="ELN-001", student_number="2021-00001")
        self.device = APIClient()

        layer = get_channel_layer()
        self.channels = {}
        for name, group in {
            "safety": "emergency_notifications_safety_admin",
            "drrm": "emergency_notifications_drrm_admin",
            "ustp": "emergency_notifications_university_admin",
            "responder": f"emergency_user_{self.responder.id}",
            "student": f"emergency_user_{self.student.id}",
        }.items():
            channel = async_to_sync(layer.new_channel)()
            async_to_sync(layer.group_add)(group, channel)
            self.channels[name] = channel

    # -- helpers --------------------------------------------------------
    def sos(self, level):
        response = self.device.post("/api/device/alert/", {
            "node_id": "ELN-001",
            "device_key": self.node.device_key,
            "trigger_type": "Medical",
            "level": level,
            "latitude": LAT,
            "longitude": LNG,
        }, format="json")
        self.assertEqual(response.status_code, 201)
        return response.json()["id"]

    def device_status(self):
        return self.device.post("/api/device/status/", {
            "node_id": "ELN-001", "device_key": self.node.device_key,
        }, format="json").json()

    def step(self, client, incident_id, action, expect=200, **data):
        response = client.post(f"/api/incidents/{incident_id}/{action}/", data, format="json")
        self.assertEqual(response.status_code, expect, response.content)
        return response.json()

    def messages(self, name):
        return [
            m["emergency"]["message"]
            for m in receive_all(self.channels[name])
            if m["type"] == "emergency_notification"
        ]

    def visible_ids(self, client):
        data = client.get("/api/incidents/").json()
        rows = data["results"] if isinstance(data, dict) else data
        return {row["id"] for row in rows}

    def log_actions(self, incident_id):
        incident = Incident.objects.get(pk=incident_id)
        return list(incident.logs.order_by("id").values_list("action", flat=True))

    # -- Level 1 --------------------------------------------------------
    def test_level_1_from_sos_to_resolved(self):
        incident_id = self.sos(level=1)
        self.assertEqual(self.messages("safety"), ["New Level 1 SOS alert."])
        self.assertEqual(len(self.messages("student")), 1)  # "received"
        self.assertEqual(self.device_status()["status"], "pending")

        data = self.step(self.safety_api, incident_id, "confirm")
        self.assertEqual(data["incident"]["status"], "verified")
        self.assertEqual(self.device_status()["status"], "verified")

        data = self.step(
            self.safety_api, incident_id, "dispatch",
            assigned_to=self.responder.id, response_unit="Gate 1 team",
        )
        self.assertEqual(data["incident"]["status"], "dispatched")
        self.assertEqual(data["incident"]["assigned_to_name"], "Ana Cruz")
        self.assertEqual(self.messages("ustp"), ["Personnel dispatched: Ana Cruz (Gate 1 team)"])
        self.assertIn(incident_id, self.visible_ids(self.responder_api))
        self.assertEqual(len(self.messages("responder")), 1)

        self.step(self.safety_api, incident_id, "resolve")
        self.assertEqual(self.device_status(), {"status": "idle"})

        incident = Incident.objects.get(pk=incident_id)
        self.assertEqual(incident.status, "resolved")
        self.assertEqual(incident.verified_by, self.safety)
        self.assertEqual(incident.dispatched_by, self.safety)
        self.assertTrue(incident.location_confirmed)
        self.assertLess(incident.verified_at, incident.dispatched_at)
        self.assertLess(incident.dispatched_at, incident.resolved_at)
        self.assertEqual(
            self.log_actions(incident_id),
            ["Alert received", "Verified", "Dispatched", "Resolved"],
        )

        # The student saw every step of their own alert
        self.assertEqual(len(self.messages("student")), 3)
        # The audit log shows who did each step
        audit = self.ustp_api.get("/api/audit-log/").json()
        audit = audit["results"] if isinstance(audit, dict) else audit
        self.assertTrue(any(
            row.get("action") == "Resolved" and "safety" in json.dumps(row) for row in audit
        ))

    def test_level_1_cannot_be_escalated(self):
        incident_id = self.sos(level=1)
        self.step(self.safety_api, incident_id, "confirm")
        self.step(self.safety_api, incident_id, "escalate", expect=400)
        self.assertNotIn(incident_id, self.visible_ids(self.drrm_api))

    # -- Level 2 --------------------------------------------------------
    def test_level_2_from_sos_to_resolved(self):
        incident_id = self.sos(level=2)

        # DRRM sees nothing until the Safety Office escalates
        self.assertNotIn(incident_id, self.visible_ids(self.drrm_api))
        self.step(self.drrm_api, incident_id, "drrm-confirm", expect=404)

        data = self.step(self.safety_api, incident_id, "confirm")
        self.assertIn("Escalate it to DRRM", data["message"])

        # Level 2 cannot be dispatched before DRRM confirms
        self.step(self.safety_api, incident_id, "dispatch",
                  expect=400, assigned_to=self.responder.id)

        self.step(self.safety_api, incident_id, "escalate")
        self.assertEqual(
            self.messages("drrm"),
            ["Level 2 emergency escalated by the Safety Office. Please confirm."],
        )
        self.assertIn(incident_id, self.visible_ids(self.drrm_api))
        self.assertEqual(self.device_status()["status"], "escalated")

        self.step(self.drrm_api, incident_id, "drrm-confirm")
        self.assertIn(
            "DRRM confirmed the Level 2 emergency. You may dispatch personnel.",
            self.messages("safety"),
        )

        self.step(self.safety_api, incident_id, "dispatch", assigned_to=self.responder.id)
        self.step(self.safety_api, incident_id, "resolve")

        incident = Incident.objects.get(pk=incident_id)
        self.assertEqual(incident.status, "resolved")
        self.assertEqual(incident.drrm_confirmed_by, self.drrm)
        self.assertIsNotNone(incident.escalated_at)
        self.assertEqual(
            self.log_actions(incident_id),
            ["Alert received", "Verified", "Escalated", "Confirmed by DRRM",
             "Dispatched", "Resolved"],
        )

    def test_escalation_switched_off_in_settings(self):
        SystemSetting.objects.update_or_create(id=1, defaults={"forward_to_drrm": False})
        incident_id = self.sos(level=2)
        self.step(self.safety_api, incident_id, "confirm")

        data = self.step(self.safety_api, incident_id, "escalate", expect=400)
        self.assertIn("turned off", data["error"])

    # -- Reject ---------------------------------------------------------
    def test_reject_as_false_alarm(self):
        incident_id = self.sos(level=2)

        self.step(self.safety_api, incident_id, "reject", remarks="Pressed by accident")

        incident = Incident.objects.get(pk=incident_id)
        self.assertEqual(incident.status, "false_alarm")
        self.assertEqual(incident.verified_by, self.safety)
        self.assertEqual(incident.logs.last().remarks, "Pressed by accident")
        self.assertEqual(self.device_status(), {"status": "idle"})

        # A closed alert cannot move again
        for action in ("confirm", "reject", "escalate", "resolve"):
            self.step(self.safety_api, incident_id, action, expect=400)

    def test_only_pending_alerts_can_be_rejected(self):
        incident_id = self.sos(level=1)
        self.step(self.safety_api, incident_id, "confirm")
        self.step(self.safety_api, incident_id, "reject", expect=400)

    # -- Order and permissions ------------------------------------------
    def test_steps_out_of_order_are_refused(self):
        incident_id = self.sos(level=1)
        self.step(self.safety_api, incident_id, "dispatch",
                  expect=400, assigned_to=self.responder.id)
        self.step(self.safety_api, incident_id, "resolve", expect=400)
        self.assertEqual(Incident.objects.get(pk=incident_id).status, "pending")
        self.assertEqual(self.log_actions(incident_id), ["Alert received"])

    def test_dispatch_needs_an_active_responder(self):
        incident_id = self.sos(level=1)
        self.step(self.safety_api, incident_id, "confirm")

        self.step(self.safety_api, incident_id, "dispatch", expect=400)
        self.step(self.safety_api, incident_id, "dispatch",
                  expect=400, assigned_to=self.student.id)
        self.responder.is_active = False
        self.responder.save()
        self.step(self.safety_api, incident_id, "dispatch",
                  expect=400, assigned_to=self.responder.id)
        self.assertEqual(Incident.objects.get(pk=incident_id).status, "verified")

    def test_each_step_belongs_to_one_role(self):
        incident_id = self.sos(level=1)

        for client in (self.drrm_api, self.ustp_api, self.responder_api, self.student_api):
            for action in ("confirm", "reject", "dispatch", "resolve"):
                response = client.post(f"/api/incidents/{incident_id}/{action}/", {}, format="json")
                self.assertIn(response.status_code, (403, 404), (client, action))

        self.step(self.safety_api, incident_id, "drrm-confirm", expect=403)
        self.assertEqual(Incident.objects.get(pk=incident_id).status, "pending")

    def test_devices_cannot_be_used_to_skip_steps(self):
        incident_id = self.sos(level=1)
        response = self.device.post(f"/api/incidents/{incident_id}/confirm/", {}, format="json")
        self.assertEqual(response.status_code, 401)


# ---------------------------------------------------------------
# HTTPS on Render
# ---------------------------------------------------------------
NO_ENV_FILE = str(Path(settings.BASE_DIR) / "no-such-dir" / ".env")


def run_settings(env, expression="s.DATABASES['default']"):
    """Load the real settings in a new process and print one value as JSON."""
    script = (
        "import json, django, os;"
        "os.environ['DJANGO_SETTINGS_MODULE']='campus_eligtas_backend.settings';"
        "django.setup();"
        "from django.conf import settings as s;"
        f"print(json.dumps({expression}, default=str))"
    )
    clean = {k: v for k, v in os.environ.items()
             if k not in ("RENDER", "DATABASE_URL", "ENV_FILE", "SECRET_KEY")}
    clean.update(env)
    return subprocess.run(
        [sys.executable, "-c", script], env=clean, capture_output=True, text=True,
        cwd=Path(settings.BASE_DIR), timeout=60,
    )


class DatabaseSettingsTests(SimpleTestCase):
    """The app runs on Neon (Postgres) only; tests use a throwaway database."""

    def env_file(self, *lines):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        path = Path(folder.name) / ".env"
        path.write_text("\n".join(lines) + "\n", encoding="utf-8")
        return path

    def test_without_a_database_url_the_app_does_not_start(self):
        result = run_settings({"ENV_FILE": NO_ENV_FILE})
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("DATABASE_URL", result.stderr)
        self.assertNotIn("sqlite", result.stdout)

    def test_database_url_is_read_from_the_env_file(self):
        env_file = self.env_file(
            "# local settings",
            'DATABASE_URL="postgresql://u:p@ep-x-pooler.example.neon.tech/neondb?sslmode=require"',
        )
        result = run_settings({"ENV_FILE": str(env_file)})
        self.assertEqual(result.returncode, 0, result.stderr[-2000:])
        db = json.loads(result.stdout.strip().splitlines()[-1])
        self.assertEqual(db["ENGINE"], "django.db.backends.postgresql")
        self.assertEqual(db["HOST"], "ep-x-pooler.example.neon.tech")
        self.assertEqual(db["OPTIONS"]["sslmode"], "require")
        self.assertTrue(db["DISABLE_SERVER_SIDE_CURSORS"])

    def test_environment_variable_wins_over_the_env_file(self):
        env_file = self.env_file("DATABASE_URL=postgresql://u:p@from-file.example/db")
        result = run_settings({"ENV_FILE": str(env_file),
                               "DATABASE_URL": "postgresql://u:p@from-env.example/db"})
        self.assertEqual(result.returncode, 0, result.stderr[-2000:])
        self.assertEqual(json.loads(result.stdout.strip().splitlines()[-1])["HOST"], "from-env.example")

    def test_the_test_suite_never_uses_the_real_database(self):
        self.assertEqual(settings.DATABASES["default"]["ENGINE"], "django.db.backends.sqlite3")


class RenderHttpsSettingsTests(SimpleTestCase):
    """Loads the real settings with Render's environment in a new process."""

    def load(self, **env):
        script = (
            "import json, django, os;"
            "os.environ['DJANGO_SETTINGS_MODULE']='campus_eligtas_backend.settings';"
            "django.setup();"
            "from django.conf import settings as s;"
            "print(json.dumps({k: getattr(s, k, None) for k in ("
            "'DEBUG','SECURE_SSL_REDIRECT','SECURE_REDIRECT_EXEMPT','SECURE_HSTS_SECONDS',"
            "'SECURE_HSTS_INCLUDE_SUBDOMAINS','SESSION_COOKIE_SECURE','CSRF_COOKIE_SECURE',"
            "'ALLOWED_HOSTS','CSRF_TRUSTED_ORIGINS')}))"
        )
        clean = {k: v for k, v in os.environ.items()
                 if k not in ("RENDER", "DEBUG", "HTTPS_ONLY", "SECRET_KEY", "ALLOWED_HOSTS",
                              "RENDER_EXTERNAL_HOSTNAME", "CSRF_TRUSTED_ORIGINS", "DATABASE_URL")}
        clean.update(ENV_FILE=NO_ENV_FILE, DATABASE_URL="sqlite://:memory:")
        clean.update(env)
        result = subprocess.run(
            [sys.executable, "-c", script], env=clean, capture_output=True, text=True,
            cwd=Path(settings.BASE_DIR), timeout=60,
        )
        self.assertEqual(result.returncode, 0, result.stderr[-2000:])
        return json.loads(result.stdout.strip().splitlines()[-1])

    def test_on_render_https_is_enforced(self):
        s = self.load(
            RENDER="true", SECRET_KEY="k" * 20 + "abcdefghijklmnopqrstuvwxyz0123456789",
            RENDER_EXTERNAL_HOSTNAME="campus-eligtas-api.onrender.com",
        )
        self.assertFalse(s["DEBUG"])
        self.assertTrue(s["SECURE_SSL_REDIRECT"])
        self.assertEqual(s["SECURE_REDIRECT_EXEMPT"], [r"^health/$"])
        self.assertEqual(s["SECURE_HSTS_SECONDS"], 31536000)
        self.assertTrue(s["SECURE_HSTS_INCLUDE_SUBDOMAINS"])
        self.assertTrue(s["SESSION_COOKIE_SECURE"])
        self.assertTrue(s["CSRF_COOKIE_SECURE"])
        self.assertIn("campus-eligtas-api.onrender.com", s["ALLOWED_HOSTS"])
        self.assertIn("https://campus-eligtas-api.onrender.com", s["CSRF_TRUSTED_ORIGINS"])

    def test_on_your_computer_plain_http_still_works(self):
        s = self.load()
        self.assertTrue(s["DEBUG"])
        self.assertFalse(s["SECURE_SSL_REDIRECT"])
        self.assertEqual(s["SECURE_HSTS_SECONDS"], 0)
        self.assertFalse(s["SESSION_COOKIE_SECURE"])

    def test_render_without_secret_key_does_not_start(self):
        clean = {k: v for k, v in os.environ.items() if k != "SECRET_KEY"}
        clean.update(RENDER="true", ENV_FILE=NO_ENV_FILE, DATABASE_URL="sqlite://:memory:")
        result = subprocess.run(
            [sys.executable, "-c",
             "import os, django; os.environ['DJANGO_SETTINGS_MODULE']="
             "'campus_eligtas_backend.settings'; django.setup()"],
            env=clean, capture_output=True, text=True, cwd=Path(settings.BASE_DIR), timeout=60,
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("SECRET_KEY", result.stderr)


@override_settings(
    SECURE_SSL_REDIRECT=True,
    SECURE_REDIRECT_EXEMPT=[r"^health/$"],
    SECURE_HSTS_SECONDS=31536000,
    SECURE_HSTS_INCLUDE_SUBDOMAINS=True,
)
class HttpsRequestTests(SimpleTestCase):
    def test_http_is_redirected_to_https(self):
        response = self.client.get("/api/incidents/")
        self.assertEqual(response.status_code, 301)
        self.assertTrue(response["Location"].startswith("https://"))

    def test_https_through_render_proxy_gets_hsts(self):
        response = self.client.get("/health/", HTTP_X_FORWARDED_PROTO="https")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            response["Strict-Transport-Security"], "max-age=31536000; includeSubDomains"
        )

    def test_health_check_is_not_redirected(self):
        self.assertEqual(self.client.get("/health/").status_code, 200)
