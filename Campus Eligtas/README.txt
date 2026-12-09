CAMPUS E-LIGTAS ROLE DASHBOARDS

Included:
- admin-dashboard.html, university-dashboard.html, drrm-dashboard.html,
  safety-dashboard.html, responder-dashboard.html, student-dashboard.html
- js/role-dashboard.js (Safety, DRRM, USTP dashboards), js/admin-dashboard.js,
  js/responder-dashboard.js, js/student-dashboard.js
- js/common.js (shared helpers), js/live.js (live updates with reconnect),
  js/map.js (campus map)
- css/role-dashboard.css

INSTALL:
1. Copy the five HTML files into your frontend root folder.
2. Copy js/role-dashboard.js into your existing js folder.
3. Copy css/role-dashboard.css into your existing css folder.
4. Keep your existing css/style.css and assets/logo.png.
5. Server addresses and map keys live in js/config.js. Pages opened from
   localhost/127.0.0.1 use the local Django server (http://127.0.0.1:8000);
   anywhere else uses https://campus-eligtas-api-ex5j.onrender.com.
   Every page must load js/config.js before its other scripts.
6. Ensure login stores:
   localStorage.setItem("accessToken", data.access);
   localStorage.setItem("refreshToken", data.refresh);
   localStorage.setItem("userRole", data.user.role);

IMPORTANT:
- These pages expect /api/buildings/, /api/nodes/, and /api/incidents/.
- API responses may be a JSON array or a DRF paginated object with a results array.
- In live mode, the frontend displays API records; empty API responses stay empty.
- The dashboard "Start demo" control switches to clearly labeled, synthetic sample values that update every few seconds. The Safety verification queue and Buildings & Nodes page use the same demo toggle; verification actions update only local demo state. Demo data stays in the browser and is never sent to the API; live GPS sharing and node editing are disabled in demo mode.
- To disable the demo site-wide, set DEMO_MODE_ENABLED to false in js/config.js; the toggle and demo values will disappear.
- The map uses OpenStreetMap tiles with Leaflet, not Google Maps.
- The initial map center is an approximate USTP CDO campus area. Real building and node
  markers use the latitude/longitude fields returned by Django.
- This is frontend navigation, not security. Enforce role permissions in Django REST Framework.
- Pages per role (js/auth.js sends each role to its own home page):
    main_admin        admin-dashboard.html      accounts, devices, audit log
    safety_admin      safety-dashboard.html     (+ verification.html to verify/dispatch)
    drrm_admin        drrm-dashboard.html
    university_admin  university-dashboard.html
    responder         responder-dashboard.html  assigned incidents, GPS, directions
    student           student-dashboard.html    own alerts, safety information
- Accounts are created in the Django admin (/admin/ on the API server).
  Responders: role "Security Team". Students: role "Student" plus their
  student number, which must match the student number on their wearable.
- Dispatching requires choosing a responder. A responder sees only the
  incidents assigned to them; a student only alerts from their own wearable.
- Campus emergency numbers for the student page go in js/config.js
  (EMERGENCY_CONTACTS). Add only numbers confirmed by the Safety Office.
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
