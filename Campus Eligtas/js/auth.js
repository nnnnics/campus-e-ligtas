// js/auth.js  -  load on verification, buildings, reports, users, settings.
// Replaces js/app.js. UI guard only: the Django API enforces the same rules.
(() => {
  "use strict";

  const HOME = {
    safety_admin: "safety-dashboard.html",
    drrm_admin: "drrm-dashboard.html",
    university_admin: "university-dashboard.html"
  };

  const LABEL = {
    safety_admin: "Safety Office Admin",
    drrm_admin: "DRRM Team",
    university_admin: "USTP Admin"
  };

  // Which roles may open which shared page
  const PAGE_ROLES = {
    "verification.html": ["safety_admin", "drrm_admin"],
    "buildings.html": ["safety_admin", "university_admin"],
    "reports.html": ["safety_admin", "drrm_admin", "university_admin"],
    "users.html": ["university_admin"],
    "settings.html": ["university_admin"]
  };

  // Sidebar per role: [file, label, icon]
  const NAV = {
    safety_admin: [
      ["safety-dashboard.html", "Dashboard", "fa-chart-line"],
      ["verification.html", "Verify Incidents", "fa-circle-check"],
      ["buildings.html", "Buildings & Nodes", "fa-building"],
      ["reports.html", "Safety Reports", "fa-file-lines"]
    ],
    drrm_admin: [
      ["drrm-dashboard.html", "Dashboard", "fa-chart-line"],
      ["verification.html", "Level 2 Escalations", "fa-circle-check"],
      ["reports.html", "Incident Reports", "fa-file-lines"]
    ],
    university_admin: [
      ["university-dashboard.html", "Campus Overview", "fa-chart-line"],
      ["buildings.html", "Buildings & Nodes", "fa-building"],
      ["reports.html", "Incident Reports", "fa-file-lines"],
      ["users.html", "User Accounts", "fa-users"],
      ["settings.html", "Settings", "fa-gear"]
    ]
  };

  const KEYS = ["accessToken", "refreshToken", "userRole", "username"];

  function clearSession() {
    KEYS.forEach(k => localStorage.removeItem(k));
  }

  function logout() {
    clearSession();
    window.location.replace("index.html");
  }

  function tokenExpired(token) {
    try {
      const payload = JSON.parse(
        atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))
      );
      return payload.exp ? payload.exp * 1000 < Date.now() : false;
    } catch (e) {
      return true;
    }
  }

  const token = localStorage.getItem("accessToken");
  const role = localStorage.getItem("userRole");
  const page = window.location.pathname.split("/").pop() || "index.html";

  // 1. Must be logged in with a valid, known role
  if (!token || !role || !HOME[role] || tokenExpired(token)) {
    clearSession();
    window.location.replace("index.html");
    return;
  }

  // 2. Role must be allowed on this page
  const allowed = PAGE_ROLES[page];
  if (allowed && !allowed.includes(role)) {
    window.location.replace(HOME[role]);
    return;
  }

  // 3. Build the sidebar for this role
  function renderSidebar() {
    const nav = document.getElementById("sidebar-nav");
    if (!nav) return;

    const active = "flex items-center gap-3 px-4 py-3 text-sm font-semibold text-brand-red bg-brand-red-light/80 border-l-4 border-brand-red rounded-r-lg shadow-sm";
    const idle = "flex items-center gap-3 px-4 py-3 text-sm font-medium text-stone-700 hover:bg-white hover:text-brand-red rounded-lg transition";

    nav.replaceChildren();
    NAV[role].forEach(([file, text, icon]) => {
      const a = document.createElement("a");
      a.href = file;
      a.className = file === page ? active : idle;

      const i = document.createElement("i");
      i.className = "fa-solid " + icon + " w-5 text-center" + (file === page ? "" : " text-stone-400");

      a.append(i, document.createTextNode(" " + text));
      nav.appendChild(a);
    });
  }

  function init() {
    renderSidebar();

    const badge = document.getElementById("role-badge");
    if (badge) badge.textContent = LABEL[role];

    document.querySelectorAll("[data-logout]").forEach(btn =>
      btn.addEventListener("click", logout)
    );
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }

  // Helper for pages: fetch with token, auto-logout on 401
  window.Eligtas = {
    role,
    token,
    logout,
    async authFetch(url, options = {}) {
      const res = await fetch(url, {
        ...options,
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          ...(options.headers || {}),
          Authorization: "Bearer " + token
        }
      });
      if (res.status === 401) logout();
      return res;
    }
  };
})();