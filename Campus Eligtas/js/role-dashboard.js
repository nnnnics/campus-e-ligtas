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
    incidents: API_BASE + "/api/incidents/",
    responders: API_BASE + "/api/responder-location/"
  };

  const WS_URL = "wss://campus-eligtas-api.onrender.com/ws/emergency/";

  const REFRESH_MS = 15000;      // dashboard refresh
  const GPS_UPDATE_MS = 10000;
  const RESPONDER_STALE_MS = 60000;
  const FINAL_STATUSES = ["resolved", "false_alarm"];

  // ---- Base map ----
  // Free CARTO key: gives the plain street map WITHOUT text.
  // Left empty, the page tries a satellite image first, then OpenStreetMap.
  const CARTO_KEY = "cb1_5lsg_1_e208060dad60d51333df2e9b";

  // ---- USTP Cagayan de Oro campus outline [latitude, longitude] ----
  // OpenStreetMap campus boundary (way 427550462).
  const CAMPUS_POLYGON = [
    [8.4870653, 124.6569581],
    [8.4865201, 124.6570855],
    [8.4865241, 124.6577816],
    [8.4862761, 124.6586654],
    [8.4858384, 124.6585742],
    [8.4858649, 124.6580511],
    [8.4856035, 124.6580828],
    [8.4855306, 124.6572277],
    [8.4845491, 124.6573162],
    [8.4847726, 124.6564574],
    [8.4848238, 124.6562609],
    [8.4848357, 124.6562152],
    [8.4848702, 124.6560827],
    [8.4850101, 124.6555451],
    [8.4853975, 124.6553239],
    [8.4856783, 124.6551559],
    [8.4866158, 124.6547534],
    [8.4866654, 124.6547379],
    [8.4867257, 124.6547413],
    [8.4868850, 124.6548234],
    [8.4869316, 124.6549398],
    [8.4870502, 124.6552731],
    [8.4871945, 124.6556783],
    [8.4869597, 124.6558055],
    [8.4868820, 124.6559750],
    [8.4871279, 124.6562457],
    [8.4872789, 124.6558973],
    [8.4875388, 124.6559201],
    [8.4875481, 124.6559027],
    [8.4879195, 124.6560153],
    [8.4878187, 124.6562567],
    [8.4874380, 124.6561494],
    [8.4873478, 124.6563707],
    [8.4874062, 124.6564123],
    [8.4875483, 124.6564618],
    [8.4876701, 124.6565250],
    [8.4875482, 124.6566317],
    [8.4875381, 124.6566411],
    [8.4874242, 124.6567304],
    [8.4870985, 124.6570024],
    [8.4870653, 124.6569581]
  ];

  // Optional: the part of the map that is shown, as [[south, west], [north, east]].
  // Leave as null to show the area around the campus outline.
  const VIEW_BOUNDS = null;

  const MAP_HEIGHT = 640;        // map frame height in pixels

  // Avoid overlapping building names at the campus overview scale.
  const LABELS_FROM_ZOOM = 18.5;

  // Used by ?pick=buildings to assign and save exact coordinates.
  const CAMPUS_BUILDINGS = [
    ["1",  "Arts and Culture Building"],
    ["3",  "Integrated Technology Building"],
    ["4",  "ROTC Building"],
    ["5",  "Old Engineering Building"],
    ["9",  "ICT Building"],
    ["10", "Administration Building"],
    ["14", "Finance and Accounting Building"],
    ["15", "HRM Building"],
    ["16", "RER Memorial Hall"],
    ["18", "Culinary Building"],
    ["19", "Science Centrum Building"],
    ["20", "Cafeteria"],
    ["21", "Guard House"],
    ["23", "Learning Resource Center"],
    ["24", "Foods Trade Building"],
    ["25", "Food Innovation Center 1"],
    ["26", "Food Innovation Center 2"],
    ["27", "Old Medical Building"],
    ["28", "Old Science Building"],
    ["35", "Old Education Building"],
    ["36", "Old Student Center"],
    ["41", "Science Complex"],
    ["42", "Engineering Complex Right Wing"],
    ["43", "Engineering Complex Left Wing"],
    ["44", "Student Center & Education Complex"],
    ["45", "Supply Office"],
    ["47", "Technology Building"],
    ["48", "Fabrication Laboratory"],
    ["49", "Sports Complex"],
    ["50", "Faculty Learning Resource Center"],
    ["51", "Dormitory"],
    ["52", "Sump Pit"],
    ["53", "Residences"],
    ["54", "FIC Extension"],
    ["F",  "Toilet"],
    ["G",  "SPED Building"]
  ];

  // Verified positions made with ?pick=buildings.
  // Format:  "16": [8.485123, 124.656456],
  const BUILDING_POSITIONS = {
  };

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
  let baseMapNote = "";
  let responderWatchId = null;
  let responderTracking = false;
  let responderStopping = false;
  let responderLocationSaved = false;
  let lastResponderUpdate = 0;
  let responderUpdatePending = false;
  let responderUpdatePromise = null;
  const layers = {};
  const layerPoints = { buildings: [], nodes: [], incidents: [], responders: [] };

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
      ".eligtas-responder{display:grid;place-items:center;width:24px;height:24px;" +
      "border:2px solid #fff;border-radius:50%;background:#2563EB;color:#fff;" +
      "font-size:13px;box-shadow:0 1px 4px rgba(0,0,0,.45)}" +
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

  // Frame the campus on startup while keeping the map free to pan and zoom.
  function fitCampus() {
    if (!map) return;

    map.invalidateSize();
    map.fitBounds(viewBounds, { padding: [24, 24], animate: false });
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

    L.polygon(CAMPUS_POLYGON, {
      color: "#DC2626",
      weight: 2,
      fillColor: "#DC2626",
      fillOpacity: 0.05,
      interactive: false
    }).addTo(map);

    ["buildings", "nodes", "incidents", "responders"].forEach(name => {
      layers[name] = L.layerGroup().addTo(map);
    });

    fitCampus();

    map.on("zoomend", updateLabelVisibility);
    window.addEventListener("resize", () => map.invalidateSize());
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) map.invalidateSize();
    });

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
    const responders = layerPoints.responders.length;

    let text = buildings + nodes + emergencies + responders > 0
      ? "USTP CDO live map: " + buildings + " building(s), " + nodes +
        " active node(s), " + emergencies + " emergency location(s) and " +
        responders + " personnel location(s)."
      : "No mapped buildings or active safety events yet. An active node is a green dot, " +
        "and an SOS alert pulses red.";

    if (buildings === 0) {
      text += " Building markers require latitude and longitude coordinates saved in the database.";
    }

    if (baseMapNote) text += " " + baseMapNote;

    element.textContent = text;
  }

  // ---- Buildings: name label, only for buildings inside the campus ----

  // Draw only database locations or positions explicitly verified with the picker.
  function buildingsToDraw(dbBuildings) {
    const fromDb = dbBuildings
      .filter(b => validCoordinate(b.latitude, b.longitude))
      .map(b => ({
        name: b.name || "Building",
        lat: Number(b.latitude),
        lng: Number(b.longitude)
      }));

    if (fromDb.length > 0) {
      return fromDb;
    }

    return CAMPUS_BUILDINGS.flatMap(([id, name]) => {
      const exact = BUILDING_POSITIONS[id];
      if (!exact || !validCoordinate(exact[0], exact[1])) return [];

      return [{ name, lat: Number(exact[0]), lng: Number(exact[1]) }];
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

  function renderResponders(responders) {
    layers.responders.clearLayers();
    const points = [];
    const now = Date.now();
    const currentUser = localStorage.getItem("username");
    let ownLocationIsLive = false;

    responders.forEach(responder => {
      if (!responder.is_tracking || !validCoordinate(responder.latitude, responder.longitude)) {
        return;
      }

      const updatedAt = new Date(responder.last_updated).getTime();
      if (!Number.isFinite(updatedAt) || now - updatedAt > RESPONDER_STALE_MS) return;

      if (responder.username === currentUser) ownLocationIsLive = true;

      const point = [Number(responder.latitude), Number(responder.longitude)];
      const icon = L.divIcon({
        className: "",
        html: '<span class="eligtas-responder"><i class="fa-solid fa-person"></i></span>',
        iconSize: [24, 24],
        iconAnchor: [12, 12]
      });

      L.marker(point, { icon })
        .bindPopup(
          "<strong>" + escapeHtml(responder.username || "Safety Office personnel") +
          "</strong><br>Live GPS location<br>Last update: " +
          escapeHtml(formatDate(responder.last_updated))
        )
        .addTo(layers.responders);

      points.push(point);
    });

    layerPoints.responders = points;

    if (
      dashboard === "safety" &&
      ownLocationIsLive &&
      responderWatchId === null &&
      !responderStopping
    ) {
      responderTracking = true;
      responderLocationSaved = true;
      updateGpsControl("GPS tracking is active for this account.");
    }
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
      const [buildings, nodes, incidents, responders] = await Promise.all([
        fetchList(API.buildings),
        fetchList(API.nodes),
        fetchList(API.incidents),
        fetchList(API.responders)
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

      if (responders.ok) {
        renderResponders(responders.items);
      } else {
        failed.push("personnel locations");
      }

      updateMapMessage();

      const allUnreachable = [buildings, nodes, incidents, responders]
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

  function updateGpsControl(message) {
    const button = document.getElementById("start-gps-tracking");
    const status = document.getElementById("gps-status");
    if (status) status.textContent = message;
    if (!button) return;

    button.disabled = message === "Stopping GPS tracking...";
    button.innerHTML = responderTracking
      ? '<i class="fa-solid fa-location-dot"></i> Stop GPS Tracking'
      : '<i class="fa-solid fa-location-dot"></i> Start GPS Tracking';
    button.setAttribute("aria-pressed", String(responderTracking));
  }

  async function saveResponderLocation(data) {
    const response = await window.Eligtas.authFetch(API.responders, {
      method: "POST",
      body: JSON.stringify(data)
    });

    let result = null;
    try {
      result = await response.json();
    } catch (error) {
      result = null;
    }

    if (!response.ok) {
      throw new Error(
        (result && (result.error || result.detail)) ||
        "The server could not update GPS tracking."
      );
    }

    return result;
  }

  function stopServerTrackingAfterPendingUpdate() {
    const pendingUpdate = responderUpdatePromise;
    return pendingUpdate
      ? pendingUpdate.catch(() => {}).then(() => saveResponderLocation({ is_tracking: false }))
      : saveResponderLocation({ is_tracking: false });
  }

  function stopGpsTracking() {
    if (responderWatchId !== null) {
      navigator.geolocation.clearWatch(responderWatchId);
      responderWatchId = null;
    }

    responderTracking = false;
    responderStopping = true;
    responderLocationSaved = false;
    updateGpsControl("Stopping GPS tracking...");

    stopServerTrackingAfterPendingUpdate()
      .then(() => {
        responderStopping = false;
        responderLocationSaved = false;
        updateGpsControl("GPS tracking is off.");
        loadDashboard();
      })
      .catch(error => {
        responderStopping = false;
        console.error("Could not stop GPS tracking:", error);
        updateGpsControl("GPS stopped on this device, but the server could not be updated.");
        showMessage(error.message);
      });
  }

  function startGpsTracking() {
    if (!navigator.geolocation) {
      updateGpsControl("This browser does not support GPS tracking.");
      showMessage("GPS tracking is not available in this browser.");
      return;
    }

    responderTracking = true;
    lastResponderUpdate = 0;
    updateGpsControl("Waiting for GPS permission and location...");

    try {
      responderWatchId = navigator.geolocation.watchPosition(
        position => {
          const now = Date.now();
          if (responderUpdatePending || now - lastResponderUpdate < GPS_UPDATE_MS) return;

          lastResponderUpdate = now;
          responderUpdatePending = true;
          responderUpdatePromise = saveResponderLocation({
            latitude: position.coords.latitude,
            longitude: position.coords.longitude
          })
            .then(() => {
              if (responderTracking) {
                updateGpsControl("GPS active. Your location is shared with the response team.");
              }
              if (!responderLocationSaved) {
                responderLocationSaved = true;
                loadDashboard();
              }
            })
            .catch(error => {
              console.error("Could not update GPS location:", error);
              updateGpsControl("GPS is on, but the latest location could not be sent.");
              showMessage(error.message);
            })
            .finally(() => {
              responderUpdatePending = false;
              responderUpdatePromise = null;
            });
        },
        error => {
          if (responderWatchId !== null) {
            navigator.geolocation.clearWatch(responderWatchId);
            responderWatchId = null;
          }
          responderTracking = false;
          updateGpsControl("GPS tracking could not start: " + error.message);
          showMessage("GPS tracking error: " + error.message);
          if (responderLocationSaved || responderUpdatePromise) {
            responderStopping = true;
            updateGpsControl("Stopping GPS tracking...");
            stopServerTrackingAfterPendingUpdate()
              .then(() => {
                responderStopping = false;
                responderLocationSaved = false;
                updateGpsControl("GPS tracking is off.");
                loadDashboard();
              })
              .catch(stopError => {
                responderStopping = false;
                console.error("Could not clear the server GPS state:", stopError);
                showMessage("Could not stop server GPS tracking: " + stopError.message);
              });
          }
        },
        { enableHighAccuracy: true, maximumAge: 5000, timeout: 15000 }
      );
    } catch (error) {
      responderTracking = false;
      responderWatchId = null;
      updateGpsControl("GPS tracking could not start.");
      showMessage("GPS tracking error: " + error.message);
      if (responderLocationSaved || responderUpdatePromise) {
        responderStopping = true;
        updateGpsControl("Stopping GPS tracking...");
        stopServerTrackingAfterPendingUpdate()
          .then(() => {
            responderStopping = false;
            responderLocationSaved = false;
            updateGpsControl("GPS tracking is off.");
            loadDashboard();
          })
          .catch(stopError => {
            responderStopping = false;
            console.error("Could not clear the server GPS state:", stopError);
            showMessage("Could not stop server GPS tracking: " + stopError.message);
          });
      }
    }
  }

  function initializeGpsControl() {
    const button = document.getElementById("start-gps-tracking");
    if (!button) return;

    button.addEventListener("click", () => {
      if (responderTracking) {
        stopGpsTracking();
      } else {
        startGpsTracking();
      }
    });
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
    initializeGpsControl();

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