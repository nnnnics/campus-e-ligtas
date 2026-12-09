// js/live.js — live updates over the websocket, shared by the dashboard pages.
// Reconnects automatically (with a growing delay) if the connection drops.
//
//   const live = EligtasLive.connect({
//     onMessage: message => { ... },        // parsed JSON from the server
//     onState: connected => { ... }         // optional: true / false
//   });
//   live.isConnected()                      // true while the connection is up
//
//   const refresh = EligtasLive.autoRefresh(load, live);
//     While live: load() runs only when you call refresh() (on a message
//     that says something changed), when the connection comes back, and every
//     10 minutes as a safety net. While not live: every 15 seconds, as before.
//     So an open page no longer keeps the free database awake.
//
// Load after js/config.js and js/auth.js.
(() => {
  "use strict";

  const MAX_DELAY_MS = 30000;

  function connect(options) {
    const onMessage = options.onMessage || (() => {});
    const onState = options.onState || (() => {});
    if (window.EligtasDemo && window.EligtasDemo.enabled()) {
      onState(false);
      return { isConnected: () => false, onChange: () => {} };
    }
    let retries = 0;
    let socket = null;
    let stopped = false;
    let retryTimer = null;
    let opening = false;
    let connected = false;
    const listeners = [];

    function setState(value) {
      connected = value;
      onState(value);
      listeners.forEach(listener => listener(value));
    }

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
        setState(true);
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
        setState(false);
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

    return {
      isConnected: () => connected,
      onChange: listener => listeners.push(listener)
    };
  }

  const FAST_MS = 15000;          // not live: reload this often (as before)
  const SAFETY_NET_MS = 600000;   // live: still reload every 10 minutes

  function autoRefresh(load, live, options) {
    const fastMs = (options && options.fastMs) || FAST_MS;
    let lastRun = Date.now();   // the page loads once by itself at start

    function run() {
      lastRun = Date.now();
      return load();
    }

    setInterval(() => {
      if (document.hidden) return;
      const age = Date.now() - lastRun;
      if (age >= (live.isConnected() ? SAFETY_NET_MS : fastMs)) run();
    }, 5000);

    // Messages may have been missed while disconnected or in the background
    live.onChange(isLive => {
      if (isLive && Date.now() - lastRun > 3000) run();
    });
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden && Date.now() - lastRun > fastMs) run();
    });

    return run;
  }

  // Many messages in a burst -> one call, `waitMs` after the last one
  function debounce(fn, waitMs) {
    let timer = null;
    return (...args) => {
      clearTimeout(timer);
      timer = setTimeout(() => fn(...args), waitMs);
    };
  }

  window.EligtasLive = { connect, autoRefresh, debounce };
})();
