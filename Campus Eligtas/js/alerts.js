// js/alerts.js — how a new alert gets your attention on the staff pages:
//   - a short two-tone sound (button to turn it off; remembered per browser)
//   - a system notification, also when the tab is in the background
//     (button to allow it; the browser asks once)
//   - a count in the tab title and on the "Verify Incidents" menu link
//
//   EligtasAlerts.mount(container);   // adds the two buttons
//   EligtasAlerts.alert(emergency);   // emergency = websocket "emergency" object
//   EligtasAlerts.setCount(n);        // alerts waiting for this person
//
// Free browser features only (Web Audio, Notification API). Load after auth.js.
(() => {
  "use strict";

  const SOUND_KEY = "eligtas.alertSound";
  const BASE_TITLE = document.title;
  let audio = null;
  let soundButton = null;
  let notifyButton = null;

  function read(key) {
    try { return window.localStorage.getItem(key); } catch (error) { return null; }
  }

  function write(key, value) {
    try { window.localStorage.setItem(key, value); } catch (error) { /* private mode */ }
  }

  function soundOn() {
    return read(SOUND_KEY) !== "off";
  }

  // Browsers allow sound only after the person has clicked or typed on the
  // page once, so the audio is unlocked on the first interaction.
  function unlockAudio() {
    const Context = window.AudioContext || window.webkitAudioContext;
    if (!Context) return;
    if (!audio) audio = new Context();
    if (audio.state === "suspended") audio.resume().catch(() => {});
  }

  ["pointerdown", "keydown"].forEach(type =>
    document.addEventListener(type, unlockAudio, { once: true, capture: true })
  );

  // Two alternating tones, about 1.2 seconds
  function playSound(level) {
    if (!soundOn() || !audio || audio.state !== "running") return;
    const now = audio.currentTime;
    const gain = audio.createGain();
    gain.connect(audio.destination);
    gain.gain.setValueAtTime(0.0001, now);

    const steps = level === 2 ? 6 : 4;
    for (let i = 0; i < steps; i += 1) {
      const start = now + i * 0.3;
      const tone = audio.createOscillator();
      tone.type = "square";
      tone.frequency.value = i % 2 ? 660 : 880;
      tone.connect(gain);
      gain.gain.setValueAtTime(0.08, start);
      gain.gain.setValueAtTime(0.0001, start + 0.26);
      tone.start(start);
      tone.stop(start + 0.27);
    }
  }

  function describe(emergency) {
    const parts = [];
    if (emergency.trigger_type) parts.push(emergency.trigger_type);
    if (emergency.level) parts.push("Level " + emergency.level);
    if (emergency.node_id) parts.push("device " + emergency.node_id);
    const place = emergency.building || "Outside registered buildings";
    return parts.join(", ") + (parts.length ? " - " : "") + place;
  }

  function showNotification(emergency) {
    if (!("Notification" in window) || Notification.permission !== "granted") return;
    try {
      const notice = new Notification(emergency.message || "E-LIGTAS emergency update", {
        body: describe(emergency),
        tag: "eligtas-incident-" + (emergency.id || Date.now()),
        renotify: true,
        requireInteraction: Number(emergency.level) === 2
      });
      notice.onclick = () => {
        window.focus();
        notice.close();
      };
    } catch (error) {
      // Some phones only allow notifications from an installed app
    }
  }

  function alert(emergency) {
    emergency = emergency || {};
    playSound(Number(emergency.level));
    showNotification(emergency);
  }

  // ---------- count in the title and on the menu link ----------
  function setCount(count) {
    count = Math.max(0, Number(count) || 0);
    document.title = (count ? "(" + count + ") " : "") + BASE_TITLE;

    const link = document.querySelector('#sidebar-nav a[href="verification.html"]');
    if (!link) return;
    let badge = link.querySelector("[data-alert-count]");
    if (!count) {
      if (badge) badge.remove();
      return;
    }
    if (!badge) {
      badge = document.createElement("span");
      badge.dataset.alertCount = "";
      badge.className =
        "ml-auto min-w-[1.5rem] text-center text-xs font-bold px-2 py-0.5 rounded-full bg-brand-red text-white";
      link.appendChild(badge);
    }
    badge.textContent = String(count);
    badge.setAttribute("aria-label", count + " waiting");
  }

  // ---------- buttons ----------
  const BUTTON_CLASS =
    "inline-flex items-center gap-2 text-xs font-semibold px-3 py-1.5 rounded-lg bg-brand-beige " +
    "border border-brand-beige-border text-stone-700 hover:text-brand-red transition";

  function renderButtons() {
    if (soundButton) {
      const on = soundOn();
      soundButton.innerHTML = on
        ? '<i class="fa-solid fa-volume-high text-brand-red"></i> Sound on'
        : '<i class="fa-solid fa-volume-xmark text-stone-400"></i> Sound off';
      soundButton.setAttribute("aria-pressed", String(on));
      soundButton.title = on ? "Alert sound is on. Click to mute." : "Alert sound is off. Click to turn it on.";
    }
    if (notifyButton) {
      const supported = "Notification" in window;
      const state = supported ? Notification.permission : "unsupported";
      // (style, not the hidden attribute: Tailwind's inline-flex would override it)
      notifyButton.style.display = state === "granted" || state === "unsupported" ? "none" : "";
      notifyButton.innerHTML = state === "denied"
        ? '<i class="fa-solid fa-bell-slash text-stone-400"></i> Notifications blocked'
        : '<i class="fa-solid fa-bell text-brand-red"></i> Allow notifications';
      notifyButton.title = state === "denied"
        ? "Allow notifications for this site in the browser's site settings."
        : "Show a system notification for new alerts, also when this tab is in the background.";
    }
  }

  function mount(container) {
    if (!container || soundButton) return;

    soundButton = document.createElement("button");
    soundButton.type = "button";
    soundButton.className = BUTTON_CLASS;
    soundButton.addEventListener("click", () => {
      write(SOUND_KEY, soundOn() ? "off" : "on");
      unlockAudio();
      renderButtons();
      if (soundOn()) playSound(1);   // a sample, so the volume can be checked
    });

    notifyButton = document.createElement("button");
    notifyButton.type = "button";
    notifyButton.className = BUTTON_CLASS;
    notifyButton.addEventListener("click", () => {
      if (!("Notification" in window) || Notification.permission === "denied") return;
      Notification.requestPermission().then(renderButtons, renderButtons);
    });

    container.prepend(soundButton, notifyButton);
    renderButtons();
  }

  window.EligtasAlerts = { mount, alert, setCount };
})();
