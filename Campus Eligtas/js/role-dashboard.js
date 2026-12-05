// js/role-dashboard.js  (version 4)
// Used by safety-dashboard.html, drrm-dashboard.html and university-dashboard.html.
// Every part of the dashboard loads on its own, so one failing request
// can no longer blank the whole page. The map shows only the USTP campus.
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
  const STALE_MS = 120000;       // hide personnel not updated for 2 minutes
  const FINAL_STATUSES = ["resolved", "false_alarm"];

  // ---- USTP Cagayan de Oro campus area [latitude, longitude] ----
  // The map shows exactly this area and nothing outside it.
  // Edit these corners to match the real campus.
  // Tip: add ?pick=1 to the page address, then right-click a corner of the
  // campus on the map to read its coordinates.
  const CAMPUS_POLYGON = [
    [8.4872, 124.6550],
    [8.4872, 124.6580],
    [8.4842, 124.6580],
    [8.4842, 124.6550]
  ];

  // Widest the map is allowed to be on screen (pixels)
  const MAP_MAX_WIDTH = 680;

  const dashboard = document.body.dataset.dashboard; // safety | drrm | university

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

  function toast(message) {
    const node = document.createElement("div");
    node.textContent = message;
    node.style.cssText =
      "position:fixed;top:16px;right:16px;z-index:9999;max-width:360px;" +
      "background:#DC2626;color:#fff;font:600 14px Inter,sans-serif;" +
      "padding:12px 16px;border-radius:10px;box-shadow:0 8px 24px rgba(0,0,0,.2)";
    document.body.appendChild(node);
    setTimeout(() => node.remove(), 6000);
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
  let campusBounds = null;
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
      // permanent building name labels
      ".eligtas-label{background:#fff;border:1px solid #991B1B;border-radius:4px;" +
      "color:#7F1D1D;font:600 11px Inter,sans-serif;padding:1px 6px;box-shadow:none}" +
      ".eligtas-label:before{display:none}";
    document.head.appendChild(style);
  }

  // Frame the campus exactly: no zooming out, no moving away from it
  function fitCampus() {
    if (!map) return;

    map.setMinZoom(0);
    map.invalidateSize();
    map.fitBounds(campusBounds, { animate: false });
    map.setMinZoom(map.getZoom());
  }

  function initializeMap() {
    const element = document.getElementById("campus-map");

    if (!element || !window.L) {
      showMessage("The map library could not be loaded.");
      return false;
    }

    campusBounds = L.latLngBounds(CAMPUS_POLYGON);

    // Give the map frame the same shape as the campus
    const midLat = (campusBounds.getNorth() + campusBounds.getSouth()) / 2;
    const widthM =
      (campusBounds.getEast() - campusBounds.getWest()) *
      111320 * Math.cos(midLat * Math.PI / 180);
    const heightM =
      (campusBounds.getNorth() - campusBounds.getSouth()) * 110574;

    element.style.width = "100%";
    element.style.maxWidth = MAP_MAX_WIDTH + "px";
    element.style.height = "auto";
    element.style.aspectRatio = widthM.toFixed(1) + " / " + heightM.toFixed(1);
    element.style.margin = "0 auto";

    map = L.map(element, {
      maxZoom: 19,
      zoomSnap: 0.25,
      zoomDelta: 0.5,
      maxBounds: campusBounds,
      maxBoundsViscosity: 1.0
    });

    fitCampus();
    window.addEventListener("resize", fitCampus);

    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution:
        '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
    }).addTo(map);

    // Helper for setting the exact boundary: open the page with ?pick=1
    // and right-click the map to read the coordinates.
    if (/[?&]pick=1/.test(window.location.search)) {
      map.on("contextmenu", event => {
        L.popup()
          .setLatLng(event.latlng)
          .setContent(event.latlng.lat.toFixed(6) + ", " + event.latlng.lng.toFixed(6))
          .openOn(map);
      });
    }

    ["buildings", "nodes", "incidents", "responders"].forEach(name => {
      layers[name] = L.layerGroup().addTo(map);
    });

    return true;
  }

  function updateMapMessage() {
    const element = document.getElementById("map-message");
    if (!element) return;

    const total = layerPoints.buildings.length + layerPoints.nodes.length;

    element.textContent = total > 0 || layerPoints.incidents.length > 0
      ? "Showing " + layerPoints.buildings.length + " building(s), " +
        layerPoints.nodes.length + " node(s) and " +
        layerPoints.incidents.length + " active emergency location(s)."
      : "No valid building or node coordinates found in the database.";
  }

  // Buildings: pin with a permanent name label
  function renderBuildings(buildings) {
    layers.buildings.clearLayers();
    const points = [];

    buildings.forEach(building => {
      if (!validCoordinate(building.latitude, building.longitude)) return;

      const point = [Number(building.latitude), Number(building.longitude)];
      const name = building.name || "Building";

      L.marker(point)
        .bindPopup(
          "<strong>" + escapeHtml(name) + "</strong><br>" +
          "<span>Campus building</span>"
        )
        .bindTooltip(escapeHtml(name), {
          permanent: true,
          direction: "right",
          className: "eligtas-label"
        })
        .addTo(layers.buildings);

      points.push(point);
    });

    layerPoints.buildings = points;
  }

  function renderNodes(nodes) {
    layers.nodes.clearLayers();
    const points = [];

    nodes.forEach(node => {
      if (!validCoordinate(node.latitude, node.longitude)) return;

      const point = [Number(node.latitude), Number(node.longitude)];

      L.circleMarker(point, {
        radius: 8,
        color: "#991B1B",
        weight: 2,
        fillColor: "#DC2626",
        fillOpacity: 0.9
      })
        .bindPopup(
          "<strong>Node " + escapeHtml(node.node_id || "") + "</strong><br>" +
          "Building: " + escapeHtml(node.building_name || "Unknown") + "<br>" +
          "Connection: " + escapeHtml(node.connection || "Unknown") + "<br>" +
          "Status: " + escapeHtml(node.status || "Unknown") + "<br>" +
          "Last update: " + escapeHtml(formatDate(node.last_update))
        )
        .addTo(layers.nodes);

      points.push(point);
    });

    layerPoints.nodes = points;
  }

  // Active emergencies: pulsing red marker (darker for Level 2)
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

      L.marker(point, { icon })
        .bindPopup(
          "<strong>Emergency #" + escapeHtml(incident.id) + "</strong><br>" +
          escapeHtml(incident.trigger_type || "Incident") +
          " (Level " + escapeHtml(incident.level) + ")<br>" +
          "Building: " + escapeHtml(incident.building_name || "Unknown") + "<br>" +
          "Status: " + escapeHtml(incident.status_label || incident.status) + "<br>" +
          escapeHtml(formatDate(incident.created_at))
        )
        .addTo(layers.incidents);

      points.push(point);
    });

    layerPoints.incidents = points;
  }

  // Safety Office personnel: green circle, only when recently updated
  function renderResponders(locations) {
    layers.responders.clearLayers();

    locations.forEach(person => {
      if (!person.is_tracking) return;
      if (!validCoordinate(person.latitude, person.longitude)) return;

      const updated = new Date(person.last_updated).getTime();
      if (!Number.isFinite(updated) || Date.now() - updated > STALE_MS) return;

      L.circleMarker([Number(person.latitude), Number(person.longitude)], {
        radius: 9,
        color: "#065F46",
        weight: 3,
        fillColor: "#10B981",
        fillOpacity: 0.9
      })
        .bindPopup(
          "<strong>Safety Office: " + escapeHtml(person.username) + "</strong><br>" +
          "Last updated: " + escapeHtml(formatDate(person.last_updated))
        )
        .addTo(layers.responders);
    });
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
        incident.building_name || "-",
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

  // ------------------------------------------------------------
  // Safety Office live GPS tracking
  // ------------------------------------------------------------
  let watchId = null;
  let heartbeat = null;
  let lastPosition = null;
  let lastSent = 0;

  function stopRemote() {
    // Works even while the page is closing
    try {
      fetch(API.responders, {
        method: "POST",
        keepalive: true,
        headers: {
          Authorization: "Bearer " + window.Eligtas.token,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ is_tracking: false })
      });
    } catch (error) {
      /* nothing else to do */
    }
  }

  function setupGPSTracking() {
    const button = document.getElementById("start-gps-tracking");
    const status = document.getElementById("gps-status");

    if (!button || !status) return;

    const startHtml = '<i class="fa-solid fa-location-dot"></i> Start GPS Tracking';
    const stopHtml = '<i class="fa-solid fa-stop-circle"></i> Stop GPS Tracking';

    async function sendLocation() {
      if (!lastPosition) return;

      lastSent = Date.now();

      try {
        const response = await window.Eligtas.authFetch(API.responders, {
          method: "POST",
          body: JSON.stringify({
            latitude: lastPosition.latitude,
            longitude: lastPosition.longitude
          })
        });

        if (!response.ok) throw new Error("rejected");

        status.textContent =
          "GPS tracking is active. Last update: " +
          new Date().toLocaleTimeString("en-PH", { timeZone: "Asia/Manila" });
      } catch (error) {
        status.textContent = "GPS is on, but the location could not be sent. Retrying...";
      }
    }

    function stopLocal() {
      if (watchId !== null) navigator.geolocation.clearWatch(watchId);
      watchId = null;

      if (heartbeat !== null) clearInterval(heartbeat);
      heartbeat = null;

      lastPosition = null;
      button.innerHTML = startHtml;
      status.textContent = "GPS tracking is currently off.";
    }

    button.addEventListener("click", () => {
      // Stop
      if (watchId !== null) {
        stopLocal();
        stopRemote();
        setTimeout(loadDashboard, 800);
        return;
      }

      // Start
      if (!navigator.geolocation) {
        status.textContent = "GPS is not supported by this browser.";
        return;
      }

      status.textContent = "Waiting for GPS permission...";

      watchId = navigator.geolocation.watchPosition(
        position => {
          lastPosition = {
            latitude: position.coords.latitude,
            longitude: position.coords.longitude
          };

          // Do not flood the server: at most one update every 5 seconds
          if (Date.now() - lastSent >= 5000) sendLocation();
        },
        error => {
          status.textContent = "GPS error: " + error.message;
          stopLocal();
        },
        { enableHighAccuracy: true, maximumAge: 5000, timeout: 15000 }
      );

      // Keeps the marker alive when the person stands still
      heartbeat = setInterval(sendLocation, 30000);

      button.innerHTML = stopHtml;
      status.textContent = "GPS tracking is starting...";
    });

    // Stop sharing when the person logs out or leaves the page
    window.Eligtas.onLogout(() => {
      if (watchId !== null) stopRemote();
    });

    window.addEventListener("pagehide", () => {
      if (watchId !== null) stopRemote();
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
          toast(message.emergency.message || "New emergency update.");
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

    setupGPSTracking();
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