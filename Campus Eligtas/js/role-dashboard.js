// js/role-dashboard.js  (version 11)
// Used by safety-dashboard.html, drrm-dashboard.html and university-dashboard.html.
// All three dashboards build the SAME map from this one file.
// Map: wide frame on the USTP campus. The base map has NO text (when CARTO_KEY is
// set or the Esri image loads), so buildings outside the campus are visible but
// unlabeled. Buildings inside the campus outline show their NAME on the map.
// If a base map cannot load, the next one is tried, so the map is never blank.
// Active nodes are green dots. An SOS is a pulsing marker.
(() => {
  "use strict";

  const API_BASE = "https://campus-eligtas-api.onrender.com";

  const API = {
    buildings: API_BASE + "/api/buildings/",
    nodes: API_BASE + "/api/nodes/",
    incidents: API_BASE + "/api/incidents/"
  };

  const WS_URL = "wss://campus-eligtas-api.onrender.com/ws/emergency/";

  const REFRESH_MS = 15000;      // dashboard refresh
  const FINAL_STATUSES = ["resolved", "false_alarm"];

  // ---- Base map ----
  // Free CARTO key: gives the plain street map WITHOUT text.
  // Left empty, the page tries a satellite image first, then OpenStreetMap.
  const CARTO_KEY = "cb1_5lsg_1_e208060dad60d51333df2e9b";

  // ---- USTP Cagayan de Oro campus outline [latitude, longitude] ----
  // Only buildings inside this outline get a name label.
  // These corners are estimates. To set the real ones:
  //   1. Add ?pick=1 to the page address.
  //   2. Right-click each corner of the campus, in order, along the boundary.
  //   3. Copy the text from the box on the map and paste it between [ and ].
  const CAMPUS_POLYGON = [
    [8.4880, 124.6548],
    [8.4880, 124.6590],
    [8.4844, 124.6590],
    [8.4852, 124.6548]
  ];

  // Optional: the part of the map that is shown, as [[south, west], [north, east]].
  // Leave as null to show the area around the campus outline.
  const VIEW_BOUNDS = null;

  const MAP_HEIGHT = 640;        // map frame height in pixels

  // Building names are hidden while the map is zoomed out below this level.
  // 0 = names are always shown. Try 18 to show names only after zooming in.
  const LABELS_FROM_ZOOM = 0;

  // ---- Campus buildings (from the USTP CDO campus map) ----
  // Used ONLY when the database has no buildings with coordinates yet.
  // [id, name, x, y]  where x,y is the spot on the campus map picture (1024 px wide).
  // The picture is converted to GPS using CAMPUS_POLYGON, so these positions are
  // ROUGH. To fix them exactly, open the page with ?pick=buildings.
  // (The id is only used to save exact positions. It is never shown on the map.)
  const CAMPUS_BUILDINGS = [
    ["1",  "Arts and Culture Building", 866, 380],
    ["3",  "Integrated Technology Building", 815, 420],
    ["4",  "ROTC Building", 787, 466],
    ["5",  "Old Engineering Building", 703, 478],
    ["9",  "ICT Building", 665, 375],
    ["10", "Administration Building", 493, 405],
    ["14", "Finance and Accounting Building", 550, 370],
    ["15", "HRM Building", 634, 424],
    ["16", "RER Memorial Hall", 518, 465],
    ["18", "Culinary Building", 352, 448],
    ["19", "Science Centrum Building", 617, 612],
    ["20", "Cafeteria", 535, 595],
    ["21", "Guard House", 465, 632],
    ["23", "Learning Resource Center", 330, 297],
    ["24", "Foods Trade Building", 258, 365],
    ["25", "Food Innovation Center 1", 350, 378],
    ["26", "Food Innovation Center 2", 395, 347],
    ["27", "Old Medical Building", 305, 430],
    ["28", "Old Science Building", 205, 395],
    ["35", "Old Education Building", 230, 458],
    ["36", "Old Student Center", 176, 322],
    ["41", "Science Complex", 598, 640],
    ["42", "Engineering Complex Right Wing", 565, 650],
    ["43", "Engineering Complex Left Wing", 533, 657],
    ["44", "Student Center & Education Complex", 349, 605],
    ["45", "Supply Office", 890, 445],
    ["47", "Technology Building", 247, 262],
    ["48", "Fabrication Laboratory", 760, 400],
    ["49", "Sports Complex", 497, 315],
    ["50", "Faculty Learning Resource Center", 768, 424],
    ["51", "Dormitory", 403, 165],
    ["52", "Sump Pit", 163, 262],
    ["53", "Residences", 640, 512],
    ["54", "FIC Extension", 722, 508],
    ["F",  "Toilet", 330, 618],
    ["G",  "SPED Building", 610, 678]
  ];

  // Exact positions made with ?pick=buildings. They replace the rough ones above.
  // Format:  "16": [8.485123, 124.656456],
  const BUILDING_POSITIONS = {
  };

  // Part of the campus map picture that the buildings above are placed on
  const PICTURE = { left: 130, right: 915, top: 25, bottom: 770 };

  // Normal OpenStreetMap (with names)
  const TILES_NAMES = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
  const OSM_ATTRIBUTION =
    '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';

  const dashboard = document.body.dataset.dashboard; // safety | drrm | university
  const pickMode = /[?&]pick=1/.test(window.location.search);
  const pickBuildings = /[?&]pick=buildings/.test(window.location.search);
  const picking = pickMode || pickBuildings;

  // ------------------------------------------------------------
  // Make sure js/auth.js (login check, role lock, token renewal) is loaded
  // ------------------------------------------------------------
  function whenAuthReady(callback) {
    if (window.Eligtas) {
      callback();
      return;
    }

    const script = document.createElement("script");
    script.src = "js/auth.js";
    script.onload = () => {
      // If auth.js redirected the user away, Eligtas is not defined and we stop here
      if (window.Eligtas) callback();
    };
    script.onerror = () => window.location.replace("index.html");
    document.head.appendChild(script);
  }

  // ------------------------------------------------------------
  // Small helpers
  // ------------------------------------------------------------
  function setText(id, value) {
    const element = document.getElementById(id);
    if (element) element.textContent = value;
  }

  function showMessage(message) {
    setText("page-message", message);
  }

  function asArray(data) {
    if (Array.isArray(data)) return data;
    if (data && Array.isArray(data.results)) return data.results;
    return [];
  }

  function formatDate(value) {
    if (!value) return "-";

    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "-";

    return new Intl.DateTimeFormat("en-PH", {
      timeZone: "Asia/Manila",
      dateStyle: "medium",
      timeStyle: "short"
    }).format(date);
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, character => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;"
    })[character]);
  }

  function validCoordinate(latitude, longitude) {
    if (
      latitude === null || longitude === null ||
      latitude === undefined || longitude === undefined ||
      latitude === "" || longitude === ""
    ) {
      return false;
    }

    const lat = Number(latitude);
    const lng = Number(longitude);

    return (
      Number.isFinite(lat) && Number.isFinite(lng) &&
      lat >= -90 && lat <= 90 &&
      lng >= -180 && lng <= 180
    );
  }

  // Is a point inside the campus outline?
  function insideCampus(lat, lng) {
    let inside = false;
    const n = CAMPUS_POLYGON.length;

    for (let i = 0, j = n - 1; i < n; j = i++) {
      const yi = CAMPUS_POLYGON[i][0];
      const xi = CAMPUS_POLYGON[i][1];
      const yj = CAMPUS_POLYGON[j][0];
      const xj = CAMPUS_POLYGON[j][1];

      const crosses =
        (yi > lat) !== (yj > lat) &&
        lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi;

      if (crosses) inside = !inside;
    }

    return inside;
  }

  // "Engineering Building (8.48571, 124.65652)"
  function describeLocation(place, latitude, longitude) {
    const name = place || "Outside registered buildings";

    if (!validCoordinate(latitude, longitude)) return name;

    return name + " (" + Number(latitude).toFixed(5) + ", " +
      Number(longitude).toFixed(5) + ")";
  }

  // Popup for live notifications: what happened, level, node ID and location
  function showAlert(emergency) {
    const box = document.createElement("div");
    box.style.cssText =
      "position:fixed;top:16px;right:16px;z-index:9999;width:340px;cursor:pointer;" +
      "background:#fff;border-left:6px solid #DC2626;border-radius:10px;" +
      "box-shadow:0 8px 24px rgba(0,0,0,.25);padding:14px 16px;" +
      "font:14px Inter,sans-serif;color:#292524";

    const title = document.createElement("div");
    title.style.cssText = "font-weight:700;color:#991B1B;margin-bottom:6px";
    title.textContent = emergency.message || "Emergency update";
    box.appendChild(title);

    const rows = [
      ["Level", emergency.level ? "Level " + emergency.level : "-"],
      ["Node ID", emergency.node_id || "-"],
      [
        "Location",
        describeLocation(emergency.building, emergency.latitude, emergency.longitude)
      ]
    ];

    rows.forEach(([label, value]) => {
      const row = document.createElement("div");
      const strong = document.createElement("strong");
      strong.textContent = label + ": ";
      row.append(strong, document.createTextNode(value));
      box.appendChild(row);
    });

    box.addEventListener("click", () => box.remove());
    document.body.appendChild(box);
    setTimeout(() => box.remove(), 12000);
  }

  // ------------------------------------------------------------
  // Clock (Philippine time)
  // ------------------------------------------------------------
  function updateClock() {
    const now = new Date();

    setText(
      "live-time",
      new Intl.DateTimeFormat("en-PH", {
        timeZone: "Asia/Manila",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: true
      }).format(now)
    );

    setText(
      "live-date",
      new Intl.DateTimeFormat("en-PH", {
        timeZone: "Asia/Manila",
        weekday: "long",
        year: "numeric",
        month: "long",
        day: "numeric"
      }).format(now)
    );
  }

  // ------------------------------------------------------------
  // Map
  // ------------------------------------------------------------
  let map = null;
  let viewBounds = null;
  let usingBuiltInBuildings = false;
  let baseMapNote = "";
  const layers = {};
  const layerPoints = { buildings: [], nodes: [], incidents: [] };

  function injectStyles() {
    const style = document.createElement("style");
    style.textContent =
      // pulsing emergency marker
      ".eligtas-pulse{display:block;width:18px;height:18px;border-radius:50%;" +
      "background:#DC2626;border:3px solid #fff;" +
      "box-shadow:0 0 0 0 rgba(220,38,38,.7);animation:eligtasPulse 1.4s infinite}" +
      ".eligtas-pulse.level2{background:#7F1D1D}" +
      "@keyframes eligtasPulse{0%{box-shadow:0 0 0 0 rgba(220,38,38,.7)}" +
      "100%{box-shadow:0 0 0 18px rgba(220,38,38,0)}}" +
      // building dot (red inside the campus, gray outside)
      ".eligtas-bdot{display:block;width:10px;height:10px;border-radius:50%;" +
      "background:#DC2626;border:2px solid #fff;box-shadow:0 0 2px rgba(0,0,0,.5)}" +
      ".eligtas-bdot.outside{background:#94A3B8}" +
      // permanent building name label
      ".eligtas-label{background:#fff;border:1px solid #991B1B;border-radius:4px;" +
      "color:#7F1D1D;font:600 10px Inter,sans-serif;padding:1px 5px;" +
      "box-shadow:none;white-space:nowrap}" +
      ".eligtas-label:before{display:none}" +
      // names hidden while zoomed out (see LABELS_FROM_ZOOM)
      ".eligtas-zoomed-out .eligtas-label{display:none}";
    document.head.appendChild(style);
  }

  function dotIcon(outside) {
    return L.divIcon({
      className: "",
      html: '<span class="eligtas-bdot' + (outside ? " outside" : "") + '"></span>',
      iconSize: [14, 14],
      iconAnchor: [7, 7]
    });
  }

  // Base maps, best first. If one cannot load, the next one is used.
  function baseMapCandidates() {
    const osm = {
      note: "Base map: standard OpenStreetMap (it shows names outside the campus too). " +
        "Add a free CARTO key in role-dashboard.js for a map without text.",
      create: () => L.tileLayer(TILES_NAMES, {
        maxZoom: 19,
        attribution: OSM_ATTRIBUTION
      })
    };

    // Tools for picking positions: normal map with names
    if (picking) {
      osm.note = "";
      return [osm];
    }

    const list = [];

    if (CARTO_KEY) {
      list.push({
        note: "",
        create: () => L.tileLayer(
          "https://basemaps.cartocdn.com/rastertiles/voyager_nolabels/{z}/{x}/{y}{r}.png?key=" +
            encodeURIComponent(CARTO_KEY),
          {
            maxZoom: 19,
            attribution: OSM_ATTRIBUTION +
              ', &copy; <a href="https://carto.com/attributions">CARTO</a>'
          }
        )
      });
    }

    list.push({
      note: "Base map: satellite image (no text).",
      create: () => L.tileLayer(
        "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
        {
          maxZoom: 19,
          maxNativeZoom: 18,
          attribution:
            "Tiles &copy; Esri &mdash; Source: Esri, Maxar, Earthstar Geographics, " +
            "and the GIS User Community"
        }
      )
    });

    list.push(osm);
    return list;
  }

  function addBaseMap() {
    const candidates = baseMapCandidates();

    function use(index) {
      const candidate = candidates[index];
      const layer = candidate.create().addTo(map);
      baseMapNote = candidate.note;

      let loaded = 0;
      let errors = 0;
      let switched = false;

      // No tile arrived: remove this base map and try the next one
      function next() {
        if (switched || loaded > 0 || index + 1 >= candidates.length) return;
        switched = true;
        map.removeLayer(layer);
        use(index + 1);
        updateMapMessage();
      }

      layer.on("tileload", () => { loaded += 1; });
      layer.on("tileerror", () => {
        errors += 1;
        if (errors >= 3) next();
      });

      setTimeout(next, 10000);
    }

    use(0);
  }

  // Hide building names while zoomed out
  function updateLabelVisibility() {
    if (!map) return;

    map.getContainer().classList.toggle(
      "eligtas-zoomed-out",
      map.getZoom() < LABELS_FROM_ZOOM
    );
  }

  // Frame the campus: nothing outside this view can be reached
  function fitCampus() {
    if (!map) return;

    map.setMaxBounds(null);
    map.setMinZoom(0);
    map.invalidateSize();
    map.fitBounds(viewBounds, { animate: false });

    if (!picking) {
      map.setMinZoom(map.getZoom());
      map.setMaxBounds(map.getBounds());
    }

    updateLabelVisibility();
  }

  // Tool for setting the exact campus outline (open the page with ?pick=1)
  function enablePickMode() {
    const picked = [];
    const preview = L.polygon([], {
      color: "#2563EB",
      weight: 2,
      fillOpacity: 0.08,
      interactive: false
    }).addTo(map);

    let textArea = null;

    const box = L.control({ position: "topright" });

    box.onAdd = () => {
      const div = L.DomUtil.create("div");
      div.style.cssText =
        "background:#fff;padding:8px;border-radius:8px;width:250px;" +
        "font:12px Inter,sans-serif;box-shadow:0 2px 8px rgba(0,0,0,.35)";
      div.innerHTML =
        "<strong>Campus corners</strong><br>" +
        "Right-click each corner in order, along the boundary. " +
        "Then copy this text into CAMPUS_POLYGON." +
        '<textarea readonly style="width:100%;height:110px;margin-top:6px;' +
        'font:11px monospace"></textarea>' +
        '<button type="button" style="margin-top:4px;padding:2px 8px;' +
        'border:1px solid #999;border-radius:4px">Clear</button>';

      textArea = div.querySelector("textarea");

      div.querySelector("button").addEventListener("click", () => {
        picked.length = 0;
        textArea.value = "";
        preview.setLatLngs([]);
      });

      L.DomEvent.disableClickPropagation(div);
      return div;
    };

    box.addTo(map);

    map.on("contextmenu", event => {
      const lat = event.latlng.lat.toFixed(6);
      const lng = event.latlng.lng.toFixed(6);

      picked.push("    [" + lat + ", " + lng + "]");
      textArea.value = picked.join(",\n");
      preview.setLatLngs(picked.map(line => {
        const nums = line.match(/-?\d+\.\d+/g);
        return [Number(nums[0]), Number(nums[1])];
      }));
    });
  }

  // Tool for placing every building exactly (open the page with ?pick=buildings)
  function enablePickBuildings() {
    const result = {};
    const placed = {};
    let index = 0;
    let title = null;
    let textArea = null;

    const box = L.control({ position: "topright" });

    box.onAdd = () => {
      const div = L.DomUtil.create("div");
      div.style.cssText =
        "background:#fff;padding:8px;border-radius:8px;width:270px;" +
        "font:12px Inter,sans-serif;box-shadow:0 2px 8px rgba(0,0,0,.35)";
      div.innerHTML =
        "<strong>Place the buildings</strong>" +
        '<div class="pick-title" style="margin:6px 0;color:#991B1B;font-weight:600"></div>' +
        '<button type="button" data-act="back" style="padding:2px 8px;border:1px solid #999;border-radius:4px">Back</button> ' +
        '<button type="button" data-act="skip" style="padding:2px 8px;border:1px solid #999;border-radius:4px">Skip</button>' +
        '<textarea readonly style="width:100%;height:150px;margin-top:6px;' +
        'font:11px monospace"></textarea>' +
        "<div>Copy this text into BUILDING_POSITIONS.</div>";

      title = div.querySelector(".pick-title");
      textArea = div.querySelector("textarea");

      div.querySelector('[data-act="skip"]').addEventListener("click", () => {
        if (index < CAMPUS_BUILDINGS.length) index += 1;
        refresh();
      });

      div.querySelector('[data-act="back"]').addEventListener("click", () => {
        if (index === 0) return;
        index -= 1;
        const id = CAMPUS_BUILDINGS[index][0];
        delete result[id];
        if (placed[id]) {
          placed[id].remove();
          delete placed[id];
        }
        refresh();
      });

      L.DomEvent.disableClickPropagation(div);
      return div;
    };

    box.addTo(map);

    function refresh() {
      const current = CAMPUS_BUILDINGS[index];
      title.textContent = current
        ? "Click: " + current[1]
        : "All done. Copy the text below.";

      textArea.value = Object.entries(result)
        .map(([id, p]) => '    "' + id + '": [' + p[0] + ", " + p[1] + "]")
        .join(",\n");
    }

    map.on("click", event => {
      const current = CAMPUS_BUILDINGS[index];
      if (!current) return;

      const id = current[0];
      result[id] = [event.latlng.lat.toFixed(6), event.latlng.lng.toFixed(6)];
      placed[id] = L.marker(event.latlng, { icon: dotIcon(false) })
        .bindTooltip(escapeHtml(current[1]), {
          permanent: true,
          direction: "right",
          className: "eligtas-label"
        })
        .addTo(map);

      index += 1;
      refresh();
    });

    refresh();
  }

  function initializeMap() {
    const element = document.getElementById("campus-map");

    if (!element || !window.L) {
      showMessage("The map library could not be loaded.");
      return false;
    }

    viewBounds = VIEW_BOUNDS
      ? L.latLngBounds(VIEW_BOUNDS)
      : L.latLngBounds(CAMPUS_POLYGON);

    // A wide frame across the page (same on every dashboard)
    element.style.width = "100%";
    element.style.maxWidth = "none";
    element.style.height = MAP_HEIGHT + "px";
    element.style.aspectRatio = "auto";

    map = L.map(element, {
      maxZoom: 19,
      zoomSnap: 0.25,
      zoomDelta: 0.5
    });

    addBaseMap();

    ["buildings", "nodes", "incidents"].forEach(name => {
      layers[name] = L.layerGroup().addTo(map);
    });

    fitCampus();

    map.on("zoomend", updateLabelVisibility);
    window.addEventListener("resize", fitCampus);

    if (pickMode) enablePickMode();
    if (pickBuildings) enablePickBuildings();

    return true;
  }

  function updateMapMessage() {
    const element = document.getElementById("map-message");
    if (!element) return;

    const buildings = layerPoints.buildings.length;
    const nodes = layerPoints.nodes.length;
    const emergencies = layerPoints.incidents.length;

    let text = buildings + nodes + emergencies > 0
      ? "Showing " + buildings + " building(s), " + nodes +
        " active node(s) and " + emergencies + " active emergency location(s)."
      : "No buildings or active nodes yet. An active node appears as a green dot, " +
        "and an SOS alert as a pulsing red marker.";

    if (usingBuiltInBuildings) {
      text += " Building positions are approximate until they are saved in the database.";
    }

    if (baseMapNote) text += " " + baseMapNote;

    element.textContent = text;
  }

  // ---- Buildings: name label, only for buildings inside the campus ----

  // Rough GPS position for a spot on the campus map picture
  function estimatePosition(x, y) {
    const north = Math.max(...CAMPUS_POLYGON.map(c => c[0]));
    const south = Math.min(...CAMPUS_POLYGON.map(c => c[0]));
    const west = Math.min(...CAMPUS_POLYGON.map(c => c[1]));
    const east = Math.max(...CAMPUS_POLYGON.map(c => c[1]));

    const across = (x - PICTURE.left) / (PICTURE.right - PICTURE.left);
    const down = (y - PICTURE.top) / (PICTURE.bottom - PICTURE.top);

    return [north - down * (north - south), west + across * (east - west)];
  }

  // Buildings to draw: from the database, or the built-in campus list
  function buildingsToDraw(dbBuildings) {
    const fromDb = dbBuildings
      .filter(b => validCoordinate(b.latitude, b.longitude))
      .map(b => ({
        name: b.name || "Building",
        lat: Number(b.latitude),
        lng: Number(b.longitude)
      }));

    if (fromDb.length > 0) {
      usingBuiltInBuildings = false;
      return fromDb;
    }

    usingBuiltInBuildings = true;

    return CAMPUS_BUILDINGS.map(([id, name, x, y]) => {
      const exact = BUILDING_POSITIONS[id];
      const [lat, lng] = exact
        ? [Number(exact[0]), Number(exact[1])]
        : estimatePosition(x, y);

      return { name, lat, lng };
    });
  }

  function renderBuildings(dbBuildings) {
    layers.buildings.clearLayers();
    const points = [];

    if (pickBuildings) {
      layerPoints.buildings = points;
      return;
    }

    buildingsToDraw(dbBuildings).forEach(building => {
      const point = [building.lat, building.lng];
      const onCampus = insideCampus(point[0], point[1]);

      const marker = L.marker(point, { icon: dotIcon(!onCampus) })
        .bindPopup(
          "<strong>" + escapeHtml(building.name) + "</strong><br>" +
          "<span>Campus building</span>"
        );

      // Names are shown only for buildings inside the campus
      if (onCampus) {
        marker.bindTooltip(escapeHtml(building.name), {
          permanent: true,
          direction: "right",
          offset: [6, 0],
          className: "eligtas-label"
        });
      }

      marker.addTo(layers.buildings);
      points.push(point);
    });

    layerPoints.buildings = points;
  }

  // Active nodes: green dot (only nodes that are connected to the web)
  function renderNodes(nodes) {
    layers.nodes.clearLayers();
    const points = [];

    nodes.forEach(node => {
      if (String(node.connection).toLowerCase() !== "online") return;
      if (!validCoordinate(node.latitude, node.longitude)) return;

      const point = [Number(node.latitude), Number(node.longitude)];

      L.circleMarker(point, {
        radius: 7,
        color: "#065F46",
        weight: 2,
        fillColor: "#10B981",
        fillOpacity: 0.95
      })
        .bindPopup(
          "<strong>Node " + escapeHtml(node.node_id || "") + "</strong><br>" +
          "Connection: Online<br>" +
          "Last update: " + escapeHtml(formatDate(node.last_update))
        )
        .addTo(layers.nodes);

      points.push(point);
    });

    layerPoints.nodes = points;
  }

  // Active emergencies: the location sent by the SOS device
  // (pulsing red marker, darker for Level 2)
  function renderIncidentMarkers(incidents) {
    layers.incidents.clearLayers();
    const points = [];

    incidents.forEach(incident => {
      if (FINAL_STATUSES.includes(incident.status)) return;
      if (!validCoordinate(incident.latitude, incident.longitude)) return;

      const point = [Number(incident.latitude), Number(incident.longitude)];

      const icon = L.divIcon({
        className: "",
        html: '<span class="eligtas-pulse' +
          (incident.level === 2 ? " level2" : "") + '"></span>',
        iconSize: [22, 22],
        iconAnchor: [11, 11]
      });

      L.marker(point, { icon, zIndexOffset: 1000 })
        .bindPopup(
          "<strong>Emergency #" + escapeHtml(incident.id) + "</strong><br>" +
          "Level: " + escapeHtml(incident.level) +
          " (" + escapeHtml(incident.trigger_type || "Incident") + ")<br>" +
          "Node ID: " + escapeHtml(incident.node || "Unknown") + "<br>" +
          "Location: " + escapeHtml(
            describeLocation(
              incident.building_name, incident.latitude, incident.longitude
            )
          ) + "<br>" +
          "Status: " + escapeHtml(incident.status_label || incident.status) + "<br>" +
          escapeHtml(formatDate(incident.created_at))
        )
        .addTo(layers.incidents);

      points.push(point);
    });

    layerPoints.incidents = points;
  }

  // ------------------------------------------------------------
  // Counts and table
  // ------------------------------------------------------------
  function updateCounts(incidents) {
    const count = test => incidents.filter(test).length;

    const counts = {
      "incident-count": incidents.length,
      "active-count": count(i => !FINAL_STATUSES.includes(i.status)),
      "escalated-count": count(i => i.status === "escalated"),
      "dispatched-count": count(i => i.status === "dispatched"),
      "resolved-count": count(i => i.status === "resolved"),
      "false-alarm-count": count(i => i.status === "false_alarm")
    };

    if (dashboard === "drrm") {
      // DRRM only receives escalated Level 2 incidents
      counts["pending-count"] = count(i => i.status === "escalated");
      counts["verified-count"] = count(i =>
        ["drrm_confirmed", "dispatched", "resolved"].includes(i.status)
      );
    } else {
      counts["pending-count"] = count(i => i.status === "pending");
      counts["verified-count"] = count(i =>
        i.status !== "pending" && i.status !== "false_alarm"
      );
    }

    Object.entries(counts).forEach(([id, value]) => setText(id, value));
  }

  function renderIncidentTable(incidents) {
    const body = document.getElementById("incident-rows");
    if (!body) return;

    body.replaceChildren();

    if (incidents.length === 0) {
      const row = document.createElement("tr");
      const cell = document.createElement("td");
      cell.colSpan = 4;
      cell.className = "px-6 py-4 text-stone-500";
      cell.textContent = "No incident records found.";
      row.appendChild(cell);
      body.appendChild(row);
      return;
    }

    incidents.slice(0, 10).forEach(incident => {
      const row = document.createElement("tr");

      const values = [
        (incident.trigger_type || "Incident") + " (Level " + incident.level + ")",
        incident.building_name || "Outside registered buildings",
        incident.status_label || incident.status || "-",
        formatDate(incident.created_at)
      ];

      values.forEach(value => {
        const cell = document.createElement("td");
        cell.className = "px-6 py-4";
        cell.textContent = String(value);
        row.appendChild(cell);
      });

      body.appendChild(row);
    });
  }

  // ------------------------------------------------------------
  // Loading (each request is independent)
  // ------------------------------------------------------------
  async function fetchList(url) {
    try {
      const response = await window.Eligtas.authFetch(url);

      if (!response.ok) {
        return { ok: false, status: response.status, items: [] };
      }

      return { ok: true, status: 200, items: asArray(await response.json()) };
    } catch (error) {
      return { ok: false, status: 0, items: [] };
    }
  }

  let loading = false;

  async function loadDashboard() {
    if (loading) return;
    loading = true;

    try {
      const [buildings, nodes, incidents] = await Promise.all([
        fetchList(API.buildings),
        fetchList(API.nodes),
        fetchList(API.incidents)
      ]);

      const failed = [];

      if (buildings.ok) {
        setText("building-count", buildings.items.length);
        renderBuildings(buildings.items);
      } else {
        failed.push("buildings");
        // Keep the campus labels visible even if the server is slow
        if (layerPoints.buildings.length === 0) renderBuildings([]);
      }

      if (nodes.ok) {
        setText("node-count", nodes.items.length);
        setText(
          "online-count",
          nodes.items.filter(n => String(n.connection).toLowerCase() === "online").length
        );
        renderNodes(nodes.items);
      } else {
        failed.push("nodes");
      }

      if (incidents.ok) {
        updateCounts(incidents.items);
        renderIncidentTable(incidents.items);
        renderIncidentMarkers(incidents.items);
      } else {
        failed.push("incidents");
      }

      updateMapMessage();

      const allUnreachable = [buildings, nodes, incidents]
        .every(part => part.status === 0);

      if (allUnreachable) {
        showMessage("Could not reach the server. It may be waking up. Retrying automatically...");
      } else if (failed.length > 0) {
        showMessage(
          "Some data could not be loaded (" + failed.join(", ") +
          "). Retrying automatically..."
        );
      } else {
        showMessage("");
      }

    } finally {
      loading = false;
    }
  }

  // ------------------------------------------------------------
  // Live notifications (instant refresh when another role acts)
  // ------------------------------------------------------------
  let liveRetries = 0;

  async function connectLive() {
    let token;

    try {
      token = await window.Eligtas.ensureToken();
    } catch (error) {
      return;
    }

    let socket;

    try {
      socket = new WebSocket(WS_URL + "?token=" + encodeURIComponent(token));
    } catch (error) {
      return;
    }

    socket.onopen = () => {
      liveRetries = 0;
    };

    socket.onmessage = event => {
      try {
        const message = JSON.parse(event.data);

        if (message.type === "emergency_notification") {
          showAlert(message.emergency || {});
          loadDashboard();
        }
      } catch (error) {
        console.error("Bad live message", error);
      }
    };

    socket.onclose = event => {
      if (event.code === 4403) return; // this account may not connect

      liveRetries += 1;

      if (event.code === 4401 && liveRetries > 3) return;

      setTimeout(connectLive, Math.min(30000, 2000 * liveRetries));
    };
  }

  // ------------------------------------------------------------
  // Start
  // ------------------------------------------------------------
  function start() {
    injectStyles();

    updateClock();
    setInterval(updateClock, 1000);

    if (!initializeMap()) return;

    loadDashboard();

    setInterval(() => {
      if (!document.hidden) loadDashboard();
    }, REFRESH_MS);

    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) loadDashboard();
    });

    connectLive();
  }

  whenAuthReady(start);
})();