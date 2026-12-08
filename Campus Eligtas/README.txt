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
