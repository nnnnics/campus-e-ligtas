// js/role-dashboard.js  (version 13)
// Used by safety-dashboard.html, drrm-dashboard.html and university-dashboard.html.
// Counts, incident table, live notifications and responder GPS for the dashboards.
// The campus map itself is the shared module in js/map.js (EligtasMap).
// While the live connection is up, a list is reloaded only when the server
// says it changed (js/live.js); alerts sound and notify (js/alerts.js).
(() => {
  "use strict";

  // Server addresses come from js/config.js
  const CONFIG = window.ELIGTAS_CONFIG;
  const API_BASE = CONFIG.API_BASE;

  const API = {
    buildings: API_BASE + "/api/buildings/",
    nodes: API_BASE + "/api/nodes/",
    incidents: API_BASE + "/api/incidents/",
    responders: API_BASE + "/api/responder-location/"
  };

  const GPS_UPDATE_MS = 10000;
  // A wearable is announced at least once a minute while it reports
  // (server: device_presence.ANNOUNCE_SECONDS); silent longer -> offline
  const NODE_OFFLINE_MS = 150000;
  const RESPONDER_STALE_MS = 60000;
  const FINAL_STATUSES = ["resolved", "false_alarm"];

  const dashboard = document.body.dataset.dashboard; // safety | drrm | university

  // Statuses that wait for this dashboard's role (count in title and menu)
  const WAITING = {
    safety: ["pending", "verified", "drrm_confirmed"],
    drrm: ["escalated"],
    university: []
  };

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
  // Map (shared module: js/map.js)
  // ------------------------------------------------------------
  let campusMap = null;
  let responderWatchId = null;
  let responderTracking = false;
  let responderStopping = false;
  let responderLocationSaved = false;
  let lastResponderUpdate = 0;
  let responderUpdatePending = false;
  let responderUpdatePromise = null;

  function updateMapMessage() {
    if (campusMap) setText("map-message", campusMap.summary());
  }

  function initializeMap() {
    const element = document.getElementById("campus-map");

    if (!element || !window.L || !window.EligtasMap) {
      showMessage("The map library could not be loaded.");
      return false;
    }

    campusMap = window.EligtasMap.create(element, {
      config: CONFIG,
      onChange: updateMapMessage
    });

    return true;
  }

  // Live responder positions (stale ones are hidden)
  function renderResponders(responders) {
    const now = Date.now();
    const currentUser = localStorage.getItem("username");
    let ownLocationIsLive = false;

    const live = responders.filter(responder => {
      if (!responder.is_tracking || !validCoordinate(responder.latitude, responder.longitude)) {
        return false;
      }

      const updatedAt = new Date(responder.last_updated).getTime();
      if (!Number.isFinite(updatedAt) || now - updatedAt > RESPONDER_STALE_MS) return false;

      if (responder.username === currentUser) ownLocationIsLive = true;
      return true;
    });

    campusMap.setResponders(live);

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
    if (window.EligtasDemo && window.EligtasDemo.enabled()) {
      return { ok: true, status: 200, items: window.EligtasDemo.items(url) };
    }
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

  // ------------------------------------------------------------
  // Wearables: the list from the server, kept current by "node_seen"
  // ------------------------------------------------------------
  let nodeList = [];

  function isOnline(node) {
    return String(node.connection).toLowerCase() === "online";
  }

  function showNodes() {
    setText("node-count", nodeList.length);
    setText("online-count", nodeList.filter(isOnline).length);
    campusMap.setNodes(nodeList);
  }

  function nodeSeen(seen) {
    if (!seen || !seen.node_id) return;
    const node = nodeList.find(n => n.node_id === seen.node_id);
    if (!node) return;   // a new wearable: its "nodes changed" message reloads the list
    node.connection = "online";
    node.last_update = seen.last_update;
    if (validCoordinate(seen.latitude, seen.longitude)) {
      node.latitude = seen.latitude;
      node.longitude = seen.longitude;
    }
    showNodes();
    updateMapMessage();
  }

  // No announcement for a while: the wearable stopped reporting
  function expireNodes() {
    const limit = Date.now() - NODE_OFFLINE_MS;
    let changed = false;
    nodeList.forEach(node => {
      const seen = new Date(node.last_update).getTime();
      if (isOnline(node) && Number.isFinite(seen) && seen < limit) {
        node.connection = "offline";
        changed = true;
      }
    });
    if (changed) {
      showNodes();
      updateMapMessage();
    }
  }

  // ------------------------------------------------------------
  // Loading: everything, or only the lists that changed
  // ------------------------------------------------------------
  const ALL_PARTS = ["buildings", "nodes", "incidents", "responders"];
  let loading = null;
  let queued = new Set();

  async function loadDashboard(parts) {
    (parts || ALL_PARTS).forEach(part => queued.add(part));
    if (loading) return loading;   // the running load picks up the queue next

    loading = (async () => {
      while (queued.size > 0) {
        const wanted = [...queued];
        queued = new Set();
        await loadParts(wanted);
      }
    })();

    try {
      await loading;
    } finally {
      loading = null;
    }
  }

  async function loadParts(wanted) {
    const results = {};
    await Promise.all(wanted.map(async part => {
      results[part] = await fetchList(API[part]);
    }));
    const { buildings, nodes, incidents, responders } = results;

    const failed = [];

    if (buildings) {
      if (buildings.ok) setText("building-count", buildings.items.length);
      else failed.push("buildings");
    }

    if (nodes) {
      if (nodes.ok) {
        nodeList = nodes.items;
        showNodes();
      } else {
        failed.push("nodes");
      }
    }

    if (incidents) {
      if (incidents.ok) {
        updateCounts(incidents.items);
        renderIncidentTable(incidents.items);
        campusMap.setIncidents(incidents.items);
        window.EligtasAlerts.setCount(
          incidents.items.filter(i => WAITING[dashboard].includes(i.status)).length
        );
      } else {
        failed.push("incidents");
      }
    }

    if (responders) {
      if (responders.ok) renderResponders(responders.items);
      else failed.push("personnel locations");
    }

    updateMapMessage();

    const allUnreachable = Object.values(results).every(part => part.status === 0);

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
  // Live updates (js/live.js reconnects by itself)
  // ------------------------------------------------------------
  let changedParts = new Set();
  const loadChanged = window.EligtasLive.debounce(() => {
    const parts = [...changedParts];
    changedParts = new Set();
    loadDashboard(parts);
  }, 800);

  function onLiveMessage(message) {
    if (message.type === "emergency_notification") {
      const emergency = message.emergency || {};
      showAlert(emergency);
      window.EligtasAlerts.alert(emergency);

      // Show the SOS marker right away; the incident list reloads after
      campusMap.upsertIncident({
        id: emergency.id,
        node: emergency.node_id,
        building_name: emergency.building,
        trigger_type: emergency.trigger_type,
        level: emergency.level,
        latitude: emergency.latitude,
        longitude: emergency.longitude,
        status: emergency.status,
        created_at: emergency.created_at
      });
      changedParts.add("incidents");
      loadChanged();
    } else if (message.type === "data_changed") {
      if (ALL_PARTS.includes(message.kind)) {
        changedParts.add(message.kind);
        loadChanged();
      }
    } else if (message.type === "node_seen") {
      nodeSeen(message.node);
    } else if (message.type === "device_location") {
      // A device with an open alert moved: move its marker
      campusMap.moveDevice(message.location);
    }
  }

  // ------------------------------------------------------------
  // Start
  // ------------------------------------------------------------
  function start() {
    updateClock();
    setInterval(updateClock, 1000);
    initializeGpsControl();
    window.addEventListener("eligtas-demo-refresh", () => loadDashboard());
    if (window.EligtasDemo && window.EligtasDemo.enabled()) {
      updateGpsControl("Demo mode: live GPS sharing is disabled.");
    }

    const roleBadge = document.getElementById("role-badge");
    if (roleBadge) window.EligtasAlerts.mount(roleBadge.closest("header > div:last-child"));

    if (!initializeMap()) return;

    loadDashboard();

    const live = window.EligtasLive.connect({ onMessage: onLiveMessage });
    window.EligtasLive.autoRefresh(() => loadDashboard(), live);
    setInterval(expireNodes, 15000);
  }

  whenAuthReady(start);
})();
