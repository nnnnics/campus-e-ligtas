"""Which campus building contains a GPS point?

The building outlines come from the same GeoJSON file the web map draws
("Campus Eligtas/data/campus_buildings.geojson"), so the map and the
backend always agree on where each building is.
"""

import json
import logging
import math
from functools import lru_cache
from pathlib import Path

from django.conf import settings

logger = logging.getLogger(__name__)

# Phone and ESP32 GPS is often off by several meters near walls and indoors.
# A point this close to a building's outline still counts as that building.
EDGE_TOLERANCE_M = 15

METERS_PER_DEGREE_LAT = 111_320


def distance_m(lat1, lon1, lat2, lon2):
    """Distance in meters between two GPS points."""
    radius = 6371000
    p1, p2 = math.radians(lat1), math.radians(lat2)
    d_phi = p2 - p1
    d_lambda = math.radians(lon2 - lon1)

    a = (
        math.sin(d_phi / 2) ** 2
        + math.cos(p1) * math.cos(p2) * math.sin(d_lambda / 2) ** 2
    )
    return 2 * radius * math.asin(math.sqrt(a))


def geojson_path():
    return Path(settings.CAMPUS_BUILDINGS_GEOJSON)


@lru_cache(maxsize=4)
def _load(path_text, modified):
    """Read and prepare the outlines. Cached until the file changes."""
    with open(path_text, encoding="utf-8") as handle:
        data = json.load(handle)

    shapes = []
    for feature in data.get("features", []):
        geometry = feature.get("geometry") or {}
        props = feature.get("properties") or {}

        if geometry.get("type") == "Polygon":
            polygons = [geometry["coordinates"]]
        elif geometry.get("type") == "MultiPolygon":
            polygons = geometry["coordinates"]
        else:
            continue

        feature_id = props.get("id") or feature.get("id")
        if not feature_id:
            continue

        for rings in polygons:
            if rings and len(rings[0]) >= 4:
                shapes.append((feature_id, props, rings))

    return shapes


def building_shapes():
    """[(feature_id, properties, rings)], or [] if the file is missing."""
    path = geojson_path()
    try:
        modified = path.stat().st_mtime
    except OSError:
        return []

    try:
        return _load(str(path), modified)
    except (OSError, ValueError, KeyError, TypeError):
        logger.exception("Could not read campus building outlines from %s", path)
        return []


def _in_ring(lng, lat, ring):
    """Ray casting. ring is a list of [lng, lat]."""
    inside = False
    j = len(ring) - 1
    for i in range(len(ring)):
        xi, yi = ring[i][0], ring[i][1]
        xj, yj = ring[j][0], ring[j][1]
        if (yi > lat) != (yj > lat):
            if lng < (xj - xi) * (lat - yi) / (yj - yi) + xi:
                inside = not inside
        j = i
    return inside


def point_in_polygon(lng, lat, rings):
    """Inside the outer ring and not inside any hole."""
    if not _in_ring(lng, lat, rings[0]):
        return False
    return not any(_in_ring(lng, lat, hole) for hole in rings[1:])


def distance_to_outline_m(lng, lat, ring):
    """Shortest distance in meters from the point to the ring's edges."""
    # A campus is small, so a flat local projection is accurate enough.
    mx = METERS_PER_DEGREE_LAT * math.cos(math.radians(lat))
    my = METERS_PER_DEGREE_LAT
    best = math.inf

    for (x1, y1), (x2, y2) in zip(ring, ring[1:]):
        ax, ay = (x1 - lng) * mx, (y1 - lat) * my
        bx, by = (x2 - lng) * mx, (y2 - lat) * my
        dx, dy = bx - ax, by - ay
        length2 = dx * dx + dy * dy
        t = 0.0 if length2 == 0 else max(0.0, min(1.0, -(ax * dx + ay * dy) / length2))
        px, py = ax + t * dx, ay + t * dy
        best = min(best, math.hypot(px, py))

    return best


def find_feature(latitude, longitude, tolerance_m=EDGE_TOLERANCE_M):
    """The building feature that contains the point.

    If no outline contains it, the nearest outline within tolerance_m is used,
    so a small GPS error near a wall still names the right building.
    Returns (feature_id, properties) or None.
    """
    if latitude is None or longitude is None:
        return None

    lat, lng = float(latitude), float(longitude)
    shapes = building_shapes()

    for feature_id, props, rings in shapes:
        if point_in_polygon(lng, lat, rings):
            return feature_id, props

    nearest, nearest_distance = None, tolerance_m
    for feature_id, props, rings in shapes:
        distance = distance_to_outline_m(lng, lat, rings[0])
        if distance <= nearest_distance:
            nearest, nearest_distance = (feature_id, props), distance

    return nearest


def centroid(rings):
    """Average of the outer ring's corners: good enough for a label point."""
    ring = rings[0][:-1] if rings[0][0] == rings[0][-1] else rings[0]
    lng = sum(p[0] for p in ring) / len(ring)
    lat = sum(p[1] for p in ring) / len(ring)
    return round(lat, 6), round(lng, 6)
