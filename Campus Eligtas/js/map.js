// js/map.js — Campus E-LIGTAS shared campus map
//
// One map for every dashboard, with two engines behind the same interface:
//   - "leaflet"  (default, 2D): Leaflet + CARTO / Esri / OpenStreetMap raster tiles. No key needed.
//   - "maplibre" (3D): MapLibre GL + free MapTiler vector tiles. Needs MAPTILER_KEY in js/config.js.
// A button on the map switches between them; the choice is remembered in this browser.
//
// The map is locked to the USTP CDO campus (bounds + minimum zoom), draws the
// campus building outlines from data/campus_buildings.geojson, and shows live
// SOS devices, active nodes, responders, safety places and a heatmap of past incidents.
//
// Usage:
//   const campusMap = EligtasMap.create(document.getElementById("campus-map"), {
//     config: window.ELIGTAS_CONFIG,
//     onChange: () => { ... campusMap.summary() ... }
//   });
//   campusMap.setNodes(nodes);           // from /api/nodes/
//   campusMap.setIncidents(incidents);   // from /api/incidents/ (active ones get live markers)
//   campusMap.moveDevice(location);      // websocket "device_location" message
//   campusMap.setResponders(responders); // live responder positions
//   campusMap.setRoute([[lat, lng], ...]);  // walking route line (null clears it)
//   campusMap.recenter();
//
// Needs leaflet.js + leaflet.css on the page. MapLibre and leaflet.heat load
// from the CDN only when they are first used.
(() => {
  "use strict";

  // ---- USTP Cagayan de Oro campus outline [latitude, longitude] ----
  // OpenStreetMap campus boundary (way 427550462).
  const CAMPUS_POLYGON = [
    [8.4870653, 124.6569581], [8.4865201, 124.6570855], [8.4865241, 124.6577816],
    [8.4862761, 124.6586654], [8.4858384, 124.6585742], [8.4858649, 124.6580511],
    [8.4856035, 124.6580828], [8.4855306, 124.6572277], [8.4845491, 124.6573162],
    [8.4847726, 124.6564574], [8.4848238, 124.6562609], [8.4848357, 124.6562152],
    [8.4848702, 124.6560827], [8.4850101, 124.6555451], [8.4853975, 124.6553239],
    [8.4856783, 124.6551559], [8.4866158, 124.6547534], [8.4866654, 124.6547379],
    [8.4867257, 124.6547413], [8.4868850, 124.6548234], [8.4869316, 124.6549398],
    [8.4870502, 124.6552731], [8.4871945, 124.6556783], [8.4869597, 124.6558055],
    [8.4868820, 124.6559750], [8.4871279, 124.6562457], [8.4872789, 124.6558973],
    [8.4875388, 124.6559201], [8.4875481, 124.6559027], [8.4879195, 124.6560153],
    [8.4878187, 124.6562567], [8.4874380, 124.6561494], [8.4873478, 124.6563707],
    [8.4874062, 124.6564123], [8.4875483, 124.6564618], [8.4876701, 124.6565250],
    [8.4875482, 124.6566317], [8.4875381, 124.6566411], [8.4874242, 124.6567304],
    [8.4870985, 124.6570024], [8.4870653, 124.6569581]
  ];

  // Campus box [[south, west], [north, east]]
  const CAMPUS_BOX = CAMPUS_POLYGON.reduce(
    (box, [lat, lng]) => [
      [Math.min(box[0][0], lat), Math.min(box[0][1], lng)],
      [Math.max(box[1][0], lat), Math.max(box[1][1], lng)]
    ],
    [[90, 180], [-90, -180]]
  );

  // How far past the campus edge the map may pan, as a share of the campus size.
  // MapLibre needs more room: it zooms in until the whole screen fits inside the bounds.
  const BOUNDS_PADDING = { leaflet: 0.25, maplibre: 1.0 };

  // Leaflet zoom levels. MapLibre uses 512px tiles, so its zoom is one less.
  const MIN_ZOOM = 17;
  const MAX_ZOOM = 20;
  const LABELS_FROM_ZOOM = 18.5;     // building names hidden when zoomed out further
  const MAP_HEIGHT = "min(640px, 70vh)";

  const FINAL_STATUSES = ["resolved", "false_alarm"];
  const FADE_MS = 1500;
  const MAPLIBRE_TIMEOUT_MS = 20000;

  // Building kinds that are small open structures: outlined, but not labeled on the map
  const UNLABELED_KINDS = ["shed", "roof"];

  const CDN = {
    maplibreJs: "https://unpkg.com/maplibre-gl@4.7.1/dist/maplibre-gl.js",
    maplibreCss: "https://unpkg.com/maplibre-gl@4.7.1/dist/maplibre-gl.css",
    leafletHeat: "https://unpkg.com/leaflet.heat@0.2.0/dist/leaflet-heat.js"
  };

  const OSM_ATTRIBUTION =
    '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';

  const COLORS = {
    medical: "#DC2626",
    earthquake: "#EA580C",
    node: "#10B981",
    responder: "#2563EB",
    route: "#1D4ED8",
    building: "#B91C1C",
    exit: "#047857",
    assembly: "#15803D",
    evacuation: "#22C55E"
  };

  // Layers the user can turn on and off: [key, label, on by default]
  const LAYERS = [
    ["buildings", "Buildings", true],
    ["sos", "SOS alerts", true],
    ["nodes", "Active devices", true],
    ["responders", "Responders", true],
    ["evacuation", "Evacuation areas", true],
    ["assembly", "Assembly points", true],
    ["exits", "Exits & entrances", false],
    ["heat", "Past incidents heatmap", false]
  ];

  const ENGINE_KEY = "eligtas.mapEngine";
  const LAYERS_KEY = "eligtas.mapLayers";

  // ------------------------------------------------------------
  // Helpers
  // ------------------------------------------------------------
  function escapeHtml(value) {
    return String(value === null || value === undefined ? "" : value)
      .replace(/[&<>"']/g, c => ({
        "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
      })[c]);
  }

  function validCoordinate(lat, lng) {
    if (lat === null || lng === null || lat === undefined || lng === undefined ||
        lat === "" || lng === "") return false;
    const a = Number(lat);
    const b = Number(lng);
    return Number.isFinite(a) && Number.isFinite(b) &&
      a >= -90 && a <= 90 && b >= -180 && b <= 180;
  }

  function formatDate(value) {
    if (!value) return "-";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "-";
    return new Intl.DateTimeFormat("en-PH", {
      timeZone: "Asia/Manila", dateStyle: "medium", timeStyle: "short"
    }).format(date);
  }

  function readStorage(key) {
    try { return window.localStorage.getItem(key); } catch (error) { return null; }
  }

  function writeStorage(key, value) {
    try { window.localStorage.setItem(key, value); } catch (error) { /* private mode */ }
  }

  const loaded = {};
  function loadScript(src) {
    if (!loaded[src]) {
      loaded[src] = new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.src = src;
        script.onload = resolve;
        script.onerror = () => {
          delete loaded[src];
          reject(new Error("Could not load " + src));
        };
        document.head.appendChild(script);
      });
    }
    return loaded[src];
  }

  function loadCss(href) {
    if (document.querySelector('link[href="' + href + '"]')) return;
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = href;
    document.head.appendChild(link);
  }

  function paddedBox(share) {
    const dLat = (CAMPUS_BOX[1][0] - CAMPUS_BOX[0][0]) * share;
    const dLng = (CAMPUS_BOX[1][1] - CAMPUS_BOX[0][1]) * share;
    return [
      [CAMPUS_BOX[0][0] - dLat, CAMPUS_BOX[0][1] - dLng],
      [CAMPUS_BOX[1][0] + dLat, CAMPUS_BOX[1][1] + dLng]
    ];
  }

  function typeClass(type) {
    return String(type || "").toLowerCase() === "earthquake" ? "earthquake" : "medical";
  }

  // Popup for one SOS device: device ID, type, level, building, time, status
  function sosPopupHtml(sos) {
    return (
      '<div class="eligtas-popup">' +
      "<strong>" + escapeHtml(sos.type) + " SOS &middot; Level " + escapeHtml(sos.level) +
      "</strong>" +
      "<dl>" +
      "<dt>Device</dt><dd>" + escapeHtml(sos.deviceId || "Unknown") + "</dd>" +
      "<dt>Building</dt><dd>" + escapeHtml(sos.building || "Outside registered buildings") +
      "</dd>" +
      "<dt>Time</dt><dd>" + escapeHtml(formatDate(sos.createdAt)) + "</dd>" +
      "<dt>Status</dt><dd>" + escapeHtml(sos.statusLabel || sos.status) + "</dd>" +
      (sos.movedAt
        ? "<dt>Last moved</dt><dd>" + escapeHtml(formatDate(sos.movedAt)) + "</dd>"
        : "") +
      "</dl></div>"
    );
  }

  function sosElementHtml(sos) {
    return '<span class="eligtas-sos ' + typeClass(sos.type) +
      (Number(sos.level) === 2 ? " level2" : "") + '"></span>';
  }

  function sosLabel(sos) {
    return sos.type + " SOS, Level " + sos.level + ", device " + (sos.deviceId || "unknown");
  }

  function buildingPopupHtml(props) {
    return (
      '<div class="eligtas-popup"><strong>' +
      escapeHtml(props.name || "Unnamed campus building") + "</strong>" +
      "<dl>" +
      (props.code ? "<dt>Building no.</dt><dd>" + escapeHtml(props.code) + "</dd>" : "") +
      (props.levels ? "<dt>Floors</dt><dd>" + escapeHtml(props.levels) + "</dd>" : "") +
      "</dl></div>"
    );
  }

  function safetyPopupHtml(props) {
    const kind = {
      exit: "Exit / entrance",
      assembly_point: "Assembly point",
      evacuation_area: "Evacuation area"
    }[props.kind] || "Safety place";
    return '<div class="eligtas-popup"><strong>' + escapeHtml(props.name || kind) +
      "</strong><dl><dt>Type</dt><dd>" + escapeHtml(kind) + "</dd></dl></div>";
  }

  function nodePopupHtml(node) {
    return '<div class="eligtas-popup"><strong>Node ' + escapeHtml(node.node_id || "") +
      "</strong><dl><dt>Connection</dt><dd>Online</dd>" +
      "<dt>Last update</dt><dd>" + escapeHtml(formatDate(node.last_update)) + "</dd></dl></div>";
  }

  function responderPopupHtml(responder) {
    return '<div class="eligtas-popup"><strong>' +
      escapeHtml(responder.username || "Safety Office personnel") +
      "</strong><dl><dt>Live GPS</dt><dd>" + escapeHtml(formatDate(responder.last_updated)) +
      "</dd></dl></div>";
  }

  function injectStyles() {
    if (document.getElementById("eligtas-map-styles")) return;
    const style = document.createElement("style");
    style.id = "eligtas-map-styles";
    style.textContent = [
      ".eligtas-map{position:relative;width:100%;height:" + MAP_HEIGHT + ";min-height:320px}",
      // Two classes, so MapLibre's ".maplibregl-map{position:relative}" cannot override it
      ".eligtas-map>.eligtas-map-canvas{position:absolute;inset:0;border-radius:inherit}",
      ".eligtas-map-canvas:focus-visible{outline:3px solid #2563EB;outline-offset:-3px}",

      // Toolbar
      ".eligtas-map-tools{position:absolute;top:10px;right:10px;z-index:1000;display:flex;" +
        "flex-direction:column;align-items:flex-end;gap:6px;font:13px Inter,system-ui,sans-serif}",
      ".eligtas-map-tools .row{display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end}",
      ".eligtas-map-btn{display:inline-flex;align-items:center;gap:6px;min-height:36px;" +
        "padding:6px 10px;border:1px solid #A8A29E;border-radius:8px;background:#fff;" +
        "color:#1C1917;font:600 13px Inter,system-ui,sans-serif;cursor:pointer;" +
        "box-shadow:0 1px 4px rgba(0,0,0,.2)}",
      ".eligtas-map-btn:hover{background:#F5F5F4}",
      ".eligtas-map-btn:focus-visible{outline:3px solid #2563EB;outline-offset:2px}",
      ".eligtas-map-btn[aria-pressed=true]{background:#7F1D1D;border-color:#7F1D1D;color:#fff}",
      ".eligtas-map-btn:disabled{opacity:.55;cursor:not-allowed}",
      ".eligtas-map-panel{width:230px;max-height:60vh;overflow:auto;background:#fff;" +
        "border:1px solid #A8A29E;border-radius:8px;padding:10px 12px;color:#1C1917;" +
        "box-shadow:0 4px 12px rgba(0,0,0,.25)}",
      ".eligtas-map-panel[hidden]{display:none}",
      ".eligtas-map-panel fieldset{border:0;margin:0;padding:0}",
      ".eligtas-map-panel legend{font-weight:700;margin-bottom:4px}",
      ".eligtas-map-panel label{display:flex;align-items:center;gap:8px;padding:3px 0;cursor:pointer}",
      ".eligtas-map-panel input{width:16px;height:16px;accent-color:#7F1D1D}",
      ".eligtas-map-panel .empty{color:#57534E;font-size:11px}",
      ".eligtas-map-key{margin-top:8px;border-top:1px solid #E7E5E4;padding-top:8px;" +
        "display:grid;grid-template-columns:18px 1fr;gap:4px 6px;align-items:center;font-size:12px}",
      ".eligtas-map-key i{display:block;width:12px;height:12px;border-radius:50%;" +
        "border:2px solid #fff;box-shadow:0 0 0 1px #57534E}",
      ".eligtas-map-note{position:absolute;left:10px;bottom:28px;z-index:1000;max-width:70%;" +
        "background:rgba(255,255,255,.95);border-radius:6px;padding:4px 8px;" +
        "font:12px Inter,system-ui,sans-serif;color:#7F1D1D}",
      ".eligtas-map-note:empty{display:none}",

      // SOS device marker: red = Medical, orange = Earthquake, pulse = Level 2
      ".eligtas-sos{display:block;width:20px;height:20px;border-radius:50%;" +
        "border:3px solid #fff;box-shadow:0 0 0 1px rgba(0,0,0,.45);" +
        "transition:opacity " + FADE_MS + "ms ease}",
      ".eligtas-sos.medical{background:" + COLORS.medical + ";--sos-glow:rgba(220,38,38,.75)}",
      ".eligtas-sos.earthquake{background:" + COLORS.earthquake + ";--sos-glow:rgba(234,88,12,.75)}",
      ".eligtas-sos.level2{width:24px;height:24px;animation:eligtasPulse 1.3s infinite}",
      ".eligtas-sos.fading{opacity:0;animation:none}",
      "@keyframes eligtasPulse{0%{box-shadow:0 0 0 0 var(--sos-glow)}" +
        "100%{box-shadow:0 0 0 20px rgba(0,0,0,0)}}",
      "@media (prefers-reduced-motion:reduce){.eligtas-sos.level2{animation:none;" +
        "box-shadow:0 0 0 5px var(--sos-glow)}}",
      ".eligtas-marker{cursor:pointer;display:grid;place-items:center}",
      ".eligtas-marker:focus-visible{outline:3px solid #2563EB;outline-offset:3px;border-radius:50%}",

      ".eligtas-node{display:block;width:14px;height:14px;border-radius:50%;background:" +
        COLORS.node + ";border:2px solid #065F46}",
      ".eligtas-responder{display:grid;place-items:center;width:24px;height:24px;" +
        "border:2px solid #fff;border-radius:50%;background:" + COLORS.responder +
        ";color:#fff;font-size:13px;box-shadow:0 1px 4px rgba(0,0,0,.45)}",
      ".eligtas-assembly{display:grid;place-items:center;width:22px;height:22px;" +
        "border-radius:4px;background:" + COLORS.assembly + ";color:#fff;font:700 12px sans-serif;" +
        "border:2px solid #fff;box-shadow:0 1px 3px rgba(0,0,0,.4)}",

      // Building name label (Leaflet)
      ".eligtas-label{background:#fff;border:1px solid #991B1B;border-radius:4px;" +
        "color:#7F1D1D;font:600 10px Inter,system-ui,sans-serif;padding:1px 5px;" +
        "box-shadow:none;white-space:nowrap}",
      ".eligtas-label:before{display:none}",
      ".eligtas-zoomed-out .eligtas-label{display:none}",

      ".eligtas-popup{font:13px Inter,system-ui,sans-serif;color:#1C1917;min-width:170px}",
      ".eligtas-popup strong{display:block;margin-bottom:4px;color:#7F1D1D}",
      ".eligtas-popup dl{display:grid;grid-template-columns:auto 1fr;gap:2px 8px;margin:0}",
      ".eligtas-popup dt{font-weight:600;color:#44403C}",
      ".eligtas-popup dd{margin:0}"
    ].join("\n");
    document.head.appendChild(style);
  }

  // ------------------------------------------------------------
  // Engine: Leaflet (2D)
  // ------------------------------------------------------------
  function createLeafletEngine(canvas, ctx) {
    const L = window.L;
    const bounds = L.latLngBounds(CAMPUS_BOX);

    const map = L.map(canvas, {
      minZoom: MIN_ZOOM,
      maxZoom: MAX_ZOOM,
      maxBounds: L.latLngBounds(paddedBox(BOUNDS_PADDING.leaflet)),
      maxBoundsViscosity: 1.0,
      zoomSnap: 0.25,
      zoomDelta: 0.5,
      keyboard: true
    });

    let baseNote = "";
    addBaseMap();

    map.createPane("campusPane").style.zIndex = 390;
    map.createPane("buildingPane").style.zIndex = 400;

    L.polygon(CAMPUS_POLYGON, {
      pane: "campusPane",
      color: "#DC2626", weight: 2, fillColor: "#DC2626", fillOpacity: 0.04, interactive: false
    }).addTo(map);

    const groups = {};
    LAYERS.forEach(([key]) => { groups[key] = L.layerGroup(); });
    const sosMarkers = new Map();
    let heatLayer = null;
    let heatPoints = [];
    const routeLayer = L.layerGroup().addTo(map);

    function recenter(animate) {
      map.invalidateSize();
      map.fitBounds(bounds, { padding: [24, 24], animate: animate !== false });
    }

    function updateLabels() {
      canvas.classList.toggle("eligtas-zoomed-out", map.getZoom() < LABELS_FROM_ZOOM);
    }

    recenter(false);
    updateLabels();
    map.on("zoomend", updateLabels);

    // Base maps, best first. If one cannot load, the next one is used.
    function addBaseMap() {
      const candidates = [];
      const cartoKey = ctx.config.CARTO_KEY;

      if (cartoKey) {
        candidates.push({
          note: "",
          create: () => L.tileLayer(
            "https://basemaps.cartocdn.com/rastertiles/voyager_nolabels/{z}/{x}/{y}{r}.png?key=" +
              encodeURIComponent(cartoKey),
            {
              maxZoom: MAX_ZOOM, maxNativeZoom: 19,
              attribution: OSM_ATTRIBUTION +
                ', &copy; <a href="https://carto.com/attributions">CARTO</a>'
            }
          )
        });
      }

      candidates.push({
        note: "Base map: satellite image.",
        create: () => L.tileLayer(
          "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
          {
            maxZoom: MAX_ZOOM, maxNativeZoom: 18,
            attribution: "Tiles &copy; Esri &mdash; Source: Esri, Maxar, Earthstar Geographics, " +
              "and the GIS User Community"
          }
        )
      });

      candidates.push({
        note: "Base map: standard OpenStreetMap (shows names outside the campus too).",
        create: () => L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
          maxZoom: MAX_ZOOM, maxNativeZoom: 19, attribution: OSM_ATTRIBUTION
        })
      });

      function use(index) {
        const candidate = candidates[index];
        const layer = candidate.create().addTo(map);
        baseNote = candidate.note;
        let tiles = 0;
        let errors = 0;
        let switched = false;

        function next() {
          if (switched || tiles > 0 || index + 1 >= candidates.length) return;
          switched = true;
          map.removeLayer(layer);
          use(index + 1);
          ctx.changed();
        }

        layer.on("tileload", () => { tiles += 1; });
        layer.on("tileerror", () => { errors += 1; if (errors >= 3) next(); });
        setTimeout(next, 10000);
      }

      use(0);
    }

    function iconMarker(latlng, html, size, label, popupHtml, zIndexOffset) {
      return L.marker(latlng, {
        icon: L.divIcon({
          className: "eligtas-marker",
          html: html,
          iconSize: [size, size],
          iconAnchor: [size / 2, size / 2]
        }),
        title: label,
        alt: label,
        keyboard: true,
        zIndexOffset: zIndexOffset || 0
      }).bindPopup(popupHtml);
    }

    const engine = {
      name: "leaflet",
      baseNote: () => baseNote,

      setBuildings(collection) {
        groups.buildings.clearLayers();
        const normal = {
          pane: "buildingPane", color: COLORS.building, weight: 1,
          fillColor: "#FCA5A5", fillOpacity: 0.35
        };
        const hover = { color: "#7F1D1D", weight: 3, fillColor: "#F87171", fillOpacity: 0.6 };

        L.geoJSON(collection, {
          pane: "buildingPane",
          style: () => normal,
          onEachFeature(feature, layer) {
            const props = feature.properties || {};
            layer.bindPopup(buildingPopupHtml(props));

            // One label per building, even when it is drawn in several parts
            const mainPart = !props.building_id || props.building_id === props.id;

            if (props.name && mainPart && !UNLABELED_KINDS.includes(props.kind)) {
              layer.bindTooltip(escapeHtml(props.name), {
                permanent: true, direction: "center", className: "eligtas-label"
              });
            } else if (props.name) {
              layer.bindTooltip(escapeHtml(props.name), { sticky: true });
            }

            layer.on("mouseover", () => { layer.setStyle(hover); layer.bringToFront(); });
            layer.on("mouseout", () => layer.setStyle(normal));
          }
        }).addTo(groups.buildings);
      },

      setSafety(collection) {
        ["exits", "assembly", "evacuation"].forEach(key => groups[key].clearLayers());

        (collection.features || []).forEach(feature => {
          const props = feature.properties || {};
          const geometry = feature.geometry || {};

          if (props.kind === "evacuation_area") {
            L.geoJSON(feature, {
              style: {
                color: COLORS.evacuation, weight: 2, dashArray: "6 4",
                fillColor: COLORS.evacuation, fillOpacity: 0.2
              }
            }).bindPopup(safetyPopupHtml(props)).addTo(groups.evacuation);
            return;
          }

          if (geometry.type !== "Point") return;
          const latlng = [geometry.coordinates[1], geometry.coordinates[0]];

          if (props.kind === "assembly_point") {
            iconMarker(latlng, '<span class="eligtas-assembly">A</span>', 22,
              props.name || "Assembly point", safetyPopupHtml(props))
              .addTo(groups.assembly);
          } else if (props.kind === "exit") {
            L.circleMarker(latlng, {
              radius: 5, color: "#fff", weight: 2, fillColor: COLORS.exit, fillOpacity: 1
            }).bindPopup(safetyPopupHtml(props)).addTo(groups.exits);
          }
        });
      },

      setNodes(nodes) {
        groups.nodes.clearLayers();
        nodes.forEach(node => {
          iconMarker([node.lat, node.lng], '<span class="eligtas-node"></span>', 14,
            "Active device " + node.node_id, nodePopupHtml(node)).addTo(groups.nodes);
        });
      },

      setResponders(responders) {
        groups.responders.clearLayers();
        responders.forEach(r => {
          iconMarker([r.lat, r.lng],
            '<span class="eligtas-responder"><i class="fa-solid fa-person" aria-hidden="true"></i></span>',
            24, "Responder " + (r.username || ""), responderPopupHtml(r))
            .addTo(groups.responders);
        });
      },

      // Add, move or fade out SOS markers. sosList: the devices that are active now.
      setSos(sosList) {
        const keep = new Set();

        sosList.forEach(sos => {
          keep.add(sos.key);
          const existing = sosMarkers.get(sos.key);

          if (existing && existing.signature === sos.signature) {
            existing.marker.setLatLng([sos.lat, sos.lng]);
            existing.marker.setPopupContent(sosPopupHtml(sos));
            return;
          }

          if (existing) existing.marker.remove();
          const marker = iconMarker([sos.lat, sos.lng], sosElementHtml(sos), 24, sosLabel(sos),
            sosPopupHtml(sos), 1000).addTo(groups.sos);
          sosMarkers.set(sos.key, { marker, signature: sos.signature });
        });

        sosMarkers.forEach((entry, key) => {
          if (keep.has(key)) return;
          sosMarkers.delete(key);
          const element = entry.marker.getElement();
          const dot = element && element.querySelector(".eligtas-sos");
          if (dot) dot.classList.add("fading");
          setTimeout(() => entry.marker.remove(), FADE_MS);
        });
      },

      setHeat(points) {
        heatPoints = points;
        if (heatLayer) heatLayer.setLatLngs(points);
      },

      setRoute(points) {
        routeLayer.clearLayers();
        if (!points || points.length < 2) return;
        L.polyline(points, {
          color: COLORS.route, weight: 5, opacity: 0.85, dashArray: "8 8", interactive: false
        }).addTo(routeLayer);
      },

      setLayerVisible(key, visible) {
        const group = groups[key];

        if (key === "heat") {
          if (!visible) {
            if (heatLayer) map.removeLayer(heatLayer);
            return;
          }
          loadScript(CDN.leafletHeat)
            .then(() => {
              if (!ctx.isLayerOn("heat") || ctx.engine() !== engine) return;
              if (!heatLayer) {
                heatLayer = L.heatLayer(heatPoints, {
                  radius: 28, blur: 22, maxZoom: 19, minOpacity: 0.35
                });
              }
              heatLayer.addTo(map);
            })
            .catch(() => ctx.note("The heatmap library could not be loaded."));
          return;
        }

        if (!group) return;
        if (visible) group.addTo(map); else map.removeLayer(group);
      },

      recenter,
      resize: () => map.invalidateSize(),
      destroy: () => map.remove()
    };

    return Promise.resolve(engine);
  }

  // ------------------------------------------------------------
  // Engine: MapLibre GL (3D) with MapTiler vector tiles
  // ------------------------------------------------------------
  function createMaplibreEngine(canvas, ctx) {
    const key = ctx.config.MAPTILER_KEY;
    if (!key) {
      return Promise.reject(new Error("Add a free MapTiler key in js/config.js to use the 3D map."));
    }

    loadCss(CDN.maplibreCss);

    return loadScript(CDN.maplibreJs).then(() => new Promise((resolve, reject) => {
      const maplibregl = window.maplibregl;

      const toLngLat = box => [[box[0][1], box[0][0]], [box[1][1], box[1][0]]];
      const campusBounds = toLngLat(CAMPUS_BOX);

      let map;
      try {
        map = new maplibregl.Map({
          container: canvas,
          style: "https://api.maptiler.com/maps/streets-v2/style.json?key=" +
            encodeURIComponent(key),
          bounds: campusBounds,
          fitBoundsOptions: { padding: 24 },
          maxBounds: toLngLat(paddedBox(BOUNDS_PADDING.maplibre)),
          minZoom: MIN_ZOOM - 1,
          maxZoom: MAX_ZOOM - 1,
          pitch: 50,
          maxPitch: 70,
          keyboard: true,
          attributionControl: { compact: true }
        });
      } catch (error) {
        reject(error);
        return;
      }

      map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), "top-left");

      // If the 3D map has not finished loading by now, use the 2D map instead
      const giveUp = setTimeout(() => {
        if (ready) return;
        try { map.remove(); } catch (error) { /* already gone */ }
        reject(new Error("The 3D map took too long to load. Showing the 2D map."));
      }, MAPLIBRE_TIMEOUT_MS);

      const sosMarkers = new Map();
      let simpleMarkers = { nodes: [], responders: [], assembly: [] };
      let hoveredId = null;
      let ready = false;
      const pending = [];

      function whenReady(fn) {
        if (ready) fn(); else pending.push(fn);
      }

      // Before the map is ready (bad key, no WebGL, offline): give up so the 2D map is used
      map.on("error", event => {
        if (ready) return;
        console.warn("3D map error:", event.error);
        try { map.remove(); } catch (error) { /* already gone */ }
        reject(new Error("The 3D map could not load (check the MapTiler key). Showing the 2D map."));
      });

      map.on("load", () => {
        // Hide the base map's own text so only campus names are shown
        map.getStyle().layers.forEach(layer => {
          if (layer.type === "symbol") map.setLayoutProperty(layer.id, "visibility", "none");
        });

        const empty = { type: "FeatureCollection", features: [] };

        map.addSource("campus", {
          type: "geojson",
          data: {
            type: "Feature", properties: {},
            geometry: { type: "Polygon", coordinates: [CAMPUS_POLYGON.map(p => [p[1], p[0]])] }
          }
        });
        map.addLayer({
          id: "campus-outline", type: "line", source: "campus",
          paint: { "line-color": "#DC2626", "line-width": 2 }
        });

        map.addSource("evacuation", { type: "geojson", data: empty });
        map.addLayer({
          id: "evacuation-fill", type: "fill", source: "evacuation",
          paint: { "fill-color": COLORS.evacuation, "fill-opacity": 0.25 }
        });
        map.addLayer({
          id: "evacuation-line", type: "line", source: "evacuation",
          paint: { "line-color": COLORS.evacuation, "line-width": 2, "line-dasharray": [3, 2] }
        });

        map.addSource("heat", { type: "geojson", data: empty });
        map.addLayer({
          id: "heat", type: "heatmap", source: "heat",
          layout: { visibility: "none" },
          paint: {
            "heatmap-radius": 30,
            "heatmap-opacity": 0.75,
            "heatmap-color": [
              "interpolate", ["linear"], ["heatmap-density"],
              0, "rgba(0,0,0,0)", 0.2, "#FDE68A", 0.5, "#F97316", 0.8, "#DC2626", 1, "#7F1D1D"
            ]
          }
        });

        map.addSource("buildings", { type: "geojson", data: empty, promoteId: "id" });
        map.addLayer({
          id: "buildings-3d", type: "fill-extrusion", source: "buildings",
          paint: {
            "fill-extrusion-color": [
              "case", ["boolean", ["feature-state", "hover"], false], "#DC2626", "#FCA5A5"
            ],
            "fill-extrusion-height": ["*", ["coalesce", ["get", "levels"], 1], 3.5],
            "fill-extrusion-base": 0,
            "fill-extrusion-opacity": 0.85
          }
        });
        map.addLayer({
          id: "buildings-labels", type: "symbol", source: "buildings",
          minzoom: LABELS_FROM_ZOOM - 1,
          filter: ["all",
            ["to-boolean", ["coalesce", ["get", "name"], ""]],
            ["==", ["get", "id"], ["coalesce", ["get", "building_id"], ["get", "id"]]],
            ["!", ["in", ["coalesce", ["get", "kind"], ""], ["literal", UNLABELED_KINDS]]]],
          layout: {
            "text-field": ["get", "name"],
            "text-font": ["Noto Sans Regular"],
            "text-size": 11,
            "text-max-width": 9
          },
          paint: { "text-color": "#7F1D1D", "text-halo-color": "#fff", "text-halo-width": 1.5 }
        });

        map.addSource("route", { type: "geojson", data: empty });
        map.addLayer({
          id: "route", type: "line", source: "route",
          layout: { "line-cap": "round", "line-join": "round" },
          paint: { "line-color": COLORS.route, "line-width": 5, "line-dasharray": [1.5, 1.5] }
        });

        map.addSource("exits", { type: "geojson", data: empty });
        map.addLayer({
          id: "exits", type: "circle", source: "exits",
          layout: { visibility: "none" },
          paint: {
            "circle-radius": 5, "circle-color": COLORS.exit,
            "circle-stroke-color": "#fff", "circle-stroke-width": 2
          }
        });

        // Hover highlight + popups on buildings
        map.on("mousemove", "buildings-3d", event => {
          const feature = event.features && event.features[0];
          if (!feature) return;
          map.getCanvas().style.cursor = "pointer";
          if (hoveredId !== null && hoveredId !== feature.id) {
            map.setFeatureState({ source: "buildings", id: hoveredId }, { hover: false });
          }
          hoveredId = feature.id;
          map.setFeatureState({ source: "buildings", id: hoveredId }, { hover: true });
        });
        map.on("mouseleave", "buildings-3d", () => {
          map.getCanvas().style.cursor = "";
          if (hoveredId !== null) {
            map.setFeatureState({ source: "buildings", id: hoveredId }, { hover: false });
          }
          hoveredId = null;
        });

        [["buildings-3d", buildingPopupHtml], ["exits", safetyPopupHtml],
         ["evacuation-fill", safetyPopupHtml]].forEach(([layerId, html]) => {
          map.on("click", layerId, event => {
            const feature = event.features && event.features[0];
            if (!feature) return;
            new maplibregl.Popup({ offset: 8 })
              .setLngLat(event.lngLat).setHTML(html(feature.properties || {})).addTo(map);
          });
        });

        clearTimeout(giveUp);
        ready = true;
        pending.splice(0).forEach(fn => fn());
        resolve(engine);
      });

      function htmlMarker(lng, lat, html, label, popupHtml) {
        const element = document.createElement("div");
        element.className = "eligtas-marker";
        element.innerHTML = html;
        element.tabIndex = 0;
        element.setAttribute("role", "button");
        element.setAttribute("aria-label", label);
        const marker = new maplibregl.Marker({ element })
          .setLngLat([lng, lat])
          .setPopup(new maplibregl.Popup({ offset: 14 }).setHTML(popupHtml))
          .addTo(map);
        element.addEventListener("keydown", event => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            marker.togglePopup();
          }
        });
        return marker;
      }

      function replaceMarkers(group, list) {
        simpleMarkers[group].forEach(marker => marker.remove());
        simpleMarkers[group] = ctx.isLayerOn(group) ? list.map(make => make()) : [];
      }

      const data = { nodes: [], responders: [], assembly: [] };

      const engine = {
        name: "maplibre",
        baseNote: () => "",

        setBuildings(collection) {
          whenReady(() => map.getSource("buildings").setData(collection));
        },

        setSafety(collection) {
          whenReady(() => {
            const features = collection.features || [];
            const pick = kind => ({
              type: "FeatureCollection",
              features: features.filter(f => (f.properties || {}).kind === kind)
            });
            map.getSource("exits").setData(pick("exit"));
            map.getSource("evacuation").setData(pick("evacuation_area"));
            data.assembly = pick("assembly_point").features
              .filter(f => f.geometry && f.geometry.type === "Point")
              .map(f => () => htmlMarker(
                f.geometry.coordinates[0], f.geometry.coordinates[1],
                '<span class="eligtas-assembly">A</span>',
                (f.properties || {}).name || "Assembly point", safetyPopupHtml(f.properties || {})
              ));
            replaceMarkers("assembly", data.assembly);
          });
        },

        setNodes(nodes) {
          data.nodes = nodes.map(node => () => htmlMarker(node.lng, node.lat,
            '<span class="eligtas-node"></span>', "Active device " + node.node_id,
            nodePopupHtml(node)));
          whenReady(() => replaceMarkers("nodes", data.nodes));
        },

        setResponders(responders) {
          data.responders = responders.map(r => () => htmlMarker(r.lng, r.lat,
            '<span class="eligtas-responder"><i class="fa-solid fa-person" aria-hidden="true"></i></span>',
            "Responder " + (r.username || ""), responderPopupHtml(r)));
          whenReady(() => replaceMarkers("responders", data.responders));
        },

        setSos(sosList) {
          whenReady(() => {
            const keep = new Set();
            const show = ctx.isLayerOn("sos");

            sosList.forEach(sos => {
              keep.add(sos.key);
              const existing = sosMarkers.get(sos.key);

              if (existing && existing.signature === sos.signature) {
                existing.marker.setLngLat([sos.lng, sos.lat]);
                existing.marker.getPopup().setHTML(sosPopupHtml(sos));
                existing.marker.getElement().style.display = show ? "" : "none";
                return;
              }

              if (existing) existing.marker.remove();
              const marker = htmlMarker(sos.lng, sos.lat, sosElementHtml(sos), sosLabel(sos),
                sosPopupHtml(sos));
              marker.getElement().style.zIndex = "10";
              marker.getElement().style.display = show ? "" : "none";
              sosMarkers.set(sos.key, { marker, signature: sos.signature });
            });

            sosMarkers.forEach((entry, key) => {
              if (keep.has(key)) return;
              sosMarkers.delete(key);
              const dot = entry.marker.getElement().querySelector(".eligtas-sos");
              if (dot) dot.classList.add("fading");
              setTimeout(() => entry.marker.remove(), FADE_MS);
            });
          });
        },

        setRoute(points) {
          whenReady(() => map.getSource("route").setData(
            points && points.length >= 2
              ? {
                type: "Feature", properties: {},
                geometry: { type: "LineString", coordinates: points.map(p => [p[1], p[0]]) }
              }
              : { type: "FeatureCollection", features: [] }
          ));
        },

        setHeat(points) {
          whenReady(() => map.getSource("heat").setData({
            type: "FeatureCollection",
            features: points.map(([lat, lng]) => ({
              type: "Feature", properties: {},
              geometry: { type: "Point", coordinates: [lng, lat] }
            }))
          }));
        },

        setLayerVisible(key, visible) {
          whenReady(() => {
            const value = visible ? "visible" : "none";
            const mapLayers = {
              buildings: ["buildings-3d", "buildings-labels"],
              evacuation: ["evacuation-fill", "evacuation-line"],
              exits: ["exits"],
              heat: ["heat"]
            }[key];

            if (mapLayers) {
              mapLayers.forEach(id => map.setLayoutProperty(id, "visibility", value));
            } else if (key === "sos") {
              sosMarkers.forEach(entry => {
                entry.marker.getElement().style.display = visible ? "" : "none";
              });
            } else if (data[key]) {
              replaceMarkers(key, data[key]);
            }
          });
        },

        recenter(animate) {
          map.fitBounds(campusBounds, { padding: 24, pitch: 50, bearing: 0,
            animate: animate !== false });
        },
        resize: () => map.resize(),
        destroy: () => map.remove()
      };
    }));
  }

  const ENGINES = { leaflet: createLeafletEngine, maplibre: createMaplibreEngine };

  // ------------------------------------------------------------
  // The map controller (same for both engines)
  // ------------------------------------------------------------
  function create(element, options) {
    options = options || {};
    const config = options.config || window.ELIGTAS_CONFIG || {};
    const dataBase = options.dataBase || "data/";
    const onChange = typeof options.onChange === "function" ? options.onChange : () => {};

    if (!window.L) throw new Error("Leaflet must be loaded before js/map.js is used.");
    injectStyles();

    element.classList.add("eligtas-map");
    element.replaceChildren();

    const canvas = document.createElement("div");
    canvas.className = "eligtas-map-canvas";
    canvas.setAttribute("role", "region");
    canvas.setAttribute("aria-label", "USTP CDO campus map");
    element.appendChild(canvas);

    const noteBox = document.createElement("div");
    noteBox.className = "eligtas-map-note";
    noteBox.setAttribute("role", "status");
    element.appendChild(noteBox);

    // Layer on/off state, remembered in this browser
    const layerOn = {};
    let savedLayers = {};
    try { savedLayers = JSON.parse(readStorage(LAYERS_KEY) || "{}"); } catch (e) { savedLayers = {}; }
    LAYERS.forEach(([key, , def]) => {
      layerOn[key] = typeof savedLayers[key] === "boolean" ? savedLayers[key] : def;
    });

    // Everything the map shows, kept here so it can be redrawn after an engine switch
    const state = {
      buildings: null,
      safety: null,
      nodes: [],
      responders: [],
      incidents: [],
      liveMoves: new Map(),    // node_id -> {lat, lng, at, incidentId}
      heat: [],
      route: null
    };

    let engine = null;
    let engineName = null;
    let switching = null;
    let note = "";

    const ctx = {
      config,
      isLayerOn: key => !!layerOn[key],
      engine: () => engine,
      changed: () => { renderNote(); onChange(); },
      note: text => { note = text; ctx.changed(); }
    };

    function renderNote() {
      noteBox.textContent = note;
    }

    // ---- SOS markers: one per device, at its latest known position ----
    function sosList() {
      const byKey = new Map();

      state.incidents.forEach(incident => {
        if (FINAL_STATUSES.includes(incident.status)) return;

        const deviceId = incident.node || incident.node_id || null;
        const key = deviceId ? "node:" + deviceId : "incident:" + incident.id;
        const createdAt = new Date(incident.created_at).getTime() || 0;

        // Newest open alert per device wins
        const current = byKey.get(key);
        if (current && current.createdAtMs >= createdAt) return;

        let lat = incident.latitude;
        let lng = incident.longitude;
        let movedAt = null;

        // The device's own newer position: from the nodes list, then live websocket moves
        const node = deviceId && state.nodes.find(n => n.node_id === deviceId);
        if (node && validCoordinate(node.latitude, node.longitude) &&
            new Date(node.last_update).getTime() >= createdAt) {
          lat = node.latitude;
          lng = node.longitude;
          movedAt = node.last_update;
        }

        const live = deviceId && state.liveMoves.get(deviceId);
        if (live && live.incidentId === incident.id &&
            (!movedAt || new Date(live.at).getTime() >= new Date(movedAt).getTime())) {
          lat = live.lat;
          lng = live.lng;
          movedAt = live.at;
        }

        if (!validCoordinate(lat, lng)) return;

        const type = incident.trigger_type || "Medical";
        byKey.set(key, {
          key,
          createdAtMs: createdAt,
          id: incident.id,
          deviceId,
          type,
          level: Number(incident.level) || 1,
          building: incident.building_name || incident.building || null,
          createdAt: incident.created_at,
          status: incident.status,
          statusLabel: incident.status_label,
          movedAt: movedAt && movedAt !== incident.created_at ? movedAt : null,
          lat: Number(lat),
          lng: Number(lng),
          // A new marker is drawn when the alert itself changes (type, level, incident)
          signature: incident.id + "|" + typeClass(type) + "|" + incident.level
        });
      });

      return Array.from(byKey.values());
    }

    function activeNodes() {
      return state.nodes
        .filter(n => String(n.connection).toLowerCase() === "online" &&
          validCoordinate(n.latitude, n.longitude))
        .map(n => Object.assign({}, n, { lat: Number(n.latitude), lng: Number(n.longitude) }));
    }

    function drawAll() {
      if (!engine) return;
      if (state.buildings) engine.setBuildings(state.buildings);
      if (state.safety) engine.setSafety(state.safety);
      engine.setNodes(activeNodes());
      engine.setResponders(state.responders);
      engine.setSos(sosList());
      engine.setHeat(state.heat);
      engine.setRoute(state.route);
      LAYERS.forEach(([key]) => engine.setLayerVisible(key, layerOn[key]));
    }

    function useEngine(name) {
      if (!ENGINES[name]) name = "leaflet";
      if (switching) return switching;

      const previous = engine;
      const previousName = engineName;
      engine = null;
      if (previous) previous.destroy();
      canvas.replaceChildren();
      canvas.className = "eligtas-map-canvas";

      switching = ENGINES[name](canvas, ctx)
        .then(created => {
          engine = created;
          engineName = name;
          writeStorage(ENGINE_KEY, name);
          note = "";
          drawAll();
        })
        .catch(error => {
          console.warn("Map engine '" + name + "' failed:", error);
          if (name !== "leaflet") {
            canvas.replaceChildren();
            switching = null;
            return useEngine("leaflet").then(() => {
              note = (error && error.message) || "The 3D map could not load. Showing the 2D map.";
              ctx.changed();
            });
          }
          note = "The map could not load.";
          return undefined;
        })
        .finally(() => {
          switching = null;
          updateToolbar();
          ctx.changed();
        });

      if (previousName) updateToolbar();
      return switching;
    }

    // ---- Toolbar: recenter, 2D/3D, layers ----
    const tools = document.createElement("div");
    tools.className = "eligtas-map-tools";

    const row = document.createElement("div");
    row.className = "row";

    function button(html, label) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "eligtas-map-btn";
      b.innerHTML = html;
      b.setAttribute("aria-label", label);
      b.title = label;
      return b;
    }

    const recenterButton = button(
      '<i class="fa-solid fa-crosshairs" aria-hidden="true"></i><span>Recenter</span>',
      "Recenter on campus"
    );
    recenterButton.addEventListener("click", () => engine && engine.recenter());

    const engineButton = button(
      '<i class="fa-solid fa-cube" aria-hidden="true"></i><span>3D</span>', "Show 3D map"
    );
    engineButton.addEventListener("click", () => {
      useEngine(engineName === "maplibre" ? "leaflet" : "maplibre");
    });

    const layersButton = button(
      '<i class="fa-solid fa-layer-group" aria-hidden="true"></i><span>Layers</span>', "Map layers"
    );
    layersButton.setAttribute("aria-expanded", "false");

    const panel = document.createElement("div");
    panel.className = "eligtas-map-panel";
    panel.hidden = true;
    panel.id = "eligtas-map-layers-" + Math.random().toString(36).slice(2, 8);
    layersButton.setAttribute("aria-controls", panel.id);

    const fieldset = document.createElement("fieldset");
    const legend = document.createElement("legend");
    legend.textContent = "Show on map";
    fieldset.appendChild(legend);

    const emptyHints = {};
    LAYERS.forEach(([key, label]) => {
      const wrap = document.createElement("label");
      const input = document.createElement("input");
      input.type = "checkbox";
      input.checked = layerOn[key];
      input.addEventListener("change", () => {
        layerOn[key] = input.checked;
        const saved = {};
        LAYERS.forEach(([k]) => { saved[k] = layerOn[k]; });
        writeStorage(LAYERS_KEY, JSON.stringify(saved));
        if (engine) engine.setLayerVisible(key, input.checked);
      });
      const text = document.createElement("span");
      text.textContent = label;
      const hint = document.createElement("span");
      hint.className = "empty";
      emptyHints[key] = hint;
      text.appendChild(document.createTextNode(" "));
      text.appendChild(hint);
      wrap.append(input, text);
      fieldset.appendChild(wrap);
    });
    panel.appendChild(fieldset);

    const key = document.createElement("div");
    key.className = "eligtas-map-key";
    key.innerHTML =
      '<i style="background:' + COLORS.medical + '"></i><span>Medical SOS</span>' +
      '<i style="background:' + COLORS.earthquake + '"></i><span>Earthquake SOS</span>' +
      '<i style="background:#57534E;box-shadow:0 0 0 4px rgba(87,83,78,.35)"></i>' +
        "<span>Pulsing = Level 2</span>" +
      '<i style="background:' + COLORS.node + '"></i><span>Active device</span>' +
      '<i style="background:' + COLORS.responder + '"></i><span>Responder</span>' +
      '<i style="background:' + COLORS.exit + '"></i><span>Exit / entrance</span>';
    panel.appendChild(key);

    layersButton.addEventListener("click", () => {
      panel.hidden = !panel.hidden;
      layersButton.setAttribute("aria-expanded", String(!panel.hidden));
    });
    panel.addEventListener("keydown", event => {
      if (event.key === "Escape") {
        panel.hidden = true;
        layersButton.setAttribute("aria-expanded", "false");
        layersButton.focus();
      }
    });

    row.append(recenterButton, engineButton, layersButton);
    tools.append(row, panel);
    element.appendChild(tools);

    // Keep map clicks and scrolls from reaching the toolbar's map underneath
    ["click", "dblclick", "mousedown", "touchstart", "wheel", "pointerdown"].forEach(type => {
      tools.addEventListener(type, event => event.stopPropagation());
    });

    function updateToolbar() {
      const hasKey = !!config.MAPTILER_KEY;
      const is3d = engineName === "maplibre";
      engineButton.disabled = !hasKey || !!switching;
      engineButton.setAttribute("aria-pressed", String(is3d));
      engineButton.querySelector("span").textContent = is3d ? "2D" : "3D";
      const label = !hasKey
        ? "3D map needs a free MapTiler key in js/config.js"
        : (is3d ? "Show 2D map" : "Show 3D map");
      engineButton.setAttribute("aria-label", label);
      engineButton.title = label;
    }

    function updateEmptyHints() {
      const features = (state.safety && state.safety.features) || [];
      const count = kind => features.filter(f => (f.properties || {}).kind === kind).length;
      emptyHints.assembly.textContent = count("assembly_point") ? "" : "(none mapped yet)";
      emptyHints.evacuation.textContent = count("evacuation_area") ? "" : "(none mapped yet)";
      emptyHints.exits.textContent = count("exit") ? "" : "(none mapped yet)";
    }

    // ---- Campus data files ----
    function loadJson(file) {
      return fetch(dataBase + file, { cache: "no-cache" }).then(response => {
        if (!response.ok) throw new Error(file + ": HTTP " + response.status);
        return response.json();
      });
    }

    loadJson("campus_buildings.geojson")
      .then(collection => {
        state.buildings = collection;
        if (engine) engine.setBuildings(collection);
        ctx.changed();
      })
      .catch(error => {
        console.warn(error);
        ctx.note("Building outlines could not be loaded.");
      });

    loadJson("campus_safety.geojson")
      .then(collection => {
        state.safety = collection;
        updateEmptyHints();
        if (engine) {
          engine.setSafety(collection);
          ["exits", "assembly", "evacuation"].forEach(k => engine.setLayerVisible(k, layerOn[k]));
        }
      })
      .catch(error => console.warn(error));

    updateEmptyHints();

    window.addEventListener("resize", () => engine && engine.resize());
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden && engine) engine.resize();
    });

    const preferred = readStorage(ENGINE_KEY) === "maplibre" && config.MAPTILER_KEY
      ? "maplibre" : "leaflet";
    useEngine(preferred);
    updateToolbar();

    // ---- Public interface ----
    return {
      setNodes(nodes) {
        state.nodes = Array.isArray(nodes) ? nodes : [];
        if (engine) {
          engine.setNodes(activeNodes());
          engine.setSos(sosList());
        }
        ctx.changed();
      },

      // All incidents (active and past). Active ones get live markers; resolved
      // and false alarms fade out. Past ones with GPS feed the heatmap.
      setIncidents(incidents) {
        state.incidents = Array.isArray(incidents) ? incidents.slice() : [];
        state.heat = state.incidents
          .filter(i => validCoordinate(i.latitude, i.longitude))
          .map(i => [Number(i.latitude), Number(i.longitude), Number(i.level) === 2 ? 1 : 0.6]);
        if (engine) {
          engine.setSos(sosList());
          engine.setHeat(state.heat);
        }
        ctx.changed();
      },

      // A single incident from a websocket "emergency_notification"
      upsertIncident(incident) {
        if (!incident || incident.id === undefined) return;
        const index = state.incidents.findIndex(i => i.id === incident.id);
        if (index >= 0) {
          state.incidents[index] = Object.assign({}, state.incidents[index], incident);
        } else {
          state.incidents.unshift(incident);
        }
        if (engine) engine.setSos(sosList());
        ctx.changed();
      },

      // websocket "device_location": {node_id, incident_id, latitude, longitude, status, at}
      moveDevice(location) {
        if (!location || !location.node_id ||
            !validCoordinate(location.latitude, location.longitude)) return;
        state.liveMoves.set(location.node_id, {
          lat: Number(location.latitude),
          lng: Number(location.longitude),
          at: location.at || new Date().toISOString(),
          incidentId: location.incident_id
        });
        if (engine) engine.setSos(sosList());
      },

      // [{username, latitude, longitude, last_updated}]
      setResponders(responders) {
        state.responders = (Array.isArray(responders) ? responders : [])
          .filter(r => validCoordinate(r.latitude, r.longitude))
          .map(r => Object.assign({}, r, { lat: Number(r.latitude), lng: Number(r.longitude) }));
        if (engine) engine.setResponders(state.responders);
        ctx.changed();
      },

      // A walking route as [[lat, lng], ...] (null or [] removes it)
      setRoute(points) {
        state.route = Array.isArray(points)
          ? points.filter(p => validCoordinate(p[0], p[1])).map(p => [Number(p[0]), Number(p[1])])
          : null;
        if (engine) engine.setRoute(state.route);
      },

      recenter() {
        if (engine) engine.recenter();
      },

      setEngine: useEngine,

      counts() {
        return {
          buildings: state.buildings ? state.buildings.features.length : 0,
          nodes: activeNodes().length,
          sos: sosList().length,
          responders: state.responders.length
        };
      },

      // One line for the text under the map
      summary() {
        const c = this.counts();
        let text = "USTP CDO live map (" + (engineName === "maplibre" ? "3D" : "2D") + "): " +
          c.sos + " active SOS device(s), " + c.nodes + " active node(s), " +
          c.responders + " responder(s), " + c.buildings + " campus building outline(s).";
        const base = engine && engine.baseNote();
        if (base) text += " " + base;
        return text;
      }
    };
  }

  window.EligtasMap = {
    create,
    CAMPUS_POLYGON,
    CAMPUS_BOX
  };
})();
