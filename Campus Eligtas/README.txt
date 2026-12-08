CAMPUS E-LIGTAS ROLE DASHBOARDS

Included:
- university-dashboard.html
- drrm-dashboard.html
- safety-dashboard.html
- responder-dashboard.html
- student-dashboard.html
- js/role-dashboard.js
- css/role-dashboard.css

INSTALL:
1. Copy the five HTML files into your frontend root folder.
2. Copy js/role-dashboard.js into your existing js folder.
3. Copy css/role-dashboard.css into your existing css folder.
4. Keep your existing css/style.css and assets/logo.png.
5. Server addresses and map keys live in js/config.js. Pages opened from
   localhost/127.0.0.1 use the local Django server (http://127.0.0.1:8000);
   anywhere else uses https://campus-eligtas-api.onrender.com.
   Every page must load js/config.js before its other scripts.
6. Ensure login stores:
   localStorage.setItem("accessToken", data.access);
   localStorage.setItem("refreshToken", data.refresh);
   localStorage.setItem("userRole", data.user.role);

IMPORTANT:
- These pages expect /api/buildings/, /api/nodes/, and /api/incidents/.
- API responses may be a JSON array or a DRF paginated object with a results array.
- The frontend only displays actual API records. Empty API responses are shown as empty.
- The map uses OpenStreetMap tiles with Leaflet, not Google Maps.
- The initial map center is an approximate USTP CDO campus area. Real building and node
  markers use the latitude/longitude fields returned by Django.
- This is frontend navigation, not security. Enforce role permissions in Django REST Framework.
- Student-specific reports and responder GPS tracking are not implemented because the
  current model/API described in the project does not yet provide ownership/assignment
  or responder location endpoints.
- Do not expose Django SECRET_KEY or other server secrets in frontend files.

CAMPUS MAP (js/map.js)
- Every dashboard uses the shared map in js/map.js (EligtasMap). Load
  leaflet.js, js/config.js and js/map.js before js/role-dashboard.js.
- 2D map (default): Leaflet with CARTO tiles, falling back to Esri imagery,
  then OpenStreetMap. No key needed.
- 3D map: MapLibre GL with free MapTiler vector tiles. Put a free MapTiler
  key in js/config.js (MAPTILER_KEY) to enable the "3D" button. Restrict the
  key to your site's address in the MapTiler dashboard. Without a key, or if
  the 3D map fails to load, the 2D map is used.
- The map is locked to the USTP CDO campus (bounds and minimum zoom 17).
  "Recenter" brings the campus back into view. "Layers" turns layers on/off.

CAMPUS DATA FILES (data/)
- data/campus_buildings.geojson: building outlines and names. The web map
  draws it, and the Django backend uses the SAME file to find which building
  an SOS came from (point in polygon, with 15 m allowance for GPS error).
  After changing it, run:  python manage.py sync_buildings
  Each feature has properties: id, building_id (parts of one building share
  it), name, code (official building number), levels, kind.
- data/campus_safety.geojson: exits (Point, kind "exit"), assembly points
  (Point, kind "assembly_point") and evacuation areas (Polygon, kind
  "evacuation_area"). Exits are building entrances from OpenStreetMap.
  Assembly points and evacuation areas are EMPTY: the Safety Office must add
  the official ones. Do not guess them.
- Outlines and entrances are (c) OpenStreetMap contributors, ODbL 1.0.
  Keep the attribution when sharing or changing these files. Several
  buildings have no name or code yet; check them against the campus map.
