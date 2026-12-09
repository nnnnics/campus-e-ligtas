// js/responder-dashboard.js — Security Team (responder): assigned incidents and directions.
// A responder only receives the incidents the Safety Office assigned to them
// (the API and the websocket both filter this on the server).
(() => {
  "use strict";

  const U = window.EligtasUtil;
  const REFRESH_MS = 20000;          // only while the live connection is down
  const GPS_SEND_MS = 10000;          // send my position at most this often
  const ROUTE_REFRESH_MS = 30000;     // ask for a new walking route at most this often
  const ROUTE_MOVE_M = 15;            // ...or when I or the device moved this far
  // Most paths inside the campus are not on OpenStreetMap, so the router may send
  // people around by the streets. If its route is this many times longer than the
  // straight line, show the straight line instead.
  const DETOUR_FACTOR = 2;

  // Free walking routes from OpenStreetMap data (FOSSGIS). Falls back to a straight line.
  const ROUTER = "https://routing.openstreetmap.de/routed-foot/route/v1/driving/";

  let campusMap = null;
  let incidents = [];
  let selectedId = null;
  const deviceMoves = new Map();      // incident id -> {lat, lng}

  let me = null;                      // {lat, lng, at}
  let watchId = null;
  let lastSent = 0;
  let sending = false;

  let lastRoute = { key: "", at: 0, from: null, to: null };
  let routeInfo = "";

  // ---------------------------------------------------------------
  // Geometry helpers
  // ---------------------------------------------------------------
  function distanceM(a, b) {
    const R = 6371000;
    const p1 = a.lat * Math.PI / 180;
    const p2 = b.lat * Math.PI / 180;
    const dp = p2 - p1;
    const dl = (b.lng - a.lng) * Math.PI / 180;
    const h = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  }

  function compass(a, b) {
    const y = Math.sin((b.lng - a.lng) * Math.PI / 180) * Math.cos(b.lat * Math.PI / 180);
    const x = Math.cos(a.lat * Math.PI / 180) * Math.sin(b.lat * Math.PI / 180) -
      Math.sin(a.lat * Math.PI / 180) * Math.cos(b.lat * Math.PI / 180) *
      Math.cos((b.lng - a.lng) * Math.PI / 180);
    const deg = (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
    return ["north", "northeast", "east", "southeast", "south", "southwest", "west", "northwest"][
      Math.round(deg / 45) % 8];
  }

  function metersText(m) {
    return m < 1000 ? Math.round(m) + " m" : (m / 1000).toFixed(1) + " km";
  }

  // Where the SOS device is now: its latest live position, else the alert's GPS
  function targetOf(incident) {
    const moved = deviceMoves.get(incident.id);
    if (moved) return moved;
    const lat = Number(incident.latitude);
    const lng = Number(incident.longitude);
    if (incident.latitude === null || incident.longitude === null ||
        !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
    return { lat, lng };
  }

  function osmDirectionsUrl(target) {
    const to = target.lat.toFixed(6) + "%2C" + target.lng.toFixed(6);
    const from = me ? me.lat.toFixed(6) + "%2C" + me.lng.toFixed(6) : "";
    return "https://www.openstreetmap.org/directions?engine=fossgis_osrm_foot&route=" +
      from + "%3B" + to;
  }

  // ---------------------------------------------------------------
  // Route
  // ---------------------------------------------------------------
  async function updateRoute(force) {
    const incident = incidents.find(i => i.id === selectedId && U.isOpen(i));
    const target = incident && targetOf(incident);

    if (!incident || !target) {
      campusMap.setRoute(null);
      routeInfo = incident ? "This alert has no GPS position." : "";
      renderList();
      return;
    }

    if (!me) {
      campusMap.setRoute(null);
      routeInfo = "Share your location to see the route.";
      renderList();
      return;
    }

    const key = incident.id + "";
    const moved = lastRoute.from && lastRoute.to &&
      (distanceM(lastRoute.from, me) > ROUTE_MOVE_M || distanceM(lastRoute.to, target) > ROUTE_MOVE_M);
    if (!force && key === lastRoute.key && !moved && Date.now() - lastRoute.at < ROUTE_REFRESH_MS) {
      return;
    }
    lastRoute = { key, at: Date.now(), from: { ...me }, to: { ...target } };

    const straight = distanceM(me, target);
    if (window.EligtasDemo && window.EligtasDemo.enabled()) {
      campusMap.setRoute([[me.lat, me.lng], [target.lat, target.lng]]);
      routeInfo = "Demo route: " + metersText(straight) + " straight-line distance.";
      renderList();
      return;
    }
    try {
      const url = ROUTER + me.lng + "," + me.lat + ";" + target.lng + "," + target.lat +
        "?overview=full&geometries=geojson";
      const response = await fetch(url);
      if (!response.ok) throw new Error("HTTP " + response.status);
      const data = await response.json();
      const route = data.routes && data.routes[0];
      if (!route) throw new Error("no route");

      if (route.distance > straight * DETOUR_FACTOR) {
        campusMap.setRoute([[me.lat, me.lng], [target.lat, target.lng]]);
        routeInfo = "The SOS is " + metersText(straight) + " " + compass(me, target) +
          " of you in a straight line. The mapped walking route is " +
          metersText(route.distance) + " because most campus paths are not on the map: " +
          "take the shortest safe way across campus.";
      } else {
        const points = route.geometry.coordinates.map(([lng, lat]) => [lat, lng]);
        // The router snaps to paths: join the ends to the real positions
        campusMap.setRoute([[me.lat, me.lng], ...points, [target.lat, target.lng]]);
        const minutes = Math.max(1, Math.round(route.duration / 60));
        routeInfo = "Walking route: " + metersText(route.distance) + ", about " + minutes +
          " min. The SOS is " + compass(me, target) + " of you.";
      }
    } catch (error) {
      campusMap.setRoute([[me.lat, me.lng], [target.lat, target.lng]]);
      routeInfo = "Straight-line distance: " + metersText(straight) + ", " +
        compass(me, target) + " of you (walking route unavailable).";
    }
    renderList();
  }

  // ---------------------------------------------------------------
  // Assigned incident cards
  // ---------------------------------------------------------------
  function chip(text, classes) {
    return U.el("span", "text-xs font-bold px-2.5 py-1 rounded-full border " + classes, text);
  }

  function field(parent, label, value) {
    const row = U.el("div", "flex gap-2");
    row.append(U.el("dt", "font-semibold text-stone-600 min-w-[90px]", label));
    const dd = U.el("dd", "text-stone-800");
    if (value instanceof Node) dd.appendChild(value); else dd.textContent = value || "-";
    row.appendChild(dd);
    parent.appendChild(row);
  }

  function telLink(number) {
    if (!number) return "-";
    const a = U.el("a", "text-brand-red font-semibold underline", number);
    a.href = "tel:" + String(number).replace(/[^\d+]/g, "");
    return a;
  }

  function card(incident) {
    const quake = String(incident.trigger_type).toLowerCase() === "earthquake";
    const selected = incident.id === selectedId;
    const box = U.el("article",
      "bg-white border rounded-xl shadow-sm p-5 space-y-3 " +
      (selected ? "border-blue-600 ring-2 ring-blue-200" : "border-brand-beige-border"));
    box.setAttribute("aria-label", "Incident " + incident.id);

    const top = U.el("div", "flex flex-wrap items-center gap-2");
    top.append(
      chip((incident.trigger_type || "Incident") + " - Level " + incident.level,
        quake ? "bg-orange-50 text-orange-800 border-orange-300"
              : "bg-red-50 text-red-800 border-red-300"),
      chip(U.statusLabel(incident), "bg-sky-50 text-sky-800 border-sky-200"),
      U.el("span", "text-xs text-stone-500 ml-auto", "#" + incident.id)
    );

    const details = U.el("dl", "text-sm space-y-1");
    field(details, "Building", incident.building_name || "Outside registered buildings");
    field(details, "Reported", U.formatDate(incident.created_at));
    field(details, "Dispatched", U.formatDate(incident.dispatched_at) +
      (incident.dispatched_by_name ? " by " + incident.dispatched_by_name : ""));
    if (incident.response_unit) field(details, "Note", incident.response_unit);
    field(details, "Student", [incident.student_name, incident.year_section].filter(Boolean).join(", "));
    field(details, "Guardian", incident.guardian_name);
    field(details, "Guardian no.", telLink(incident.guardian_number));

    box.append(top, details);

    const target = targetOf(incident);
    const actions = U.el("div", "flex flex-wrap gap-2 pt-1");

    const show = U.el("button",
      "inline-flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-semibold text-white " +
      "bg-blue-700 hover:bg-blue-800 focus:outline-none focus-visible:ring-4 focus-visible:ring-blue-300",
      selected ? "Route shown on map" : "Show route");
    show.type = "button";
    show.setAttribute("aria-pressed", String(selected));
    show.disabled = !target;
    show.addEventListener("click", () => {
      selectedId = incident.id;
      lastRoute.key = "";
      renderList();
      updateRoute(true);
      document.getElementById("campus-map").scrollIntoView({ behavior: "smooth", block: "center" });
    });
    actions.appendChild(show);

    if (target) {
      const link = U.el("a",
        "inline-flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-semibold border " +
        "border-stone-300 text-stone-800 hover:bg-stone-50 focus:outline-none focus-visible:ring-4 focus-visible:ring-blue-300",
        "Turn-by-turn directions");
      link.href = osmDirectionsUrl(target);
      link.target = "_blank";
      link.rel = "noopener";
      actions.appendChild(link);
    }
    box.appendChild(actions);

    if (selected && routeInfo) {
      box.appendChild(U.el("p", "text-sm text-blue-800 bg-blue-50 rounded-lg px-3 py-2", routeInfo));
    }
    return box;
  }

  function renderList() {
    const list = document.getElementById("assigned-list");
    const open = incidents.filter(U.isOpen);
    list.replaceChildren();

    if (open.length === 0) {
      list.appendChild(U.el("p", "text-sm text-stone-500 bg-white border border-brand-beige-border rounded-xl p-5",
        "No incidents are assigned to you right now. New assignments appear here automatically."));
    } else {
      open.forEach(incident => list.appendChild(card(incident)));
    }

    const done = document.getElementById("done-list");
    done.replaceChildren();
    const finished = incidents.filter(i => !U.isOpen(i)).slice(0, 20);
    if (finished.length === 0) {
      done.appendChild(U.el("p", "text-stone-500", "None yet."));
    }
    finished.forEach(incident => {
      done.appendChild(U.el("p", "",
        "#" + incident.id + " " + (incident.trigger_type || "Incident") + " L" + incident.level +
        " - " + (incident.building_name || "outside buildings") + " - " + U.statusLabel(incident) +
        " (" + U.formatDate(incident.resolved_at || incident.created_at) + ")"));
    });
  }

  // ---------------------------------------------------------------
  // Loading
  // ---------------------------------------------------------------
  async function load() {
    const result = await U.fetchList("incidents/");
    if (!result.ok) {
      U.setText("page-message", result.status === 0
        ? "Could not reach the server. It may be waking up. Retrying automatically..."
        : "Could not load your assignments (error " + result.status + ").");
      return;
    }
    U.setText("page-message", "");

    const before = new Set(incidents.filter(U.isOpen).map(i => i.id));
    incidents = result.items;
    const open = incidents.filter(U.isOpen);

    // Pick the newest assignment automatically
    if (!open.some(i => i.id === selectedId)) {
      selectedId = open.length ? open[0].id : null;
      lastRoute.key = "";
    }
    const added = open.filter(i => !before.has(i.id));
    if (before.size > 0 && added.length) {
      U.setText("page-message", "New assignment: incident #" + added[0].id + ".");
    }

    campusMap.setIncidents(open);
    renderList();
    updateRoute(false);
  }

  // ---------------------------------------------------------------
  // My location
  // ---------------------------------------------------------------
  function gpsUi(on, message) {
    const button = document.getElementById("gps-toggle");
    button.setAttribute("aria-pressed", String(on));
    button.querySelector("span").textContent = on ? "Stop sharing" : "Start sharing";
    U.setText("gps-status", message);
  }

  async function sendPosition(body) {
    const response = await window.Eligtas.authFetch(U.api("responder-location/"), {
      method: "POST", body: JSON.stringify(body)
    });
    if (!response.ok) throw new Error("The server could not save your location.");
  }

  function showMe() {
    campusMap.setResponders(me ? [{
      username: localStorage.getItem("username") || "You",
      latitude: me.lat, longitude: me.lng, last_updated: me.at
    }] : []);
  }

  function startGps() {
    if (!navigator.geolocation) {
      gpsUi(false, "This browser cannot share its location.");
      return;
    }
    gpsUi(true, "Waiting for your location...");

    watchId = navigator.geolocation.watchPosition(
      position => {
        me = {
          lat: position.coords.latitude,
          lng: position.coords.longitude,
          at: new Date().toISOString()
        };
        showMe();
        updateRoute(false);

        if (sending || Date.now() - lastSent < GPS_SEND_MS) return;
        sending = true;
        lastSent = Date.now();
        sendPosition({ latitude: me.lat, longitude: me.lng })
          .then(() => gpsUi(true, "Sharing your location with the Safety Office."))
          .catch(error => gpsUi(true, "Location on, but not sent: " + error.message))
          .finally(() => { sending = false; });
      },
      error => {
        stopGps("Location sharing stopped: " + error.message);
      },
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 }
    );
  }

  function stopGps(message) {
    if (watchId !== null) navigator.geolocation.clearWatch(watchId);
    watchId = null;
    me = null;
    showMe();
    campusMap.setRoute(null);
    routeInfo = "Share your location to see the route.";
    renderList();
    gpsUi(false, message || "Location sharing is off.");
    sendPosition({ is_tracking: false }).catch(() => {});
  }

  // ---------------------------------------------------------------
  // Start
  // ---------------------------------------------------------------
  function start() {
    U.startClock();

    campusMap = window.EligtasMap.create(document.getElementById("campus-map"), {
      onChange: () => U.setText("map-message", campusMap ? campusMap.summary() : "")
    });

    document.getElementById("gps-toggle").addEventListener("click", () => {
      if (watchId === null) startGps(); else stopGps();
    });
    window.addEventListener("eligtas-demo-refresh", load);
    if (window.EligtasDemo && window.EligtasDemo.enabled()) {
      const gpsButton = document.getElementById("gps-toggle");
      gpsButton.disabled = true;
      me = { lat: 8.4857, lng: 124.6567, at: new Date().toISOString() };
      showMe();
      gpsUi(false, "Demo location shown; live GPS sharing is disabled.");
    }
    window.Eligtas.onLogout(() => { if (watchId !== null) stopGps(); });

    const live = window.EligtasLive.connect({
      onState: connected => U.setText("live-state", connected ? "Live" : "Reconnecting..."),
      onMessage: message => {
        if (message.type === "emergency_notification") {
          load();
        } else if (message.type === "device_location") {
          const location = message.location || {};
          campusMap.moveDevice(location);
          if (location.incident_id !== undefined) {
            deviceMoves.set(location.incident_id, {
              lat: Number(location.latitude), lng: Number(location.longitude)
            });
            if (location.incident_id === selectedId) updateRoute(false);
          }
        }
      }
    });

    load();
    // Assignments and status changes arrive live; poll only while disconnected
    window.EligtasLive.autoRefresh(load, live, { fastMs: REFRESH_MS });
  }

  start();
})();
