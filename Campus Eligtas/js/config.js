// js/config.js
// One place for every server address and map key used by the web pages.
// Load this file before any other script on the page.
//
// Which server is used:
//   - Opened from localhost / 127.0.0.1 / a file  -> local Django (http://127.0.0.1:8000)
//   - Opened from anywhere else                   -> the Render production API
// To use the production API while developing locally, run this once in the
// browser console:   localStorage.setItem("eligtas.api", "production")
// and to go back:    localStorage.removeItem("eligtas.api")
(() => {
  "use strict";

  const SERVERS = {
    local: "http://127.0.0.1:8000",
    // The Render API service (render.yaml, campus-eligtas-api). If Render gave
    // it another address, change it here and in render.yaml.
    production: "https://campus-eligtas-api-ex5j.onrender.com"
  };

  const host = window.location.hostname;
  const isLocalPage =
    window.location.protocol === "file:" ||
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "";

  let override = null;
  try {
    override = window.localStorage.getItem("eligtas.api");
  } catch (error) {
    override = null;
  }

  const environment = SERVERS[override] ? override : (isLocalPage ? "local" : "production");
  const apiBase = SERVERS[environment];

  window.ELIGTAS_CONFIG = Object.freeze({
    ENVIRONMENT: environment,
    API_BASE: apiBase,
    WS_URL: apiBase.replace(/^http/, "ws") + "/ws/emergency/",
    // Set false to remove the demo toggle and all synthetic dashboard data.
    DEMO_MODE_ENABLED: true,

    // ---- Maps (free tiers only) ----
    // CARTO: plain street map without text (Leaflet engine).
    CARTO_KEY: "cb1_5lsg_1_e208060dad60d51333df2e9b",
    // MapTiler: vector tiles for the 3D map (MapLibre engine).
    // Get a free key at https://cloud.maptiler.com/account/keys/ and restrict it
    // to your site's address there. Leave empty to offer only the 2D map.
    MAPTILER_KEY: "RFt6VS1GbpJbePYWeuYM",

    // ---- Student safety page ----
    // Campus emergency numbers, shown on the student page. Use only numbers
    // confirmed by the Safety Office. Example:
    //   { label: "Safety Office", number: "0917 000 0000" }
    EMERGENCY_CONTACTS: []
  });
})();
