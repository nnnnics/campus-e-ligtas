// js/admin-dashboard.js — Main admin: accounts, wearable devices and the audit log.
(() => {
  "use strict";

  const U = window.EligtasUtil;
  const REFRESH_MS = 30000;          // only while the live connection is down

  const ROLE_LABEL = {
    main_admin: "Main Admin",
    safety_admin: "Safety Office Admin",
    university_admin: "USTP Admin",
    drrm_admin: "DRRM Team",
    responder: "Security Team (responder)",
    student: "Student"
  };

  let users = [];
  let auditLog = [];

  function statusChip(text, good) {
    return U.el("span",
      "inline-block text-xs font-semibold px-2 py-0.5 rounded-full border " +
      (good ? "bg-emerald-50 text-emerald-800 border-emerald-200"
            : "bg-stone-100 text-stone-700 border-stone-300"),
      text);
  }

  function renderUsers() {
    const role = document.getElementById("user-role-filter").value;
    const rows = users
      .filter(user => !role || user.role === role)
      .map(user => [
        user.username,
        [user.first_name, user.last_name].filter(Boolean).join(" ") || "-",
        ROLE_LABEL[user.role] || user.role,
        statusChip(user.status === "active" ? "Active" : "Inactive", user.status === "active"),
        user.student_number || "-",
        U.formatDate(user.created_at)
      ]);
    U.fillTable(document.getElementById("user-rows"), rows, 6, "No accounts found.");
  }

  function fillRoleFilter() {
    const select = document.getElementById("user-role-filter");
    if (select.options.length > 1) return;
    Object.entries(ROLE_LABEL).forEach(([value, label]) => {
      const option = U.el("option", "", label);
      option.value = value;
      select.appendChild(option);
    });
  }

  function renderDevices(nodes) {
    const rows = nodes.map(node => {
      const online = String(node.connection).toLowerCase() === "online";
      return [
        node.node_id,
        node.student_name || "Unassigned",
        node.student_number || "-",
        statusChip(online ? "Online" : "Offline", online),
        node.status ? node.status.charAt(0).toUpperCase() + node.status.slice(1) : "-",
        U.formatDate(node.last_update)
      ];
    });
    U.fillTable(document.getElementById("device-rows"), rows, 6, "No devices registered.");
  }

  function renderAudit() {
    const query = document.getElementById("audit-search").value.trim().toLowerCase();
    const rows = auditLog
      .filter(entry => !query || [
        entry.action, entry.performed_by, entry.remarks, entry.incident, "#" + entry.incident_id
      ].join(" ").toLowerCase().includes(query))
      .map(entry => [
        U.formatDate(entry.created_at),
        "#" + entry.incident_id + " " + entry.incident,
        entry.action,
        entry.performed_by || "System",
        entry.remarks || "-"
      ]);
    U.fillTable(document.getElementById("audit-rows"), rows, 5,
      query ? "No actions match your search." : "No actions recorded yet.");
  }

  async function load() {
    const [userList, nodeList, incidentList, auditList] = await Promise.all([
      U.fetchList("users/"),
      U.fetchList("nodes/"),
      U.fetchList("incidents/"),
      U.fetchList("audit-log/")
    ]);

    const failed = [];

    if (userList.ok) {
      users = userList.items;
      U.setText("stat-users", users.filter(u => u.status === "active").length);
      renderUsers();
    } else failed.push("accounts");

    if (nodeList.ok) {
      const online = nodeList.items.filter(n => String(n.connection).toLowerCase() === "online");
      U.setText("stat-online", online.length + " / " + nodeList.items.length);
      renderDevices(nodeList.items);
    } else failed.push("devices");

    if (incidentList.ok) {
      U.setText("stat-open", incidentList.items.filter(U.isOpen).length);
    } else failed.push("incidents");

    if (auditList.ok) {
      auditLog = auditList.items;
      U.setText("stat-logs", auditLog.length);
      renderAudit();
    } else failed.push("audit log");

    U.setText("page-message", failed.length
      ? "Could not load: " + failed.join(", ") + ". Retrying automatically..."
      : "");
  }

  function start() {
    U.startClock();
    fillRoleFilter();

    const link = document.getElementById("django-admin-link");
    link.href = window.ELIGTAS_CONFIG.API_BASE + "/admin/";

    document.getElementById("user-role-filter").addEventListener("change", renderUsers);
    document.getElementById("audit-search").addEventListener("input", renderAudit);
    window.addEventListener("eligtas-demo-refresh", load);

    load();

    // Reload when the server says accounts, devices or incidents changed
    const reloadSoon = window.EligtasLive.debounce(load, 1000);
    const live = window.EligtasLive.connect({
      onMessage: message => { if (message.type === "data_changed") reloadSoon(); }
    });
    window.EligtasLive.autoRefresh(load, live, { fastMs: REFRESH_MS });
  }

  start();
})();
