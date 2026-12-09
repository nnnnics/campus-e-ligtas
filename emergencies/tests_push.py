"""Web Push: subscribing, who receives which alert, and that what a push
service receives is really encrypted for the browser and signed by the server.
Nothing here talks to a real push service."""
import base64
import json
from unittest import mock

import http_ece
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.utils import encode_dss_signature
from django.contrib.auth import get_user_model
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from . import push
from .models import Node, PushSubscription, SystemSetting, WebPushKey

User = get_user_model()
FCM = "https://fcm.googleapis.com/fcm/send/abc123"
LAT, LNG = 8.4857, 124.6567


def b64(data):
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def unb64(text):
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


class Browser:
    """What a real browser makes when it subscribes: its own key pair and auth secret."""

    def __init__(self, endpoint=FCM):
        self.key = ec.generate_private_key(ec.SECP256R1())
        self.auth = b"0123456789abcdef"
        self.endpoint = endpoint

    def subscription(self):
        public = self.key.public_key().public_bytes(
            serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint
        )
        return {"endpoint": self.endpoint, "keys": {"p256dh": b64(public), "auth": b64(self.auth)}}

    def decrypt(self, body):
        return json.loads(http_ece.decrypt(body, private_key=self.key, auth_secret=self.auth, version="aes128gcm"))


def person(username, role, **extra):
    user = User.objects.create_user(username, password=None, role=role, **extra)
    client = APIClient()
    client.force_authenticate(user)
    return user, client


class PushApiTests(TestCase):
    def setUp(self):
        self.user, self.api = person("safety", "safety_admin")

    def test_key_is_made_once_and_is_a_p256_public_key(self):
        first = self.api.get("/api/push/key/").json()["public_key"]
        second = self.api.get("/api/push/key/").json()["public_key"]
        self.assertEqual(first, second)
        self.assertEqual(WebPushKey.objects.count(), 1)
        raw = unb64(first)
        self.assertEqual((len(raw), raw[0]), (65, 4))   # uncompressed P-256 point

    @override_settings(VAPID_PRIVATE_KEY="cHJpdg", VAPID_PUBLIC_KEY="from-env")
    def test_keys_from_the_environment_win(self):
        self.assertEqual(self.api.get("/api/push/key/").json()["public_key"], "from-env")
        self.assertFalse(WebPushKey.objects.exists())

    def test_must_be_signed_in(self):
        self.assertEqual(APIClient().get("/api/push/key/").status_code, 401)
        self.assertEqual(APIClient().post("/api/push/subscribe/", Browser().subscription(), format="json").status_code, 401)

    def test_subscribe_and_unsubscribe(self):
        browser = Browser()
        response = self.api.post("/api/push/subscribe/", browser.subscription(), format="json")
        self.assertEqual(response.status_code, 201)
        self.assertEqual(PushSubscription.objects.get().user, self.user)

        # Same browser again: still one row
        self.api.post("/api/push/subscribe/", browser.subscription(), format="json")
        self.assertEqual(PushSubscription.objects.count(), 1)

        response = self.api.post("/api/push/unsubscribe/", {"endpoint": FCM}, format="json")
        self.assertEqual(response.status_code, 204)
        self.assertFalse(PushSubscription.objects.exists())

    def test_only_real_push_services_are_accepted(self):
        for endpoint in [
            "http://fcm.googleapis.com/fcm/send/x",          # not https
            "https://169.254.169.254/latest/meta-data",       # cloud metadata address
            "https://localhost/push",
            "https://evil.example.com/fcm.googleapis.com",
            "https://fcm.googleapis.com.evil.example/x",
            "https://user:pw@fcm.googleapis.com/x",
            "https://fcm.googleapis.com:8443/x",
        ]:
            with self.subTest(endpoint=endpoint):
                response = self.api.post("/api/push/subscribe/", Browser(endpoint).subscription(), format="json")
                self.assertEqual(response.status_code, 400)
        for endpoint in [
            FCM,
            "https://updates.push.services.mozilla.com/wpush/v2/x",
            "https://web.push.apple.com/QAbc",
            "https://wns2-par02p.notify.windows.com/w/?token=x",
        ]:
            with self.subTest(endpoint=endpoint):
                response = self.api.post("/api/push/subscribe/", Browser(endpoint).subscription(), format="json")
                self.assertEqual(response.status_code, 201)

    def test_bad_keys_are_refused(self):
        data = Browser().subscription()
        data["keys"]["auth"] = ""
        self.assertEqual(self.api.post("/api/push/subscribe/", data, format="json").status_code, 400)
        data = Browser().subscription()
        data["keys"] = "nope"
        self.assertEqual(self.api.post("/api/push/subscribe/", data, format="json").status_code, 400)

    def test_a_browser_moves_to_whoever_signs_in_next(self):
        browser = Browser()
        self.api.post("/api/push/subscribe/", browser.subscription(), format="json")
        other, other_api = person("guard", "responder")
        other_api.post("/api/push/subscribe/", browser.subscription(), format="json")
        self.assertEqual(PushSubscription.objects.get().user, other)

    def test_someone_else_cannot_unsubscribe_my_browser(self):
        self.api.post("/api/push/subscribe/", Browser().subscription(), format="json")
        _, other_api = person("guard", "responder")
        other_api.post("/api/push/unsubscribe/", {"endpoint": FCM}, format="json")
        self.assertEqual(PushSubscription.objects.count(), 1)

    def test_at_most_ten_browsers_per_account(self):
        for number in range(12):
            self.api.post("/api/push/subscribe/", Browser(f"{FCM}/{number}").subscription(), format="json")
        endpoints = set(PushSubscription.objects.values_list("endpoint", flat=True))
        self.assertEqual(len(endpoints), 10)
        self.assertIn(f"{FCM}/11", endpoints)       # newest kept
        self.assertNotIn(f"{FCM}/0", endpoints)     # oldest dropped


