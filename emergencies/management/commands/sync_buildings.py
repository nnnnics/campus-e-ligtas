from django.core.management.base import BaseCommand, CommandError

from emergencies import geo
from emergencies.campus_buildings import sync_all


class Command(BaseCommand):
    help = (
        "Create or update a Building row for every outline in "
        "Campus Eligtas/data/campus_buildings.geojson. Safe to run again."
    )

    def handle(self, *args, **options):
        if not geo.building_shapes():
            raise CommandError(f"No building outlines found in {geo.geojson_path()}")

        created, updated = sync_all()
        self.stdout.write(self.style.SUCCESS(
            f"Buildings synced: {created} created, {updated} updated."
        ))
