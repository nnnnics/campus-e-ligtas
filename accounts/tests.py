import os
from io import StringIO
from unittest import mock

from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.test import TestCase

PASSWORDS = {
    "SAFETY_ADMIN_PASSWORD": "safety-pass-123",
    "DRRM_ADMIN_PASSWORD": "drrm-pass-1234",
    "USTP_ADMIN_PASSWORD": "ustp-pass-1234",
}


class SeedAccountsTests(TestCase):
    def setUp(self):
        User = get_user_model()
        self.main_admin = User.objects.create_user("mainadmin", password="main-pass-123", role="main_admin")

    def seed(self, *args):
        with mock.patch.dict(os.environ, PASSWORDS):
            call_command("seed_accounts", *args, stdout=StringIO(), stderr=StringIO())

    def test_creates_the_three_default_accounts_with_their_passwords(self):
        self.seed("--keep-others")
        User = get_user_model()
        for username, password in (("Safetyofficeadmin", "safety-pass-123"),
                                   ("DRRMadmin", "drrm-pass-1234"),
                                   ("ustpadmin", "ustp-pass-1234")):
            user = User.objects.get(username=username)
            self.assertTrue(user.is_active)
            self.assertTrue(user.check_password(password))

    def test_keep_others_leaves_other_accounts_active(self):
        self.seed("--keep-others")
        self.main_admin.refresh_from_db()
        self.assertTrue(self.main_admin.is_active)

    def test_without_keep_others_other_admins_are_deactivated(self):
        self.seed()
        self.main_admin.refresh_from_db()
        self.assertFalse(self.main_admin.is_active)
