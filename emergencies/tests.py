import math
from io import StringIO

from asgiref.sync import async_to_sync
from channels.layers import get_channel_layer
from django.core.management import call_command
from django.test import TestCase
from rest_framework.test import APIClient

from . import geo
from .campus_buildings import find_building, sync_all
from .models import Building, Incident, Node

OFF_CAMPUS = (8.4900, 124.6650)


def building_feature(name):
    """(feature_id, props, rings) of the first outline with this name."""
    for shape in geo.building_shapes():
        if shape[1].get("name") == name:
            return shape
    raise AssertionError(f"{name} is not in the campus buildings file")


def point_inside(rings):
    """A point that is inside the outline (lat, lng), rounded like the ESP32 sends."""
    lat, lng = geo.centroid(rings)
    assert geo.point_in_polygon(lng, lat, rings), "centroid is outside this outline"
    return round(lat, 6), round(lng, 6)


def point_just_outside(rings, meters=5):
    """A point a few meters outside the outline and inside no other building."""
    c_lat, c_lng = geo.centroid(rings)
    m_lat = geo.METERS_PER_DEGREE_LAT
    m_lng = m_lat * math.cos(math.radians(c_lat))

    for v_lng, v_lat in rings[0][:-1]:
        dx, dy = (v_lng - c_lng) * m_lng, (v_lat - c_lat) * m_lat
        length = math.hypot(dx, dy)
        lng = v_lng + dx / length * meters / m_lng
        lat = v_lat + dy / length * meters / m_lat
        inside_any = any(
            geo.point_in_polygon(lng, lat, other) for _, _, other in geo.building_shapes()
        )
        own = geo.distance_to_outline_m(lng, lat, rings[0])
        nearer_other = any(
            other is not rings and geo.distance_to_outline_m(lng, lat, other[0]) < own
            for _, _, other in geo.building_shapes()
        )
        if not inside_any and not nearer_other:
            return lat, lng
    raise AssertionError("no corner with free space outside it")


class BuildingOutlineMatchTests(TestCase):
    def test_outlines_file_is_loaded(self):
        self.assertGreater(len(geo.building_shapes()), 40)

    def test_point_inside_outline_names_that_building(self):
        _, _, rings = building_feature("Information and Communications Technology Building")
        building = find_building(*point_inside(rings))

        self.assertIsNotNone(building)
        self.assertEqual(building.name, "Information and Communications Technology Building")
        self.assertEqual(building.code, "9")
        self.assertTrue(building.map_id.startswith("osm-way-"))

    def test_same_building_is_reused_not_duplicated(self):
        _, _, rings = building_feature("Administration Building")
        first = find_building(*point_inside(rings))
        second = find_building(*point_inside(rings))

        self.assertEqual(first.pk, second.pk)
        self.assertEqual(Building.objects.filter(name="Administration Building").count(), 1)

    def test_gps_error_near_wall_still_matches(self):
        _, _, rings = building_feature("Administration Building")
        building = find_building(*point_just_outside(rings, meters=5))

        self.assertIsNotNone(building)
        self.assertEqual(building.name, "Administration Building")

    def test_point_off_campus_matches_no_building(self):
        self.assertIsNone(find_building(*OFF_CAMPUS))

    def test_missing_coordinates(self):
        self.assertIsNone(find_building(None, None))

    def test_building_parts_map_to_one_row(self):
        parts = [
            shape for shape in geo.building_shapes()
            if shape[1].get("name") == "Civil Technology Building"
        ]
        self.assertEqual(len(parts), 2)

        rows = {find_building(*point_inside(rings)).pk for _, _, rings in parts}
        self.assertEqual(len(rows), 1)


class SyncBuildingsTests(TestCase):
    def test_sync_creates_then_updates(self):
        created, updated = sync_all()
        self.assertGreater(created, 40)
        self.assertEqual(updated, 0)

        created_again, updated_again = sync_all()
        self.assertEqual(created_again, 0)
        self.assertEqual(updated_again, created)

    def test_sync_links_building_added_by_hand(self):
        manual = Building.objects.create(
            name="Cafeteria", code="20", latitude=8.48, longitude=124.65
        )
        sync_all()
        manual.refresh_from_db()

        self.assertTrue(manual.map_id.startswith("osm-way-"))
        self.assertEqual(Building.objects.filter(name="Cafeteria").count(), 1)

    def test_management_command(self):
        call_command("sync_buildings", stdout=StringIO())
        self.assertTrue(Building.objects.exclude(map_id="").exists())


class DeviceApiTests(TestCase):
    """The ESP32 contract must not change: same request, same response."""

    def setUp(self):
        self.client = APIClient()
        self.node = Node.objects.create(node_id="ELN-001")
        _, _, rings = building_feature("Science Complex")
        self.lat, self.lng = point_inside(rings)

    def alert(self, **extra):
        data = {
            "node_id": "ELN-001",
            "device_key": self.node.device_key,
            "trigger_type": "Medical",
            "level": 1,
            "latitude": self.lat,
            "longitude": self.lng,
        }
        data.update(extra)
        return self.client.post("/api/device/alert/", data, format="json")

    def test_alert_response_and_building(self):
        response = self.alert()

        self.assertEqual(response.status_code, 201)
        self.assertEqual(set(response.json()), {"id", "status"})
        incident = Incident.objects.get(pk=response.json()["id"])
        self.assertEqual(incident.building.name, "Science Complex")

    def test_alert_outside_buildings(self):
        response = self.alert(latitude=OFF_CAMPUS[0], longitude=OFF_CAMPUS[1])

        self.assertEqual(response.status_code, 201)
        self.assertIsNone(Incident.objects.get(pk=response.json()["id"]).building)

    def test_status_idle_response_unchanged(self):
        response = self.client.post(
            "/api/device/status/",
            {"node_id": "ELN-001", "device_key": self.node.device_key},
            format="json",
        )
        self.assertEqual(response.json(), {"status": "idle"})

    def test_moving_device_with_open_alert_updates_live_maps(self):
        incident_id = self.alert().json()["id"]

        layer = get_channel_layer()
        channel = async_to_sync(layer.new_channel)()
        async_to_sync(layer.group_add)("emergency_notifications_safety_admin", channel)

        moved_lat, moved_lng = round(self.lat + 0.0001, 6), round(self.lng + 0.0001, 6)
        response = self.client.post(
            "/api/device/status/",
            {
                "node_id": "ELN-001",
                "device_key": self.node.device_key,
                "latitude": moved_lat,
                "longitude": moved_lng,
            },
            format="json",
        )

        self.assertEqual(
            response.json(), {"incident_id": incident_id, "status": "pending", "level": 1}
        )

        # The dashboards also hear "node_seen" (the device is online); skip it
        message = async_to_sync(layer.receive)(channel)
        while message["type"] == "node_seen":
            message = async_to_sync(layer.receive)(channel)
        self.assertEqual(message["type"], "device_location")
        self.assertEqual(message["location"]["node_id"], "ELN-001")
        self.assertEqual(message["location"]["incident_id"], incident_id)
        self.assertAlmostEqual(message["location"]["latitude"], moved_lat)
        self.assertAlmostEqual(message["location"]["longitude"], moved_lng)
