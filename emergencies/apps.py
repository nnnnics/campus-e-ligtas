from django.apps import AppConfig


class EmergenciesConfig(AppConfig):
    name = 'emergencies'

    def ready(self):
        # Registers the signals that keep device_presence in step with the database
        from . import device_presence  # noqa: F401
