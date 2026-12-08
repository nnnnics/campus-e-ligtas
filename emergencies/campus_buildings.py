"""Keep Building rows in step with the campus building outlines file."""

from . import geo
from .models import Building

UNNAMED = "Unnamed campus building"


def _parts_by_building():
    """{building_id: {"props": first part's properties, "rings": [outer rings]}}"""
    buildings = {}
    for feature_id, props, rings in geo.building_shapes():
        building_id = props.get("building_id") or feature_id
        entry = buildings.setdefault(building_id, {"props": props, "rings": []})
        entry["rings"].append(rings)
    return buildings


def _row_values(props, parts):
    # Label point: the centroid of the largest part (most corners)
    lat, lng = geo.centroid(max(parts, key=lambda rings: len(rings[0])))
    return {
        "name": (props.get("name") or UNNAMED)[:100],
        "code": (props.get("code") or "")[:20],
        "latitude": lat,
        "longitude": lng,
    }


def ensure_building(building_id):
    """The Building row for one outline, created if it does not exist yet."""
    existing = Building.objects.filter(map_id=building_id).first()
    if existing:
        return existing

    entry = _parts_by_building().get(building_id)
    if entry is None:
        return None

    values = _row_values(entry["props"], entry["rings"])
    return Building.objects.create(map_id=building_id, **values)


def sync_all():
    """Create or update a Building row for every outline in the file.

    A building added by hand (no map_id) with the same name is linked to its
    outline instead of being duplicated. Returns (created, updated).
    """
    buildings = _parts_by_building()
    names = [entry["props"].get("name") for entry in buildings.values()]
    created = updated = 0

    for building_id, entry in buildings.items():
        values = _row_values(entry["props"], entry["rings"])
        row = Building.objects.filter(map_id=building_id).first()

        name = entry["props"].get("name")
        if row is None and name and names.count(name) == 1:
            row = Building.objects.filter(map_id="", name__iexact=name).first()

        if row is None:
            Building.objects.create(map_id=building_id, **values)
            created += 1
            continue

        row.map_id = building_id
        row.name = values["name"]
        row.latitude = values["latitude"]
        row.longitude = values["longitude"]
        if values["code"] and not row.code:
            row.code = values["code"]
        row.save()
        updated += 1

    return created, updated


def find_building(latitude, longitude):
    """The Building an SOS at this point is in, or None if it is outside them all.

    Uses the building outlines (point in polygon). Only if the outlines file is
    missing does it fall back to the old "nearest point within radius_m" rule.
    """
    if latitude is None or longitude is None:
        return None

    if geo.building_shapes():
        hit = geo.find_feature(latitude, longitude)
        if hit is None:
            return None
        feature_id, props = hit
        return ensure_building(props.get("building_id") or feature_id)

    return _nearest_by_radius(float(latitude), float(longitude))


def _nearest_by_radius(lat, lng):
    best, best_distance = None, None
    for building in Building.objects.all():
        distance = geo.distance_m(lat, lng, float(building.latitude), float(building.longitude))
        if distance <= building.radius_m and (best is None or distance < best_distance):
            best, best_distance = building, distance
    return best
