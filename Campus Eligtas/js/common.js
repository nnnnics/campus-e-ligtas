// js/common.js — small helpers shared by the dashboard pages.
// Load after js/config.js and js/auth.js.
(() => {
  "use strict";

  const API_BASE = window.ELIGTAS_CONFIG.API_BASE;

  const STATUS_LABEL = {
    pending: "Pending verification",
    verified: "Verified",
    escalated: "Escalated to DRRM",
    drrm_confirmed: "Confirmed by DRRM",
    dispatched: "Personnel dispatched",
    resolved: "Resolved",
    false_alarm: "False alarm"
  };

  const FINAL_STATUSES = ["resolved", "false_alarm"];

  function api(path) {
    return API_BASE + "/api/" + path.replace(/^\/+/, "");
  }

  function asArray(data) {
    if (Array.isArray(data)) return data;
    if (data && Array.isArray(data.results)) return data.results;
    return [];
  }

  // GET a list from the API: { ok, status, items }
  async function fetchList(path) {
    if (window.EligtasDemo && window.EligtasDemo.enabled()) {
      return { ok: true, status: 200, items: window.EligtasDemo.items(path) };
    }
    try {
      const response = await window.Eligtas.authFetch(api(path));
      if (!response.ok) return { ok: false, status: response.status, items: [] };
      return { ok: true, status: 200, items: asArray(await response.json()) };
    } catch (error) {
      return { ok: false, status: 0, items: [] };
    }
  }

  function formatDate(value) {
    if (!value) return "-";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "-";
    return new Intl.DateTimeFormat("en-PH", {
      timeZone: "Asia/Manila", dateStyle: "medium", timeStyle: "short"
    }).format(date);
  }

  // el("td", "px-4 py-3", "text") — text is always set as text, never HTML
  function el(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined && text !== null) element.textContent = String(text);
    return element;
  }

  function setText(id, value) {
    const element = document.getElementById(id);
    if (element) element.textContent = value;
  }

  function statusLabel(incident) {
    return incident.status_label || STATUS_LABEL[incident.status] || incident.status || "-";
  }

  function isOpen(incident) {
    return !FINAL_STATUSES.includes(incident.status);
  }

  // Philippine time clock in #live-time / #live-date, if the page has them
  function startClock() {
    function tick() {
      const now = new Date();
      setText("live-time", new Intl.DateTimeFormat("en-PH", {
        timeZone: "Asia/Manila", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: true
      }).format(now));
      setText("live-date", new Intl.DateTimeFormat("en-PH", {
        timeZone: "Asia/Manila", weekday: "long", year: "numeric", month: "long", day: "numeric"
      }).format(now));
    }
    tick();
    setInterval(tick, 1000);
  }

  // Fill a <tbody> with rows of plain text cells, or one "empty" row
  function fillTable(body, rows, columns, emptyText) {
    body.replaceChildren();
    if (rows.length === 0) {
      const row = el("tr");
      const cell = el("td", "px-5 py-4 text-stone-500", emptyText);
      cell.colSpan = columns;
      row.appendChild(cell);
      body.appendChild(row);
      return;
    }
    rows.forEach(values => {
      const row = el("tr");
      values.forEach(value => {
        if (value instanceof Node) {
          const cell = el("td", "px-5 py-3");
          cell.appendChild(value);
          row.appendChild(cell);
        } else {
          row.appendChild(el("td", "px-5 py-3", value === null || value === undefined ? "-" : value));
        }
      });
      body.appendChild(row);
    });
  }

  window.EligtasUtil = {
    api, asArray, fetchList, formatDate, el, setText, statusLabel, isOpen,
    startClock, fillTable, STATUS_LABEL, FINAL_STATUSES
  };
})();
