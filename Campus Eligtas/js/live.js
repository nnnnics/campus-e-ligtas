// js/live.js — live updates over the websocket, shared by the dashboard pages.
// Reconnects automatically (with a growing delay) if the connection drops.
//
//   EligtasLive.connect({
//     onMessage: message => { ... },        // parsed JSON from the server
//     onState: connected => { ... }         // optional: true / false
//   });
//
// Load after js/config.js and js/auth.js.
(() => {
  "use strict";

  const MAX_DELAY_MS = 30000;

  function connect(options) {
    const onMessage = options.onMessage || (() => {});
    const onState = options.onState || (() => {});
    let retries = 0;
    let socket = null;
    let stopped = false;
    let retryTimer = null;
    let opening = false;

    function scheduleRetry() {
      if (stopped) return;
      retries += 1;
      clearTimeout(retryTimer);
      retryTimer = setTimeout(open, Math.min(MAX_DELAY_MS, 2000 * retries));
    }

    async function open() {
      if (stopped || opening) return;
      if (socket && socket.readyState <= WebSocket.OPEN) return;   // connecting or open
      clearTimeout(retryTimer);
      opening = true;

      let token;
      try {
        token = await window.Eligtas.ensureToken();
        socket = new WebSocket(
          window.ELIGTAS_CONFIG.WS_URL + "?token=" + encodeURIComponent(token)
        );
      } catch (error) {
        opening = false;
        scheduleRetry();
        return;
      }
      opening = false;

      socket.onopen = () => {
        retries = 0;
        onState(true);
      };

      socket.onmessage = event => {
        let message;
        try {
          message = JSON.parse(event.data);
        } catch (error) {
          console.error("Bad live message", error);
          return;
        }
        onMessage(message);
      };

      socket.onclose = event => {
        onState(false);
        if (event.code === 4403) return;                  // this account may not connect
        if (event.code === 4401 && retries > 3) return;   // login no longer valid
        scheduleRetry();
      };
    }

    // Reconnect right away when the page comes back into view
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden && !stopped && socket && socket.readyState === WebSocket.CLOSED) {
        retries = 0;
        open();
      }
    });

    window.Eligtas.onLogout(() => {
      stopped = true;
      clearTimeout(retryTimer);
      if (socket) socket.close();
    });

    open();
  }

  window.EligtasLive = { connect };
})();
