// js/auth.js  (version 2)
// Shared by every page after login: checks the role, keeps the login alive
// (renews the access token), builds the sidebar and handles logout.
// This is a UI guard only. The Django API enforces the same rules.
(() => {
  "use strict";

  // Server address comes from js/config.js (load it before this file)
  const API_BASE = window.ELIGTAS_CONFIG.API_BASE;
  const REFRESH_URL = API_BASE + "/api/accounts/token/refresh/";

  const HOME = {
    main_admin: "admin-dashboard.html",
    safety_admin: "safety-dashboard.html",
    drrm_admin: "drrm-dashboard.html",
    university_admin: "university-dashboard.html",
    responder: "responder-dashboard.html",
    student: "student-dashboard.html"
  };

  const LABEL = {
    main_admin: "Main Admin",
    safety_admin: "Safety Office Admin",
    drrm_admin: "DRRM Team",
    university_admin: "USTP Admin",
    responder: "Security Team",
    student: "Student"
  };

  // Which roles may open which page
  const PAGE_ROLES = {
    "safety-dashboard.html": ["safety_admin"],
    "drrm-dashboard.html": ["drrm_admin"],
    "university-dashboard.html": ["university_admin"],
    "admin-dashboard.html": ["main_admin"],
    "responder-dashboard.html": ["responder"],
    "student-dashboard.html": ["student"],
    "verification.html": ["safety_admin", "drrm_admin"],
    "buildings.html": ["safety_admin", "university_admin", "main_admin"],
    "reports.html": ["safety_admin", "drrm_admin", "university_admin", "main_admin"],
    "users.html": ["university_admin", "main_admin"],
    "settings.html": ["university_admin", "main_admin"]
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
    ],
    main_admin: [
      ["admin-dashboard.html", "Admin Dashboard", "fa-chart-line"],
      ["users.html", "User Accounts", "fa-users"],
      ["buildings.html", "Buildings & Nodes", "fa-building"],
      ["reports.html", "Incident Reports", "fa-file-lines"],
      ["settings.html", "Settings", "fa-gear"]
    ],
    responder: [
      ["responder-dashboard.html", "My Assignments", "fa-person-running"]
    ],
    student: [
      ["student-dashboard.html", "My Safety", "fa-shield-heart"]
    ]
  };

  const KEYS = ["accessToken", "refreshToken", "userRole", "username"];

  // ---------- session helpers ----------
  function getToken() {
    return localStorage.getItem("accessToken");
  }

  function clearSession() {
    KEYS.forEach(key => localStorage.removeItem(key));
  }

  const logoutHooks = [];

  function logout() {
    logoutHooks.forEach(fn => {
      try { fn(); } catch (e) { /* ignore */ }
    });
    clearSession();
    window.location.replace("index.html");
  }

  function tokenExpiry(token) {
    try {
      const payload = JSON.parse(
        atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))
      );
      return payload.exp ? payload.exp * 1000 : Infinity;
    } catch (e) {
      return 0;
    }
  }

  function isExpired(token, marginSeconds = 0) {
    return !token || tokenExpiry(token) - marginSeconds * 1000 <= Date.now();
  }

  // ---------- guard (runs before the page does anything) ----------
  const role = localStorage.getItem("userRole");
  const page = window.location.pathname.split("/").pop() || "index.html";

  const hasLogin =
    !isExpired(getToken()) ||
    !isExpired(localStorage.getItem("refreshToken"));

  if (!role || !HOME[role] || !hasLogin) {
    clearSession();
    window.location.replace("index.html");
    return;
  }

  const allowed = PAGE_ROLES[page];
  if (allowed && !allowed.includes(role)) {
    window.location.replace(HOME[role]);
    return;
  }

  // ---------- renew the access token ----------
  // Returns "ok", "denied" (refresh token rejected) or "error" (server unreachable)
  let refreshing = null;

  async function doRefresh() {
    const refresh = localStorage.getItem("refreshToken");
    if (!refresh || isExpired(refresh)) return "denied";

    try {
      const res = await fetch(REFRESH_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refresh })
      });

      if (res.status === 400 || res.status === 401) return "denied";
      if (!res.ok) return "error";

      const data = await res.json();
      if (!data.access) return "error";

      localStorage.setItem("accessToken", data.access);
      if (data.refresh) localStorage.setItem("refreshToken", data.refresh);
      return "ok";
    } catch (e) {
      return "error"; // server asleep or no internet: do NOT log out
    }
  }

  function refreshAccess() {
    if (!refreshing) {
      refreshing = doRefresh().finally(() => { refreshing = null; });
    }
    return refreshing;
  }

  function keepSessionAlive() {
    if (!isExpired(getToken(), 120)) return;

    refreshAccess().then(outcome => {
      if (outcome === "denied") logout();
    });
  }

  setInterval(keepSessionAlive, 60000);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) keepSessionAlive();
  });
  keepSessionAlive();

  // ---------- sidebar ----------
  function renderSidebar() {
    const nav = document.getElementById("sidebar-nav");
    if (!nav) return;

    const active = "flex items-center gap-3 px-4 py-3 text-sm font-semibold text-brand-red bg-brand-red-light/80 border-l-4 border-brand-red rounded-r-lg shadow-sm";
    const idle = "flex items-center gap-3 px-4 py-3 text-sm font-medium text-stone-700 hover:bg-white hover:text-brand-red rounded-lg transition";

    nav.replaceChildren();

    NAV[role].forEach(([file, text, icon]) => {
      const link = document.createElement("a");
      link.href = file;
      link.className = file === page ? active : idle;
      if (file === page) link.setAttribute("aria-current", "page");

      const i = document.createElement("i");
      i.className =
        "fa-solid " + icon + " w-5 text-center" +
        (file === page ? "" : " text-stone-400");

      link.append(i, document.createTextNode(" " + text));
      nav.appendChild(link);
    });
  }

  function init() {
    renderSidebar();

    const badge = document.getElementById("role-badge");
    if (badge) badge.textContent = LABEL[role];

    const userName = document.getElementById("user-name");
    if (userName) userName.textContent = localStorage.getItem("username") || "";

    document.querySelectorAll("[data-logout]").forEach(button =>
      button.addEventListener("click", logout)
    );
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }

  // ---------- helpers for the pages ----------
  window.Eligtas = {
    role,

    // Always the newest token
    get token() {
      return getToken();
    },

    logout,

    // Run a function just before logout (for example: stop GPS sharing)
    onLogout(fn) {
      logoutHooks.push(fn);
    },

    // Returns a valid token, renewing it first if needed (for WebSocket)
    async ensureToken() {
      if (isExpired(getToken(), 30)) {
        const outcome = await refreshAccess();
        if (outcome === "denied") logout();
      }
      return getToken();
    },

    // fetch() with the login token. Renews the token once if the server says 401.
    async authFetch(url, options = {}) {
      const send = () =>
        fetch(url, {
          ...options,
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
            ...(options.headers || {}),
            Authorization: "Bearer " + getToken()
          }
        });

      let res = await send();

      if (res.status === 401) {
        const outcome = await refreshAccess();

        if (outcome === "ok") {
          res = await send();
          if (res.status === 401) logout();
        } else if (outcome === "denied") {
          logout();
        }
        // "error": the server could not be reached, keep the user logged in
      }

      return res;
    }
  };
})();