@mock.patch.object(push, "run_in_background", False)
class PushDeliveryTests(TestCase):
    """Who gets a push for each step, and what reaches the push service."""

    def setUp(self):
        self.safety, self.safety_api = person("safety", "safety_admin")
        self.drrm, self.drrm_api = person("drrm", "drrm_admin")
        self.responder, self.responder_api = person("guard1", "responder", first_name="Ana")
        self.student, self.student_api = person("stud1", "student", student_number="2021-00001")
        self.node = Node.objects.create(node_id="ELN-001", student_number="2021-00001")
        self.browsers = {}
        for name, client in [("safety", self.safety_api), ("drrm", self.drrm_api),
                             ("responder", self.responder_api), ("student", self.student_api)]:
            browser = Browser(f"{FCM}/{name}")
            client.post("/api/push/subscribe/", browser.subscription(), format="json")
            self.browsers[name] = browser

    def sos(self, level=1):
        with self.captureOnCommitCallbacks(execute=True):
            response = APIClient().post("/api/device/alert/", {
                "node_id": "ELN-001", "device_key": self.node.device_key,
                "trigger_type": "Medical", "level": level, "latitude": LAT, "longitude": LNG,
            }, format="json")
        self.assertIn(response.status_code, (200, 201))   # 200: same wearable, alert already open
        return response.json()["id"]

    def step(self, client, incident_id, action, **data):
        with self.captureOnCommitCallbacks(execute=True):
            response = client.post(f"/api/incidents/{incident_id}/{action}/", data, format="json")
        self.assertEqual(response.status_code, 200, response.content)

    def received(self, post):
        """{browser name: decrypted message} for every push sent so far."""
        by_endpoint = {browser.endpoint: (name, browser) for name, browser in self.browsers.items()}
        out = {}
        for call in post.call_args_list:
            name, browser = by_endpoint[call.args[0]]
            out[name] = browser.decrypt(call.kwargs["data"])
        return out

    def ok(self):
        return mock.Mock(status_code=201, text="")

    def test_sos_reaches_the_safety_office_and_the_student(self):
        with mock.patch("pywebpush.requests.post", return_value=self.ok()) as post:
            incident_id = self.sos()
        got = self.received(post)
        self.assertEqual(set(got), {"safety", "student"})
        self.assertEqual(got["safety"]["title"], "E-LIGTAS: Level 1 Medical SOS")
        self.assertIn("New Level 1 SOS alert.", got["safety"]["body"])
        self.assertEqual(got["safety"]["url"], "verification.html")
        self.assertEqual(got["safety"]["tag"], f"incident-{incident_id}")
        self.assertEqual(got["student"]["url"], "student-dashboard.html")

    def test_message_is_signed_by_the_server_key_and_urgent(self):
        with mock.patch("pywebpush.requests.post", return_value=self.ok()) as post:
            self.sos()
        headers = post.call_args_list[0].kwargs["headers"]
        self.assertEqual(headers["Urgency"], "high")
        self.assertEqual(headers["ttl"], str(push.TTL_SECONDS))
        self.assertEqual(headers["content-encoding"], "aes128gcm")

        # Authorization: vapid t=<JWT>, k=<server public key>
        scheme, _, rest = headers["Authorization"].partition(" ")
        fields = dict(part.strip().split("=", 1) for part in rest.split(","))
        self.assertEqual(scheme, "vapid")
        self.assertEqual(fields["k"], push.public_key())
        head, claims, signature = fields["t"].split(".")
        claims = json.loads(unb64(claims))
        self.assertEqual(claims["aud"], "https://fcm.googleapis.com")
        self.assertEqual(claims["sub"], "https://campus-eligtas-web.onrender.com")
        server_key = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), unb64(fields["k"]))
        raw = unb64(signature)
        der = encode_dss_signature(int.from_bytes(raw[:32], "big"), int.from_bytes(raw[32:], "big"))
        server_key.verify(der, f"{head}.{fields['t'].split('.')[1]}".encode(), ec.ECDSA(hashes.SHA256()))

    def test_escalation_reaches_drrm_and_dispatch_reaches_the_responder(self):
        with mock.patch("pywebpush.requests.post", return_value=self.ok()):
            incident_id = self.sos(level=2)
            self.step(self.safety_api, incident_id, "confirm")
        with mock.patch("pywebpush.requests.post", return_value=self.ok()) as post:
            self.step(self.safety_api, incident_id, "escalate")
        self.assertIn("drrm", self.received(post))
        self.assertNotIn("responder", self.received(post))

        with mock.patch("pywebpush.requests.post", return_value=self.ok()):
            self.step(self.drrm_api, incident_id, "drrm-confirm")
        with mock.patch("pywebpush.requests.post", return_value=self.ok()) as post:
            self.step(self.safety_api, incident_id, "dispatch",
                      assigned_to=self.responder.id, response_unit="Gate 1 team")
        got = self.received(post)
        self.assertIn("responder", got)
        self.assertEqual(got["responder"]["url"], "responder-dashboard.html")
        self.assertNotIn("drrm", got)

    def test_a_browser_that_unsubscribed_is_forgotten(self):
        gone = mock.Mock(status_code=410, text="Gone")
        with mock.patch("pywebpush.requests.post", return_value=gone):
            self.sos()
        names = set(PushSubscription.objects.values_list("endpoint", flat=True))
        self.assertNotIn(f"{FCM}/safety", names)
        self.assertNotIn(f"{FCM}/student", names)
        self.assertIn(f"{FCM}/drrm", names)

    def test_other_failures_keep_the_subscription_and_never_break_the_alert(self):
        with mock.patch("pywebpush.requests.post", side_effect=ConnectionError("down")):
            self.sos()
        with mock.patch("pywebpush.requests.post", return_value=mock.Mock(status_code=500, text="oops")):
            self.sos()
        self.assertEqual(PushSubscription.objects.count(), 4)

    def test_switched_off_notifications_send_no_push(self):
        settings_row = SystemSetting.objects.first() or SystemSetting.objects.create()
        settings_row.enable_notifications = False
        settings_row.save()
        with mock.patch("pywebpush.requests.post", return_value=self.ok()) as post:
            self.sos()
        post.assert_not_called()

    def test_inactive_accounts_get_nothing(self):
        self.safety.is_active = False
        self.safety.save()
        with mock.patch("pywebpush.requests.post", return_value=self.ok()) as post:
            self.sos()
        self.assertNotIn("safety", self.received(post))

