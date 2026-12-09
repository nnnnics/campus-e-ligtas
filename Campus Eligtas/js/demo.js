// Clearly labeled, local-only sample data for dashboard demonstrations.
(() => {
  "use strict";

  const STORAGE_KEY = "eligtas-demo-mode";
  const WORKFLOW_KEY = "eligtas-demo-workflow";
  const REFRESH_MS = 8000;
  const featureEnabled = !window.ELIGTAS_CONFIG || window.ELIGTAS_CONFIG.DEMO_MODE_ENABLED !== false;
  const enabled = () => featureEnabled && localStorage.getItem(STORAGE_KEY) === "on";
  const now = () => Date.now();
  const stamp = secondsAgo => new Date(now() - secondsAgo * 1000).toISOString();

  function items(path) {
    const key = String(path).split("?")[0].replace(/\/+$/, "").split("/").pop();
    const tick = Math.floor(now() / REFRESH_MS);
    const drift = (tick % 7) * 0.000015;
    const positions = [
      [8.4857 + drift, 124.6567], [8.4860, 124.6562 + drift],
      [8.4854 - drift, 124.6564], [8.4859, 124.6570 - drift]
    ];
    const buildings = [
      { id: 9001, name: "Demo Location A", code: "DEMO-A", latitude: 8.4857, longitude: 124.6567 },
      { id: 9002, name: "Demo Location B", code: "DEMO-B", latitude: 8.4860, longitude: 124.6562 },
      { id: 9003, name: "Demo Location C", code: "DEMO-C", latitude: 8.4854, longitude: 124.6564 }
    ];
    const nodes = positions.map((point, index) => ({
      node_id: "DEMO-00" + (index + 1),
      student_name: "Demo Student " + String.fromCharCode(65 + index),
      student_number: "DEMO-2026-00" + (index + 1),
      connection: index === 3 && tick % 4 === 0 ? "offline" : "online",
      status: index === 3 ? "maintenance" : (index === 2 ? "monitoring" : "normal"),
      latitude: index === tick % 4 ? point[0] : null,
      longitude: index === tick % 4 ? point[1] : null,
      last_update: stamp(index === 3 ? 170 : 5 + index * 8)
    }));
    const statuses = ["pending", "verified", "escalated", "dispatched", "resolved"];
    const phase = Math.floor(tick / 4);
    const incidents = statuses.map((status, index) => {
      const place = buildings[index % buildings.length];
      const point = positions[index % positions.length];
      const level = index === 2 || index === 4 ? 2 : 1;
      status = level === 2 ? "escalated" : statuses[(index + phase) % statuses.length];
      return {
        id: 9001 + index,
        node: "DEMO-00" + (index + 1),
        node_id: "DEMO-00" + (index + 1),
        trigger_type: index === 2 ? "Earthquake" : "Medical",
        level,
        status,
        status_label: ({ pending: "Pending Verification", verified: "Verified", escalated: "Escalated to DRRM", drrm_confirmed: "Confirmed by DRRM", dispatched: "Personnel Dispatched", resolved: "Resolved" })[status],
        building: place,
        building_name: place.name,
        latitude: point[0],
        longitude: point[1],
        created_at: stamp((index + 1) * (90 + tick % 20)),
        escalated_at: level === 2 ? stamp(180) : null,
        dispatched_at: status === "dispatched" || status === "resolved" ? stamp(240) : null,
        resolved_at: status === "resolved" ? stamp(30) : null,
        student_name: "Demo Student " + String.fromCharCode(65 + index),
        year_section: "Demo Section",
        guardian_name: "Demo Guardian",
        guardian_number: "09000000000",
        assigned_to_name: index > 1 ? "Demo Responder" : null,
        assigned_to: index > 1 ? 9003 : null,
        response_unit: "DEMO ONLY",
        logs: []
      };
    });
    const responders = [
      { username: "demo.responder", latitude: positions[(tick >> 1) % 4][0], longitude: positions[(tick >> 1) % 4][1], is_tracking: true, last_updated: stamp(2) },
      { username: "demo.responder2", latitude: positions[(tick >> 2) % 4][0], longitude: positions[(tick >> 2) % 4][1], is_tracking: true, last_updated: stamp(4) }
    ];
    const users = [
      { id: 9001, username: "demo.safety", first_name: "Demo", last_name: "Safety", role: "safety_admin", status: "active", student_number: "", created_at: stamp(3600) },
      { id: 9002, username: "demo.drrm", first_name: "Demo", last_name: "DRRM", role: "drrm_admin", status: "active", student_number: "", created_at: stamp(7200) },
      { id: 9003, username: "demo.responder", first_name: "Demo", last_name: "Responder", role: "responder", status: "active", student_number: "", created_at: stamp(10800) },
      { id: 9004, username: "demo.student", first_name: "Demo", last_name: "Student", role: "student", status: "active", student_number: "DEMO-2026-001", created_at: stamp(14400) }
    ];
    const audit = incidents.slice(0, 3).map((incident, index) => ({
      id: 9001 + index,
      incident: incident.trigger_type + " Level " + incident.level,
      incident_id: incident.id,
      action: ["Alert received", "Alert verified", "Escalated to DRRM"][index],
      performed_by: ["demo.device", "demo.safety", "demo.safety"][index],
      remarks: "Synthetic demonstration record",
      created_at: incident.created_at
    }));

    let workflow = {};
    try { workflow = JSON.parse(localStorage.getItem(WORKFLOW_KEY) || "{}"); } catch (error) { workflow = {}; }
    const displayedIncidents = incidents.map(incident => {
      const changes = workflow[incident.id];
      if (!changes) return incident;
      const merged = Object.assign({}, incident, changes);
      merged.status_label = ({ pending: "Pending Verification", verified: "Verified", escalated: "Escalated to DRRM", drrm_confirmed: "Confirmed by DRRM", dispatched: "Personnel Dispatched", resolved: "Resolved", false_alarm: "False Alarm" })[merged.status];
      return merged;
    });

    if (key === "buildings") return buildings;
    if (key === "nodes") return nodes;
    if (key === "incidents") {
      const role = window.Eligtas && window.Eligtas.role;
      if (role === "drrm_admin") return displayedIncidents.filter(incident => incident.level === 2 && incident.escalated_at);
      if (role === "responder") return displayedIncidents.filter(incident => incident.assigned_to === 9003);
      if (role === "student") return displayedIncidents.filter(incident => incident.node === "DEMO-001");
      return displayedIncidents;
    }
    if (key === "responders" || key === "responder-location") return responders;
    if (key === "users") return users;
    if (key === "audit-log") return audit;
    return [];
  }

  function transition(path, body) {
    const match = String(path).match(/\/incidents\/(\d+)\/([a-z-]+)\//);
    if (!match) return { message: "Demo action completed." };
    const id = Number(match[1]);
    const action = match[2];
    const statusByAction = {
      confirm: "verified", reject: "false_alarm", escalate: "escalated",
      "drrm-confirm": "drrm_confirmed", dispatch: "dispatched", resolve: "resolved"
    };
    const status = statusByAction[action];
    if (!status) return { message: "Demo action completed." };

    let workflow = {};
    try { workflow = JSON.parse(localStorage.getItem(WORKFLOW_KEY) || "{}"); } catch (error) { workflow = {}; }
    const prior = items("incidents").find(incident => incident.id === id) || {};
    const changes = Object.assign({}, workflow[id], { status });
    if (action === "escalate") changes.escalated_at = new Date().toISOString();
    if (action === "dispatch") {
      changes.assigned_to = 9003;
      changes.assigned_to_name = "Demo Responder";
      changes.response_unit = (body && body.response_unit) || "DEMO ONLY";
      changes.dispatched_at = new Date().toISOString();
    }
    if (action === "resolve") changes.resolved_at = new Date().toISOString();
    changes.logs = (prior.logs || []).concat([{
      id: Date.now(), action: "Demo: " + status.replace(/_/g, " "),
      remarks: "Synthetic demonstration action", created_at: new Date().toISOString()
    }]);
    workflow[id] = changes;
    localStorage.setItem(WORKFLOW_KEY, JSON.stringify(workflow));
    return { message: "Demo action saved in this browser only." };
  }

  function renderControl() {
    if (!featureEnabled) return;
    if (document.getElementById("eligtas-demo-control")) return;
    const panel = document.createElement("aside");
    panel.id = "eligtas-demo-control";
    panel.style.cssText = "position:fixed;right:16px;bottom:16px;z-index:10000;display:flex;align-items:center;gap:12px;padding:10px 12px;border:1px solid #f59e0b;border-radius:12px;background:#fffbeb;box-shadow:0 8px 24px #0002;font:13px Inter,Arial,sans-serif;color:#78350f";
    const label = document.createElement("span");
    label.id = "eligtas-demo-label";
    const button = document.createElement("button");
    button.type = "button";
    button.style.cssText = "border:0;border-radius:8px;padding:7px 10px;background:#92400e;color:white;font-weight:700;cursor:pointer";
    button.addEventListener("click", () => {
      if (enabled()) {
        localStorage.setItem(STORAGE_KEY, "off");
        localStorage.removeItem(WORKFLOW_KEY);
      } else {
        localStorage.setItem(STORAGE_KEY, "on");
      }
      window.location.reload();
    });
    panel.append(label, button);
    document.body.appendChild(panel);
    updateControl();
  }

  function updateControl() {
    const label = document.getElementById("eligtas-demo-label");
    const button = document.querySelector("#eligtas-demo-control button");
    if (!label || !button) return;
    label.textContent = enabled() ? "DEMO MODE · synthetic data" : "Live data";
    button.textContent = enabled() ? "Exit demo" : "Start demo";
    document.querySelectorAll("#gps-toggle, #start-gps-tracking").forEach(control => {
      control.disabled = enabled();
      if (enabled()) control.title = "Live GPS sharing is disabled in demo mode.";
    });
  }

  document.addEventListener("DOMContentLoaded", renderControl);
  window.addEventListener("storage", updateControl);
  if (featureEnabled && enabled()) {
    setInterval(() => window.dispatchEvent(new Event("eligtas-demo-refresh")), REFRESH_MS);
  }

  window.EligtasDemo = {
    enabled,
    items,
    transition,
    me: () => ({ username: "demo.student", role: "student", student_number: "DEMO-2026-001", devices: [{ node_id: "DEMO-001", connection: "online" }] })
  };
})();
