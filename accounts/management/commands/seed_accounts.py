import os

from django.contrib.auth import get_user_model
from django.core.management.base import BaseCommand

# username, role, environment variable holding the password, first name, last name
# If your usernames are different, change them here.
DEFAULT_ACCOUNTS = [
    ("Safetyofficeadmin", "safety_admin", "SAFETY_ADMIN_PASSWORD", "Safety Office", "Admin"),
    ("DRRMadmin", "drrm_admin", "DRRM_ADMIN_PASSWORD", "DRRM", "Team"),
    ("ustpadmin", "university_admin", "USTP_ADMIN_PASSWORD", "USTP", "Admin"),
]


class Command(BaseCommand):
    help = (
        "Creates or updates the 3 default accounts and deactivates every other "
        "admin account. Superusers, responders and students are kept. "
        "With --keep-others (used on every Render deploy) no account is deactivated."
    )

    def add_arguments(self, parser):
        parser.add_argument(
            "--keep-others",
            action="store_true",
            help="Only create or update the 3 default accounts; leave every other account as it is.",
        )

    def handle(self, *args, **options):
        User = get_user_model()
        usernames = []

        for username, role, env_name, first, last in DEFAULT_ACCOUNTS:
            usernames.append(username)
            password = os.environ.get(env_name, "")

            if password and len(password) < 10:
                self.stderr.write(
                    f"{username}: {env_name} must be at least 10 characters. Skipped."
                )
                continue

            user = User.objects.filter(username=username).first()

            if user is None:
                if not password:
                    self.stdout.write(
                        f"{username}: not created. Set {env_name} on Render first."
                    )
                    continue
                user = User(username=username)

            # Setting the variable again changes the password on the next deploy
            if password:
                user.set_password(password)

            user.role = role
            user.status = "active"
            user.is_active = True
            user.first_name = first
            user.last_name = last
            user.save()

            self.stdout.write(f"{username}: ready ({role})")

        if options["keep_others"]:
            self.stdout.write("Other accounts left as they are.")
            return

        deactivated = (
            User.objects
            .exclude(username__in=usernames)
            .exclude(is_superuser=True)
            .exclude(role__in=("responder", "student"))
            .filter(is_active=True)
            .update(is_active=False, status="inactive")
        )

        self.stdout.write(f"Deactivated {deactivated} other account(s).")