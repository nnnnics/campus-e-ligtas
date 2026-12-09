/*
 * Shared page helpers for the staff pages (loaded in <head>, after Tailwind):
 *  - dark mode the user can switch on (saved in this browser; light stays the default)
 *  - "Skip to main content" link for keyboard users
 *  - slide-in menu on phones and tablets
 *  - wide tables scroll sideways instead of stretching the page
 *  - pop-up windows keep keyboard focus inside and give it back when they close
 * Styles are in css/ui.css.
 */
(function () {
  "use strict";

  var THEME_KEY = "eligtas.theme";
  var root = document.documentElement;

  function savedTheme() {
    try { return localStorage.getItem(THEME_KEY) === "dark" ? "dark" : "light"; } catch (e) { return "light"; }
  }

  // Set before the page paints, so a dark page never flashes white
  if (savedTheme() === "dark") root.classList.add("dark");

  function setTheme(theme) {
    root.classList.toggle("dark", theme === "dark");
    try { localStorage.setItem(THEME_KEY, theme); } catch (e) { /* private mode: not saved */ }
    document.querySelectorAll(".ui-theme-btn").forEach(paintThemeButton);
  }

  function paintThemeButton(button) {
    var dark = root.classList.contains("dark");
    button.setAttribute("aria-pressed", dark ? "true" : "false");
    button.replaceChildren();
    var icon = document.createElement("i");
    icon.className = "fa-solid " + (dark ? "fa-sun" : "fa-moon");
    icon.setAttribute("aria-hidden", "true");
    button.append(icon, document.createTextNode(" Dark mode: " + (dark ? "on" : "off")));
  }

  // ---------- keyboard: skip link ----------
  function addSkipLink(main) {
    if (!main.id) main.id = "main-content";
    if (!main.hasAttribute("tabindex")) main.setAttribute("tabindex", "-1");
    var skip = document.createElement("a");
    skip.className = "ui-skip";
    skip.href = "#" + main.id;
    skip.textContent = "Skip to main content";
    skip.addEventListener("click", function (event) {
      event.preventDefault();
      main.focus();
      main.scrollIntoView();
    });
    document.body.insertBefore(skip, document.body.firstChild);
  }

  // ---------- dark mode button, next to Logout ----------
  function addThemeButton(aside) {
    var logout = aside.querySelector("[data-logout]");
    if (!logout) return;
    var button = document.createElement("button");
    button.type = "button";
    button.className = "ui-theme-btn";
    button.addEventListener("click", function () {
      setTheme(root.classList.contains("dark") ? "light" : "dark");
    });
    paintThemeButton(button);
    var row = logout.parentNode;
    if (/(^|\s)justify-between(\s|$)/.test(row.className)) {
      // Footer laid out as one row (text + small logout icon): give the button its own full-width line on top
      var line = document.createElement("div");
      line.className = "ui-theme-line";
      line.appendChild(button);
      row.classList.add("ui-wrap");
      row.insertBefore(line, row.firstChild);
    } else {
      row.insertBefore(button, logout);
    }
  }

  // ---------- phones: slide-in menu ----------
  function addMobileMenu(aside, main) {
    var phone = window.matchMedia("(max-width: 1023.98px)");
    if (!aside.id) aside.id = "app-sidebar";
    aside.setAttribute("aria-label", "Main menu");

    var bar = document.createElement("div");
    bar.className = "ui-mobilebar";
    var button = document.createElement("button");
    button.type = "button";
    button.className = "ui-menu-btn";
    button.setAttribute("aria-controls", aside.id);
    button.setAttribute("aria-expanded", "false");
    button.setAttribute("aria-label", "Open menu");
    var icon = document.createElement("i");
    icon.className = "fa-solid fa-bars";
    icon.setAttribute("aria-hidden", "true");
    button.appendChild(icon);
    var title = document.createElement("strong");
    title.textContent = "E-LIGTAS";
    bar.append(button, title);
    main.insertBefore(bar, main.firstChild);

    var backdrop = document.createElement("div");
    backdrop.className = "ui-backdrop";
    document.body.appendChild(backdrop);

    function setOpen(open) {
      document.body.classList.toggle("ui-nav-open", open);
      button.setAttribute("aria-expanded", open ? "true" : "false");
      button.setAttribute("aria-label", open ? "Close menu" : "Open menu");
      if (open) {
        var first = aside.querySelector("a, button");
        if (first) first.focus();
      }
    }

    button.addEventListener("click", function () {
      setOpen(!document.body.classList.contains("ui-nav-open"));
    });
    backdrop.addEventListener("click", function () { setOpen(false); });
    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape" && document.body.classList.contains("ui-nav-open")) {
        setOpen(false);
        button.focus();
      }
    });
    // Following a link closes the menu (the page changes anyway, but not for #anchors)
    aside.addEventListener("click", function (event) {
      if (event.target.closest("a")) setOpen(false);
    });
    // The bar only exists on narrow screens; [hidden] keeps desktop spacing exactly as before.
    // Rotating to a wide screen closes the menu: the sidebar is always shown there.
    function fit() {
      bar.hidden = !phone.matches;
      if (!phone.matches) setOpen(false);
    }
    phone.addEventListener("change", fit);
    fit();
  }

  // ---------- wide tables ----------
  function scrollsSideways(node) {
    for (var el = node.parentElement; el && el !== document.body; el = el.parentElement) {
      if (/(^|\s)(overflow-x-auto|overflow-auto|overflow-x-scroll|table-wrap|ui-table-scroll)(\s|$)/.test(el.className)) return true;
      var overflow = getComputedStyle(el).overflowX;
      if (overflow === "auto" || overflow === "scroll") return true;
    }
    return false;
  }

  function wrapTables(main) {
    main.querySelectorAll("table").forEach(function (table) {
      if (scrollsSideways(table)) return;
      var wrap = document.createElement("div");
      wrap.className = "ui-table-scroll";
      table.parentNode.insertBefore(wrap, table);
      wrap.appendChild(table);
    });
  }

  // ---------- pop-up windows: keep Tab inside, return focus on close ----------
  var FOCUSABLE = "a[href], button:not([disabled]), input:not([disabled]):not([type=hidden]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex='-1'])";

  function isShown(el) {
    return !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length) &&
      getComputedStyle(el).visibility !== "hidden";
  }

  function watchDialogs() {
    var openedFrom = new Map();
    var lastOutside = null;

    function sync(dialog) {
      var shown = isShown(dialog);
      if (shown && !openedFrom.has(dialog)) {
        // The page may already have moved focus into the window, so use the last thing
        // focused outside any window as the place to return to
        openedFrom.set(dialog, dialog.contains(document.activeElement) ? lastOutside : document.activeElement);
        if (!dialog.contains(document.activeElement)) {
          var first = Array.prototype.find.call(dialog.querySelectorAll(FOCUSABLE), isShown);
          if (first) first.focus();
        }
      } else if (!shown && openedFrom.has(dialog)) {
        var back = openedFrom.get(dialog);
        openedFrom.delete(dialog);
        if (back && document.contains(back) && typeof back.focus === "function") back.focus();
      }
    }

    var dialogs = document.querySelectorAll("[role='dialog'][aria-modal='true']");
    if (!dialogs.length) return;
    document.addEventListener("focusin", function (event) {
      var inDialog = Array.prototype.some.call(dialogs, function (d) { return d.contains(event.target); });
      if (!inDialog) lastOutside = event.target;
    });
    var observer = new MutationObserver(function () { dialogs.forEach(sync); });
    dialogs.forEach(function (dialog) {
      observer.observe(dialog, { attributes: true, attributeFilter: ["class", "style", "hidden"] });
    });

    document.addEventListener("keydown", function (event) {
      if (event.key !== "Tab") return;
      var dialog = Array.prototype.find.call(dialogs, isShown);
      if (!dialog) return;
      var items = Array.prototype.filter.call(dialog.querySelectorAll(FOCUSABLE), isShown);
      if (!items.length) return;
      var first = items[0];
      var last = items[items.length - 1];
      if (event.shiftKey && (document.activeElement === first || !dialog.contains(document.activeElement))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (document.activeElement === last || !dialog.contains(document.activeElement))) {
        event.preventDefault();
        first.focus();
      }
    });
  }

  function start() {
    var main = document.querySelector("body > main");
    var aside = document.querySelector("body > aside");
    if (main) addSkipLink(main);
    if (aside) addThemeButton(aside);
    if (aside && main) addMobileMenu(aside, main);
    if (main) wrapTables(main);
    watchDialogs();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();

  window.EligtasUI = { setTheme: setTheme };
})();
