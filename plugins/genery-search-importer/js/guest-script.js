/* global CSS, CSSStyleRule, Element, HTMLAnchorElement, KeyboardEvent, MouseEvent, MutationObserver, PerformanceObserver, URL, crypto, fetch, location, setTimeout, clearTimeout, setInterval, performance */
"use strict";

/**
 * Serialized into Genery's own page, so it may not use anything outside itself.
 *
 * It never requests media by itself. Saving always goes through the "Download as"
 * menu of the site, so the user's sign-in and plan decide what can be saved; the
 * finished file is then handed to Eagle instead of the browser's download folder.
 */
function installGenery() {
  const page = /** @type {any} */ (window);
  if (page.__eagleGenery || typeof page.eagleGeneryHost?.send !== "function") return false;
  const host = page.eagleGeneryHost;
  const CHUNK = 4 * 1024 * 1024;
  const CARD = "[data-qdrant-id].masonry_grid-masonry-card";
  const MEDIA_FILE = /\.(jpe?g|png|webp|avif|gif|mp4|mov|webm)$/i;
  const LABELS = { image: /^Image(?!\s*HD)/i, "image-hd": /^Image\s*HD/i, video: /^Video/i, gif: /^GIF/i };
  const FAILURE = /(Download failed|Failed to (download|fetch|convert)|Unable to (download|fetch)|Download unavailable|not available yet|GIF is too long)[^.]{0,80}/i;
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  // --- Colours -------------------------------------------------------------
  // Eagle's Chromium predates oklch(), which leaves the site black on black.
  function oklchToRgb(value) {
    const match = /^oklch\(\s*([\d.]+)(%?)\s+([\d.]+|none)\s+([\d.]+|none)(?:deg)?\s*(?:\/\s*([\d.]+)(%?)\s*)?\)$/i.exec(value.trim());
    if (!match) return null;
    const lightness = Number(match[1]) / (match[2] ? 100 : 1);
    const chroma = Number(match[3]) || 0;
    const hue = ((Number(match[4]) || 0) * Math.PI) / 180;
    const alpha = match[5] === undefined ? 1 : Number(match[5]) / (match[6] ? 100 : 1);
    const a = chroma * Math.cos(hue);
    const b = chroma * Math.sin(hue);
    const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
    const channels = [
      4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
    ].map((linear) => {
      const encoded = linear <= 0.0031308 ? 12.92 * linear : 1.055 * linear ** (1 / 2.4) - 0.055;
      return Math.round(Math.min(1, Math.max(0, encoded)) * 255);
    });
    return `rgba(${channels.join(", ")}, ${alpha})`;
  }

  function addStyle(css) {
    const style = document.createElement("style");
    style.textContent = css;
    document.head.appendChild(style);
    return style;
  }

  function repairColours() {
    if (CSS.supports("color", "oklch(0% 0 0)")) return;
    const fixed = [];
    const visit = (rules) => {
      for (const rule of Array.from(rules)) {
        if (rule instanceof CSSStyleRule) {
          const declarations = [];
          for (const property of Array.from(rule.style)) {
            if (!property.startsWith("--")) continue;
            const colour = oklchToRgb(rule.style.getPropertyValue(property));
            if (colour) declarations.push(`${property}:${colour}`);
          }
          if (declarations.length) fixed.push(`${rule.selectorText}{${declarations.join(";")}}`);
        } else if (/** @type {any} */ (rule).cssRules) visit(/** @type {any} */ (rule).cssRules);
      }
    };
    for (const sheet of Array.from(document.styleSheets)) {
      try { visit(sheet.cssRules); } catch (_error) { /* cross-origin sheet */ }
    }
    // Without color-mix() the hover layer of every button falls back to a solid fill.
    fixed.push(".state-layer{--state-fill:rgba(128,128,128,calc(var(--state-rest) + var(--state-interaction)))}");
    addStyle(fixed.join("\n"));
  }

  // --- Cards ---------------------------------------------------------------
  const cardOf = (node) => (node instanceof Element ? node.closest(CARD) : null);
  const idOf = (card) => card.getAttribute("data-qdrant-id");
  const findCard = (id) => document.querySelector(`[data-qdrant-id="${CSS.escape(id)}"].masonry_grid-masonry-card`);
  const slugOf = (path) => /^\/effects\/([a-z0-9-]+)\/?$/.exec(path)?.[1];

  function pageMeta() {
    const slug = slugOf(location.pathname);
    return {
      itemId: /^\/item\/([\w-]+)/.exec(location.pathname)?.[1] || "",
      description: "",
      techniques: slug ? [slug] : [],
      searchTerm: new URL(location.href).searchParams.get("query") || "",
    };
  }

  function cardMeta(card) {
    const base = pageMeta();
    const slugs = Array.from(card.querySelectorAll('a[href^="/effects/"]'), (link) => slugOf(link.getAttribute("href")));
    return {
      ...base,
      itemId: idOf(card),
      description: card.querySelector("img[alt]")?.getAttribute("alt") || "",
      techniques: [...new Set([...base.techniques, ...slugs.filter(Boolean)])],
    };
  }

  // --- Catching finished downloads -----------------------------------------
  /** What the last use of a menu entry referred to, by kind of file. */
  const intents = new Map();
  let contextCard = null;
  let job = null;

  function kindOf(fileName) {
    if (/\.gif$/i.test(fileName)) return "gif";
    if (/\.(mp4|mov|webm)$/i.test(fileName)) return "video";
    return /_HD\.\w+$/i.test(fileName) ? "image-hd" : "image";
  }

  async function handOver(url, fileName) {
    const kind = kindOf(fileName);
    const id = crypto.randomUUID();
    const current = job?.kind === kind ? job : null;
    const meta = current ? current.meta : intents.get(kind) || pageMeta();
    intents.delete(kind);
    try {
      const blob = await (await fetch(url)).blob();
      host.send("begin", { id, fileName, size: blob.size, kind, meta });
      current?.settle({ ok: true, id });
      for (let offset = 0; offset < blob.size; offset += CHUNK) {
        host.send("chunk", { id }, new Uint8Array(await blob.slice(offset, offset + CHUNK).arrayBuffer()));
      }
      host.send("end", { id });
    } catch (_error) {
      host.send("abort", { id });
      current?.settle({ ok: false, code: "failed", message: "The download was interrupted." });
    }
  }

  // Genery finishes each download by clicking a temporary <a download href="blob:…">.
  const nativeClick = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function click() {
    if (this.download && this.href.startsWith("blob:") && MEDIA_FILE.test(this.download)) {
      void handOver(this.href, this.download);
      return;
    }
    nativeClick.call(this);
  };

  // "Similar search" opens a tab; an Eagle window has none, so stay in this view.
  const nativeOpen = window.open;
  window.open = function open(target, ...rest) {
    const url = target ? new URL(String(target), location.href) : null;
    if (url?.origin === location.origin) { location.assign(url.href); return null; }
    return nativeOpen.call(window, target, ...rest);
  };

  function noteIntent(event) {
    if (!event.isTrusted) return;
    const item = event.target instanceof Element ? event.target.closest('[role="menuitem"]') : null;
    if (!item) { if (event.type === "pointerdown") contextCard = null; return; }
    if (event.type === "pointerdown") return;
    const kind = Object.keys(LABELS).find((key) => LABELS[key].test(item.textContent.trim()));
    if (!kind) return;
    intents.set(kind, contextCard ? cardMeta(contextCard) : pageMeta());
    host.send("intent", { kind });
  }
  for (const type of ["pointerdown", "pointerup"]) document.addEventListener(type, noteIntent, true);
  document.addEventListener("contextmenu", (event) => { contextCard = cardOf(event.target); }, true);

  // --- Only the shots --------------------------------------------------------
  // Everything around the grid is hidden. What Genery puts right below the grid
  // stays, because its loading, error and sign-up messages appear there.
  const GRID = ".masonry_grid-root";
  /** Genery's loading, error and sign-up messages follow one of these wrappers and must stay visible. */
  /** The clip that plays over a hovered shot lives in a floating box next to the grid. */
  const NOT_PLAYER = ':not([style*="z-index"])';
  const LIST = ':is([class~="@container"], .contents)';
  addStyle(`
    html.eagle-clean .main-layout-header { position:fixed !important; top:0; opacity:0 !important; pointer-events:none !important; }
    html.eagle-clean .main-layout-container > :not(#main-body):not(.main-layout-header),
    html.eagle-clean body > div > footer, html.eagle-clean .nav_bottom-root,
    html.eagle-clean body .pointer-events-none.fixed.inset-x-2.bottom-4,
    html.eagle-clean div:has(> .slick-slider):has(~ .main-layout-container),
    html.eagle-clean #main-body :has(~ * ${GRID})${NOT_PLAYER}, html.eagle-clean #main-body :has(~ ${GRID})${NOT_PLAYER},
    html.eagle-clean #main-body :has(${GRID}):not(${LIST}) ~ *${NOT_PLAYER},
    html.eagle-clean #main-body ${LIST}:has(${GRID}) ~ button,
    html.eagle-clean #main-body .pointer-events-none.bottom-2 {
      /* Genery forces display on some of these from a CSS layer, which outranks this sheet. */
      display:none !important; position:absolute !important; visibility:hidden !important; pointer-events:none !important; }
    html.eagle-clean ${GRID} .masonry_grid-masonry-card:not([data-qdrant-id]) { visibility:hidden; }
    html.eagle-clean #main-body { padding:8px 6px 90px; }
    html.eagle-clean ${GRID} { min-height:0 !important; }
    html[data-eagle-end] #main-body .h-px::after { display:block; padding:26px 0; color:#8b8e95; font:15px system-ui,sans-serif; text-align:center; content:attr(data-eagle-end); }
    /* Genery hides the scrollbar while a menu is open, which would resize the whole grid. */
    html.eagle-clean { overflow-y:scroll !important; }
    [data-download-plate] { opacity:0 !important; pointer-events:none !important; }
    html.eagle-clean button[aria-label="Open Alien assistant"] { visibility:hidden !important; }
    html.eagle-saving [role="menu"] { opacity:0 !important; }
    ::-webkit-scrollbar { width:10px; } ::-webkit-scrollbar-thumb { border:2px solid transparent; border-radius:9px; background:#55585e; background-clip:content-box; }
    ${CARD}, ${CARD} * { cursor:pointer !important; }
    #eagle-genery-save { position:fixed; z-index:40; display:grid; place-items:center; width:46px; height:46px; padding:0;
      border:0; border-radius:12px; background:#17181af0; color:#fff; font:600 23px/1 -apple-system, "Segoe UI", sans-serif; cursor:pointer; }
    #eagle-genery-save[hidden] { display:none; }
    #eagle-genery-save:hover { background:#5576ff; }
    #eagle-genery-save[data-state=saving] { color:#ffcf8a; }
    #eagle-genery-save[data-state=saved] { background:#28643f; }
    #eagle-genery-save[data-state=error] { background:#8a3a30; }
  `);
  function setClean() {
    document.documentElement.classList.toggle("eagle-clean", /^\/(gallery|search|effects)?(\/|$)/.test(location.pathname));
  }
  const loginButton = () => Array.from(document.querySelectorAll(".main-layout-header button, .main-layout-header a"))
    .find((button) => /^log in$/i.test(button.textContent.trim()));
  let signedIn = null;
  function reportAccount() {
    // While Genery is still checking the session it shows neither button.
    const next = document.querySelector('.main-layout-header button[aria-label="Account"]') ? true : loginButton() ? false : null;
    if (next === null) return;
    if (next !== signedIn) host.send("account", { signedIn: next });
    signedIn = next;
  }

  // --- Loading more ----------------------------------------------------------
  // Genery asks for more shots when a marker below the grid comes into view, but only once: after a
  // failed request nothing happens until the marker leaves the view. Hiding it briefly starts it again.
  // Genery still decides whether there is more. Guests are left alone, as they get its sign-up message.
  const END = "eagleEnd";
  let endHeight = 0;
  let endChecked = 0;
  let checkingEnd = false;
  async function checkEnd(byUser) {
    const marker = /** @type {HTMLElement|null} */ (document.querySelector("#main-body .h-px"));
    const height = document.documentElement.scrollHeight;
    const root = document.documentElement;
    if (height !== endHeight && root.dataset[END]) { delete root.dataset[END]; marker?.removeAttribute("data-eagle-end"); return; }
    if (checkingEnd || root.classList.contains("eagle-saving") || !marker || signedIn !== true || !document.querySelector(CARD)) return;
    if (window.scrollY + window.innerHeight < height - 200) return;
    if (byUser ? Date.now() - endChecked < 2500 : height === endHeight) return;
    const loading = () => Array.from(marker.parentElement?.children || [])
      .some((node) => node !== marker && node.tagName === "DIV" && !node.querySelector(GRID) && node.getBoundingClientRect().height > 10);
    if (loading()) return;
    checkingEnd = true;
    try {
      const shots = document.querySelector(GRID)?.getBoundingClientRect().height;
      const grown = () => document.querySelector(GRID)?.getBoundingClientRect().height !== shots;
      marker.style.display = "none";
      await sleep(150);
      marker.style.display = "";
      let asked = false;
      for (let waited = 0; waited < 12000 && marker.isConnected && !grown(); waited += 100) {
        await sleep(100);
        if (loading()) asked = true;
        else if (asked || waited >= 600) break;
      }
      // React may need a moment to place the shots that just arrived.
      if (asked) await sleep(300);
      if (!marker.isConnected || grown()) return;
      marker.setAttribute("data-eagle-end", asked ? "Genery did not send more shots. Scroll down to try again." : "That is everything Genery has here.");
      root.dataset[END] = "1";
    } finally {
      endHeight = document.documentElement.scrollHeight;
      endChecked = Date.now();
      checkingEnd = false;
    }
  }
  window.addEventListener("wheel", (event) => { if (event.deltaY > 0) void checkEnd(true); }, { passive: true });

  // --- Selecting and quick save --------------------------------------------
  const selected = new Set();
  const states = new Map();
  /** Genery removes shots that are scrolled away, so remember where each one was. */
  const positions = new Map();
  const marks = addStyle("");
  const remember = (card) => positions.set(idOf(card), window.scrollY + card.getBoundingClientRect().top);

  function renderMarks() {
    const rule = (ids, suffix, css) => (ids.length
      ? `${ids.map((id) => `[data-qdrant-id="${CSS.escape(id)}"] .masonry_grid-masonry-card-body${suffix}`).join(",")}{${css}}` : "");
    const saved = [...states].filter(([, state]) => state === "saved").map(([id]) => id);
    marks.textContent = rule([...selected], "", "box-shadow:0 0 0 5px #5576ff;")
      + rule(saved, "::after", "content:'✓';position:absolute;top:10px;right:10px;display:grid;place-items:center;width:30px;height:30px;border-radius:50%;background:#28643f;color:#fff;font:600 16px/1 sans-serif;");
  }
  function selectionChanged() {
    renderMarks();
    host.send("selection", { ids: [...selected] });
  }

  document.addEventListener("click", (event) => {
    const card = event.isTrusted ? cardOf(event.target) : null;
    if (!card) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const id = idOf(card);
    remember(card);
    if (!selected.delete(id)) selected.add(id);
    selectionChanged();
  }, true);
  document.addEventListener("keydown", (event) => {
    if (event.isTrusted && event.key === "Escape" && selected.size && !document.querySelector('[role="dialog"],[role="menu"]')) {
      selected.clear();
      selectionChanged();
    }
  });

  let hovered = "";
  const quick = document.createElement("button");
  quick.id = "eagle-genery-save";
  quick.type = "button";
  quick.hidden = true;
  document.body.appendChild(quick);

  function renderQuick() {
    const state = states.get(hovered) || "idle";
    quick.dataset.state = state;
    quick.textContent = { saving: "…", saved: "✓", error: "↻" }[state] || "↓";
    quick.title = { saving: "Saving to Eagle", saved: "Saved. Click to save again", error: "Try again" }[state] || "Save to Eagle";
    quick.setAttribute("aria-label", quick.title);
    quick.disabled = state === "saving";
  }
  const hideQuick = () => { quick.hidden = true; hovered = ""; };
  document.addEventListener("mouseover", (event) => {
    if (event.target === quick) return;
    const card = cardOf(event.target);
    if (!card) return hideQuick();
    const box = card.getBoundingClientRect();
    hovered = idOf(card);
    remember(card);
    quick.style.left = `${box.right - 66}px`;
    quick.style.top = `${Math.min(box.bottom, window.innerHeight) - 66}px`;
    quick.hidden = false;
    renderQuick();
  }, true);
  document.addEventListener("mouseleave", hideQuick);
  window.addEventListener("scroll", hideQuick, { capture: true, passive: true });
  quick.addEventListener("click", (event) => {
    event.stopPropagation();
    if (event.isTrusted && hovered) host.send("quick-save", { itemId: hovered });
  });

  // --- Driving the site's own menu -------------------------------------------
  async function until(check, timeout) {
    const deadline = Date.now() + timeout;
    for (;;) {
      const value = check();
      if (value || Date.now() > deadline) return value || null;
      await sleep(80);
    }
  }
  const visible = (node) => node.getClientRects().length > 0;
  const menuItem = (kind) => Array.from(document.querySelectorAll('[role="menuitem"]'))
    .find((item) => visible(item) && LABELS[kind].test(item.textContent.trim()));
  const dialogs = () => Array.from(document.querySelectorAll('[role="dialog"],[role="alertdialog"]')).filter(visible);
  function closeMenu() {
    const target = document.activeElement || document.body;
    for (const type of ["keydown", "keyup"]) target.dispatchEvent(new KeyboardEvent(type, { key: "Escape", code: "Escape", bubbles: true, cancelable: true }));
  }

  // Opening the menu makes Genery load the shot's details. Until they arrive its entries point to
  // stand-ins: a streaming playlist for the clip and a smaller picture for the image.
  const DETAILS_FRESH = 4 * 60 * 1000;
  const detailsLoaded = new Map();
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      const id = /\/search\/metadata\/([^/?#]+)/.exec(entry.name)?.[1];
      if (id) detailsLoaded.set(decodeURIComponent(id), entry.startTime + entry.duration);
    }
  }).observe({ type: "resource", buffered: true });
  const hasDetails = (id) => detailsLoaded.has(id) && performance.now() - detailsLoaded.get(id) < DETAILS_FRESH;

  // Genery's own "start minimised" choice: its progress window stays away, and the plugin shows progress.
  try { window.localStorage.setItem("genery:downloads:start-minimised", "1"); } catch (_error) { /* the window is minimised below */ }
  const isProgressWindow = (dialog) => dialog.getAttribute("aria-label") === "Download in progress" || /^\s*Download in progress/.test(dialog.textContent || "");
  const press = (box, label) => /** @type {HTMLElement|null} */ (box.querySelector(`button[aria-label="${label}"]`))?.click();
  let percent = null;
  setInterval(() => {
    for (const dialog of dialogs().filter(isProgressWindow)) press(dialog, "Minimise");
    const plate = document.querySelector("[data-download-plate]");
    const text = plate?.querySelector("[data-plate-percent]")?.textContent;
    const next = text ? Number(text) : null;
    if (next !== percent) host.send("progress", { percent: next });
    percent = next;
    // Failures are reported by the plugin, so do not leave them behind in the hidden plate.
    if (!job && plate) press(plate, "Dismiss");
  }, 250);
  // Genery asks before leaving during a download. This window cannot show that question and would ignore the click.
  window.addEventListener("beforeunload", (event) => event.stopImmediatePropagation(), true);

  async function save(id, kind) {
    if (job) return { ok: false, code: "busy", message: "Another save is still running." };
    /** @type {any} */
    const current = { kind, meta: pageMeta() };
    const result = new Promise((resolve) => { current.settle = resolve; });
    job = current;
    let timer;
    let observer;
    const scrollBefore = window.scrollY;
    let given = false;
    let moved = false;
    const giveBack = () => {
      if (given) return;
      given = true;
      if (moved) window.scrollTo(0, scrollBefore);
      document.documentElement.classList.remove("eagle-saving");
      if (moved) host.send("still", { on: false });
    };
    document.documentElement.classList.add("eagle-saving");
    try {
      // Shots far out of view are not in the page, so it has to scroll there for a moment.
      if (!findCard(id) && positions.has(id)) { moved = true; window.scrollTo(0, positions.get(id) - window.innerHeight / 3); }
      const card = await until(() => findCard(id), 5000);
      if (!card) return { ok: false, code: "missing", message: "The shot is no longer on this page." };
      const body = await until(() => card.querySelector(".masonry_grid-masonry-card-body"), 3000);
      if (!body) return { ok: false, code: "missing", message: "The shot did not load." };
      current.meta = cardMeta(card);
      const box = body.getBoundingClientRect();
      (body.querySelector("img") || body).dispatchEvent(new MouseEvent("contextmenu", {
        bubbles: true, cancelable: true, button: 2, clientX: box.left + box.width / 2, clientY: box.top + box.height / 2,
      }));
      if (!await until(() => menuItem("image"), 3000)) {
        return { ok: false, code: "signin", message: "Sign in to Genery to save shots." };
      }
      const slow = kind === "video" || kind === "gif";
      if (!hasDetails(id)) {
        await until(() => hasDetails(id), slow ? 12000 : 5000);
        // Genery still has to put the new addresses into its menu.
        await sleep(300);
      }
      const item = await until(() => { const entry = menuItem(kind); return entry && entry.getAttribute("aria-disabled") !== "true" ? entry : null; }, 10000);
      if (!item) { closeMenu(); return { ok: false, code: "unavailable", message: "Genery does not offer this format for the shot." }; }

      const before = new Set(dialogs());
      observer = new MutationObserver((records) => {
        const upsell = dialogs().find((dialog) => !before.has(dialog) && !isProgressWindow(dialog) && !dialog.querySelector('[role="menu"]'));
        if (upsell) return current.settle({ ok: false, code: "plan", message: "This format needs Genery Pro. Choose Image, or upgrade on Genery." });
        for (const record of records) for (const node of Array.from(record.addedNodes)) {
          const problem = FAILURE.exec(node.textContent || "");
          if (problem && (node.textContent || "").length < 400) return current.settle({ ok: false, code: "failed", message: `Genery: ${problem[0].trim()}` });
        }
      });
      observer.observe(document.body, { childList: true, subtree: true });
      timer = setTimeout(() => current.settle({ ok: false, code: "timeout", message: "Genery did not finish the download in time." }), slow ? 300000 : 60000);
      /** @type {HTMLElement} */ (item).click();
      // The download goes on by itself, so give the page back right away.
      await sleep(60);
      giveBack();
      return await result;
    } finally {
      clearTimeout(timer);
      observer?.disconnect();
      giveBack();
      job = null;
    }
  }

  // Search through the site's own box, so its rules for guests stay in force.
  // The text itself is typed by the host, because the box ignores scripted keys.
  async function focusSearch() {
    const input = /** @type {HTMLInputElement|null} */ (await until(() => Array.from(document.querySelectorAll('input[name="search-input"]')).find(visible), 10000));
    if (!input) return false;
    // React clears anything typed before it has taken over the server-rendered box.
    await until(() => Object.keys(input).some((key) => key.startsWith("__reactProps")), 8000);
    input.focus();
    input.select();
    return document.activeElement === input;
  }

  /** Opens Genery's own login dialog. Its button ignores clicks until the page has started up. */
  async function login() {
    const dialogOpen = () => document.querySelector('[role="dialog"] input[type="password"]');
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (dialogOpen()) return true;
      const button = /** @type {HTMLElement|null} */ (await until(() => {
        const found = loginButton();
        return found && Object.keys(found).some((key) => key.startsWith("__reactProps")) ? found : null;
      }, 8000));
      if (!button) return false;
      button.click();
      if (await until(dialogOpen, 3000)) return true;
    }
    return false;
  }

  /** Uses "Log out" in Genery's account menu, which ends the session and loads a new page. */
  async function logout() {
    const entry = () => Array.from(document.querySelectorAll('[role="menuitem"]')).find((item) => /^log out$/i.test(item.textContent.trim()));
    document.documentElement.classList.add("eagle-saving");
    for (let attempt = 0; attempt < 3; attempt += 1) {
      /** @type {HTMLElement|null} */ (document.querySelector('.main-layout-header button[aria-label="Account"]'))?.click();
      const item = /** @type {HTMLElement|null} */ (await until(entry, 3000));
      if (item) { item.click(); return true; }
    }
    document.documentElement.classList.remove("eagle-saving");
    return false;
  }

  page.__eagleGenery = {
    /** True when saving this shot has to scroll the page. */
    mustScroll(id) { return !findCard(id) && positions.has(id); },
    save,
    focusSearch,
    cancel() { job?.settle({ ok: false, code: "cancelled", message: "Cancelled." }); },
    login,
    logout,
    locationChanged() { setClean(); reportAccount(); },
    setSelection(ids) {
      selected.clear();
      for (const id of ids) selected.add(id);
      selectionChanged();
    },
    setState(id, state) { states.set(id, state); renderQuick(); renderMarks(); },
  };
  // Electron exposes this API without the browser prompt behind it, so "Continue With Google" would
  // wait forever. Without it Genery uses its normal redirect to Google's sign-in page.
  delete (/** @type {any} */ (window)).IdentityCredential;
  repairColours();
  setClean();
  reportAccount();
  setInterval(() => { reportAccount(); void checkEnd(false); }, 1000);
  return true;
}

const call = (method, args) => `window.__eagleGenery ? window.__eagleGenery.${method}(${args.map((value) => JSON.stringify(value)).join(",")}) : null`;

module.exports = {
  getInstallScript: () => `(${installGenery.toString()})()`,
  getSaveScript: (id, kind) => call("save", [id, kind]),
  getMustScrollScript: (id) => call("mustScroll", [id]),
  getFocusSearchScript: () => call("focusSearch", []),
  getCancelScript: () => call("cancel", []),
  getLogoutScript: () => call("logout", []),
  getLoginScript: () => call("login", []),
  getLocationScript: () => call("locationChanged", []),
  getSelectionScript: (ids) => call("setSelection", [ids]),
  getStateScript: (id, state) => call("setState", [id, state]),
};
