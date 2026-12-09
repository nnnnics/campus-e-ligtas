// js/student-dashboard.js — Student: their own alerts and safety information.
// A student only receives alerts from the wearable registered with their
// student number (the API and the websocket both filter this on the server).
(() => {
  "use strict";

  const U = window.EligtasUtil;
  const REFRESH_MS = 30000;          // only while the live connection is down

  // Steps shown in the progress tracker of an alert
  const STEPS = {
    1: [["pending", "Received"], ["verified", "Verified"], ["dispatched", "Help on the way"],
        ["resolved", "Resolved"]],
    2: [["pending", "Received"], ["verified", "Verified"], ["escalated", "Sent to DRRM"],
        ["drrm_confirmed", "DRRM confirmed"], ["dispatched", "Help on the way"],
        ["resolved", "Resolved"]]
  };

  let campusMap = null;

  function progress(incident) {
    const list = U.el("ol", "flex flex-wrap gap-x-2 gap-y-1 text-xs");
    list.setAttribute("aria-label", "Progress");

    if (incident.status === "false_alarm") {
      list.append(
        U.el("li", "px-2 py-1 rounded-full bg-stone-200 text-stone-800 font-semibold", "Received"),
        U.el("li", "px-2 py-1 rounded-full bg-stone-700 text-white font-semibold",
          "Closed as a false alarm")
      );
      return list;
    }

    const steps = STEPS[incident.level] || STEPS[1];
    const reached = steps.findIndex(([status]) => status === incident.status);
    steps.forEach(([, label], index) => {
      const done = index <= reached;
      const item = U.el("li",
        "px-2 py-1 rounded-full font-semibold " +
        (index === reached ? "bg-brand-red text-white"
          : done ? "bg-red-100 text-red-900" : "bg-stone-100 text-stone-500"),
        label);
      if (index === reached) item.setAttribute("aria-current", "step");
      list.appendChild(item);
    });
    return list;
  }

  function timeline(incident) {
    const logs = Array.isArray(incident.logs) ? incident.logs : [];
    const list = U.el("ol", "border-l-2 border-red-200 pl-4 space-y-2 text-sm");
    logs.forEach(log => {
      const item = U.el("li", "relative");
      item.append(
        U.el("span", "absolute -left-[23px] top-1.5 w-3 h-3 rounded-full bg-brand-red border-2 border-white"),
        U.el("strong", "block text-stone-800", log.action),
        U.el("span", "text-xs text-stone-500", U.formatDate(log.created_at))
      );
      list.appendChild(item);
    });
    return list;
  }

  function card(incident) {
    const quake = String(incident.trigger_type).toLowerCase() === "earthquake";
    const box = U.el("article", "bg-white border border-brand-beige-border rounded-xl shadow-sm p-5 space-y-3");
    box.setAttribute("aria-label", "Alert " + incident.id);

    const top = U.el("div", "flex flex-wrap items-center gap-2");
    top.append(
      U.el("span", "text-xs font-bold px-2.5 py-1 rounded-full border " +
        (quake ? "bg-orange-50 text-orange-800 border-orange-300"
               : "bg-red-50 text-red-800 border-red-300"),
        (incident.trigger_type || "Alert") + " - Level " + incident.level),
      U.el("span", "text-sm font-semibold text-stone-800", U.statusLabel(incident)),
      U.el("span", "text-xs text-stone-500 ml-auto", U.formatDate(incident.created_at))
    );

    box.append(
      top,
      U.el("p", "text-sm text-stone-600",
        "Location: " + (incident.building_name || "outside the registered buildings") +
        (incident.assigned_to_name && U.isOpen(incident)
          ? ". Responder: " + incident.assigned_to_name + "." : ".")),
      progress(incident)
    );

    const details = U.el("details", "text-sm");
    details.open = U.isOpen(incident);
    details.appendChild(U.el("summary", "cursor-pointer font-semibold text-stone-700 mb-2",
      "What happened so far"));
    details.appendChild(timeline(incident));
    box.appendChild(details);
    return box;
  }

  async function loadMe() {
    if (window.EligtasDemo && window.EligtasDemo.enabled()) {
      const me = window.EligtasDemo.me();
      document.getElementById("link-notice").hidden = true;
      U.setText("device-line", "Your wearable: DEMO-001 (online)");
      return;
    }
    try {
      const response = await window.Eligtas.authFetch(U.api("accounts/me/"));
      if (!response.ok) return;
      const me = await response.json();
      const notice = document.getElementById("link-notice");
      const devices = me.devices || [];

      if (!me.student_number) {
        notice.textContent = "Your account is not linked to a wearable yet. Ask the USTP Admin " +
          "to add your student number to your account so your alerts appear here.";
        notice.hidden = false;
      } else if (devices.length === 0) {
        notice.textContent = "No wearable is registered with your student number (" +
          me.student_number + ") yet. Ask the USTP Admin to register your device.";
        notice.hidden = false;
      } else {
        notice.hidden = true;
      }

      U.setText("device-line", devices.length
        ? "Your wearable: " + devices.map(d =>
          d.node_id + " (" + (String(d.connection).toLowerCase() === "online" ? "online" : "offline") + ")"
        ).join(", ")
        : "");
    } catch (error) {
      // The alert list below still loads
    }
  }

  async function loadAlerts() {
    const result = await U.fetchList("incidents/");
    const list = document.getElementById("alert-list");

    if (!result.ok) {
      U.setText("page-message", result.status === 0
        ? "Could not reach the server. It may be waking up. Retrying automatically..."
        : "Could not load your alerts (error " + result.status + ").");
      return;
    }
    U.setText("page-message", "");

    const visibleIncidents = window.EligtasDemo && window.EligtasDemo.enabled()
      ? result.items.filter(incident => incident.node === "DEMO-001")
      : result.items;
    list.replaceChildren();
    if (visibleIncidents.length === 0) {
      list.appendChild(U.el("p",
        "text-sm text-stone-500 bg-white border border-brand-beige-border rounded-xl p-5",
        "You have not sent any alerts. If you press the SOS button, its progress shows here."));
    }
    visibleIncidents.slice(0, 20).forEach(incident => list.appendChild(card(incident)));

    campusMap.setIncidents(visibleIncidents.filter(U.isOpen));
  }

  function renderContacts() {
    const contacts = window.ELIGTAS_CONFIG.EMERGENCY_CONTACTS || [];
    const list = document.getElementById("contact-list");
    contacts.forEach(contact => {
      if (!contact || !contact.number) return;
      const item = U.el("li", "", (contact.label || "Emergency") + ": ");
      const link = U.el("a", "font-semibold text-brand-red underline", contact.number);
      link.href = "tel:" + String(contact.number).replace(/[^\d+]/g, "");
      item.appendChild(link);
      list.appendChild(item);
    });
  }

  function start() {
    U.startClock();
    renderContacts();

    campusMap = window.EligtasMap.create(document.getElementById("campus-map"), {
      onChange: () => U.setText("map-message", campusMap ? campusMap.summary() : "")
    });

    const live = window.EligtasLive.connect({
      onState: connected => U.setText("live-state", connected ? "Live" : "Reconnecting..."),
      onMessage: message => {
        if (message.type === "emergency_notification") {
          const text = (message.emergency && message.emergency.message) || "Your alert was updated.";
          // Show the update after the reload, which clears old messages
          loadAlerts().then(() => U.setText("page-message", text));
        }
      }
    });

    loadMe();
    loadAlerts();
    window.addEventListener("eligtas-demo-refresh", () => {
      loadMe();
      loadAlerts();
    });
    // Updates on your alerts arrive live; poll only while disconnected
    window.EligtasLive.autoRefresh(loadAlerts, live, { fastMs: REFRESH_MS });
  }

  start();
})();
