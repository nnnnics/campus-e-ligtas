/*
 * Installable app + push alerts (alerts that arrive while E-LIGTAS is closed).
 *  - registers sw.js on every page (that is what makes the site installable)
 *  - on pages with the sidebar, adds a "Phone alerts" button next to "Dark mode"
 *  - remembers which account turned alerts on in this browser; when someone
 *    else signs in here, the old subscription is removed instead of reused
 *  - logging out removes this browser's subscription from the server
 * Which alerts an account receives is decided by the server (emergencies/push.py).
 */
(function () {
  "use strict";

  var USER_KEY = "eligtas.pushUser";
  var supported = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  var isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  var installed = window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;

  function api(path) {
    var base = (window.ELIGTAS_CONFIG && window.ELIGTAS_CONFIG.API_BASE) || "";
    return base.replace(/\/$/, "") + "/api/" + path;
  }

  function username() {
    try { return localStorage.getItem("username") || ""; } catch (e) { return ""; }
  }

  function pushUser() {
    try { return localStorage.getItem(USER_KEY) || ""; } catch (e) { return ""; }
  }

  function setPushUser(name) {
    try {
      if (name) localStorage.setItem(USER_KEY, name);
      else localStorage.removeItem(USER_KEY);
    } catch (e) { /* private mode */ }
  }

  function keyBytes(base64url) {
    var padded = (base64url + "===".slice((base64url.length + 3) % 4)).replace(/-/g, "+").replace(/_/g, "/");
    var raw = atob(padded);
    var bytes = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    return bytes;
  }

  var registration = null;
  var ready = null;
  var knownEndpoint = "";   // kept up to date so logout can act without waiting
  if ("serviceWorker" in navigator) {
    ready = navigator.serviceWorker.register("sw.js").then(function (reg) {
      registration = reg;
      return navigator.serviceWorker.ready;
    }).catch(function () { return null; });
  }

  function currentSubscription() {
    if (!ready || !supported) return Promise.resolve(null);
    return ready.then(function (reg) { return reg ? reg.pushManager.getSubscription() : null; })
      .then(function (subscription) {
        knownEndpoint = subscription ? subscription.endpoint : "";
        return subscription;
      });
  }

  function sendToServer(subscription) {
    return window.Eligtas.authFetch(api("push/subscribe/"), {
      method: "POST",
      body: JSON.stringify(subscription.toJSON())
    }).then(function (response) {
      if (!response.ok) throw new Error("server said " + response.status);
    });
  }

  function turnOn() {
    return Notification.requestPermission().then(function (permission) {
      if (permission !== "granted") throw new Error("blocked");
      return Promise.all([ready, window.Eligtas.authFetch(api("push/key/")).then(function (r) { return r.json(); })]);
    }).then(function (both) {
      var reg = both[0];
      var key = both[1].public_key;
      return reg.pushManager.getSubscription().then(function (existing) {
        // A subscription made with another server key cannot be reused
        if (existing) return existing.unsubscribe().then(function () { return null; });
        return null;
      }).then(function () {
        return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) });
      });
    }).then(function (subscription) {
      return sendToServer(subscription).then(function () { setPushUser(username()); });
    });
  }

  function turnOff() {
    return currentSubscription().then(function (subscription) {
      if (!subscription) return;
      var endpoint = subscription.endpoint;
      return subscription.unsubscribe().then(function () {
        return window.Eligtas.authFetch(api("push/unsubscribe/"), {
          method: "POST",
          body: JSON.stringify({ endpoint: endpoint })
        });
      });
    }).then(function () { setPushUser(""); });
  }

  // ---------- sidebar button ----------
  function paint(button, state) {
    var text = {
      on: "Phone alerts: on",
      off: "Phone alerts: off",
      busy: "Phone alerts: ...",
      blocked: "Phone alerts: blocked",
      install: "Phone alerts: install app first"
    }[state];
    var icon = { on: "fa-bell", off: "fa-bell-slash", busy: "fa-spinner fa-spin", blocked: "fa-ban", install: "fa-mobile-screen" }[state];
    button.dataset.state = state;
    button.setAttribute("aria-pressed", state === "on" ? "true" : "false");
    button.title = {
      on: "Alerts reach this device even when E-LIGTAS is closed. Click to turn off.",
      off: "Get alerts on this device even when E-LIGTAS is closed.",
      busy: "",
      blocked: "Notifications are blocked for this site. Allow them in the browser's site settings, then reload.",
      install: "On iPhone and iPad: tap Share, then Add to Home Screen, open E-LIGTAS from there and turn alerts on."
    }[state];
    button.replaceChildren();
    var i = document.createElement("i");
    i.className = "fa-solid " + icon;
    i.setAttribute("aria-hidden", "true");
    button.append(i, document.createTextNode(" " + text));
  }

  function addButton() {
    var logout = document.querySelector("body > aside [data-logout]");
    if (!logout || !window.Eligtas) return null;
    var button = document.createElement("button");
    button.type = "button";
    button.className = "ui-side-btn ui-push-btn";
    var theme = document.querySelector("body > aside .ui-theme-btn");
    var anchor = theme || logout;
    anchor.parentNode.insertBefore(button, anchor);
    return button;
  }

  function start() {
    var button = addButton();

    if (window.Eligtas && window.Eligtas.onLogout) {
      // Logging out: this browser stops receiving the account's alerts. The page
      // changes right after this runs, so the request is sent at once (keepalive);
      // the browser-side subscription is removed on the next page (see below).
      window.Eligtas.onLogout(function () {
        setPushUser("");
        if (!knownEndpoint) return;
        try {
          fetch(api("push/unsubscribe/"), {
            method: "POST",
            keepalive: true,
            headers: { "Content-Type": "application/json", Authorization: "Bearer " + window.Eligtas.token },
            body: JSON.stringify({ endpoint: knownEndpoint })
          }).catch(function () {});
        } catch (e) { /* never block logout */ }
      });
    }

    if (!button) {
      // Login page and other pages without the sidebar: drop a subscription nobody owns any more
      if (supported && !pushUser()) {
        currentSubscription().then(function (subscription) {
          if (subscription) return subscription.unsubscribe();
        }).catch(function () {});
      }
      return;
    }

    if (!supported) {
      if (isIOS && !installed) paint(button, "install");
      else button.remove();     // this browser cannot receive push at all
      return;
    }

    function refresh() {
      if (Notification.permission === "denied") return Promise.resolve(paint(button, "blocked"));
      return currentSubscription().then(function (subscription) {
        if (subscription && pushUser() === username()) {
          paint(button, "on");
          // Keep the server's copy current (for example after the browser renewed it)
          return sendToServer(subscription).catch(function () {});
        }
        if (subscription) {
          // Turned on by another account in this browser: not this person's alerts
          setPushUser("");
          return subscription.unsubscribe().then(function () { paint(button, "off"); });
        }
        paint(button, "off");
      }).catch(function () { paint(button, "off"); });
    }

    button.addEventListener("click", function () {
      var state = button.dataset.state;
      if (state === "busy" || state === "install") return;
      if (state === "blocked") { window.alert(button.title); return; }
      paint(button, "busy");
      (state === "on" ? turnOff() : turnOn()).then(refresh).catch(function (error) {
        if (Notification.permission === "denied") paint(button, "blocked");
        else {
          paint(button, "off");
          if (String(error && error.message) !== "blocked") {
            window.alert("Could not turn on phone alerts. Check the connection and try again.");
          }
        }
      });
    });

    if (navigator.serviceWorker) {
      navigator.serviceWorker.addEventListener("message", function (event) {
        if (event.data && event.data.type === "eligtas-push-renew" && pushUser() === username()) {
          turnOn().then(refresh).catch(function () {});
        }
      });
    }

    paint(button, "busy");
    refresh();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();

  window.EligtasPush = { turnOn: turnOn, turnOff: turnOff, registration: function () { return registration; } };
})();
