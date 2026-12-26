/* global CSS, CSSStyleRule, Element, HTMLAnchorElement, KeyboardEvent, MouseEvent, MutationObserver, URL, crypto, fetch, location, setTimeout, clearTimeout */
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
  const FAILURE = /(Failed to (download|fetch|convert)|Unable to (download|fetch)|Download unavailable|not available yet|GIF is too long)[^.]{0,80}/i;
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

  // --- Selecting and quick save --------------------------------------------
  const selected = new Set();
  let selecting = false;
  const marks = addStyle("");
  addStyle(`
    html.eagle-selecting ${CARD}, html.eagle-selecting ${CARD} * { cursor: copy !important; }
    #eagle-genery-save { position:fixed; z-index:2147483000; display:grid; place-items:center; width:34px; height:34px; padding:0;
      border:1px solid #ffffff99; border-radius:50%; background:#25272de6; color:#fff; font:600 18px/1 sans-serif; cursor:pointer; box-shadow:0 3px 12px #0008; }
    #eagle-genery-save[hidden] { display:none; }
    #eagle-genery-save:hover { background:#5576ff; }
    #eagle-genery-save[data-state=saving] { color:#ffcf8a; }
    #eagle-genery-save[data-state=saved] { background:#28643f; }
    #eagle-genery-save[data-state=error] { background:#71352e; }
  `);

  function renderSelection() {
    const bodies = [...selected].map((id) => `[data-qdrant-id="${CSS.escape(id)}"] .masonry_grid-masonry-card-body`);
    marks.textContent = bodies.length ? `${bodies.join(",")}{box-shadow:0 0 0 4px #5576ff;filter:brightness(.72)}` : "";
  }
  function selectionChanged() {
    renderSelection();
    host.send("selection", { ids: [...selected] });
  }

  document.addEventListener("click", (event) => {
    if (!selecting || !event.isTrusted) return;
    const card = cardOf(event.target);
    if (!card) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const id = idOf(card);
    if (!selected.delete(id)) selected.add(id);
    selectionChanged();
  }, true);

  const states = new Map();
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
    quick.title = { saving: "Saving to Eagle", saved: "Saved to Eagle. Click to save again", error: "Retry save to Eagle" }[state] || "Save to Eagle";
    quick.setAttribute("aria-label", quick.title);
    quick.disabled = state === "saving";
  }
  const hideQuick = () => { quick.hidden = true; hovered = ""; };
  document.addEventListener("mouseover", (event) => {
    if (event.target === quick) return;
    const card = selecting ? null : cardOf(event.target);
    if (!card) return hideQuick();
    const box = card.getBoundingClientRect();
    hovered = idOf(card);
    quick.style.left = `${box.left + box.width / 2 - 17}px`;
    quick.style.top = `${Math.min(box.bottom - 52, window.innerHeight - 44)}px`;
    quick.hidden = false;
    renderQuick();
  }, true);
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

  async function save(id, kind) {
    if (job) return { ok: false, code: "busy", message: "Another save is still running." };
    const card = findCard(id);
    if (!card) return { ok: false, code: "missing", message: "The shot is no longer on this page." };
    /** @type {any} */
    const current = { kind, meta: cardMeta(card) };
    const result = new Promise((resolve) => { current.settle = resolve; });
    job = current;
    let timer;
    let observer;
    try {
      card.scrollIntoView({ block: "center" });
      const body = await until(() => card.querySelector(".masonry_grid-masonry-card-body"), 3000);
      if (!body) return { ok: false, code: "missing", message: "The shot did not load." };
      current.meta = cardMeta(card);
      const box = body.getBoundingClientRect();
      (body.querySelector("img") || body).dispatchEvent(new MouseEvent("contextmenu", {
        bubbles: true, cancelable: true, button: 2, clientX: box.left + box.width / 2, clientY: box.top + box.height / 2,
      }));
      if (!await until(() => menuItem("image"), 3000)) {
        return { ok: false, code: "signin", message: "Genery did not open its download menu. Sign in to Genery, then save again." };
      }
      const item = await until(() => { const entry = menuItem(kind); return entry && entry.getAttribute("aria-disabled") !== "true" ? entry : null; }, 10000);
      if (!item) { closeMenu(); return { ok: false, code: "unavailable", message: "Genery does not offer this format for the shot." }; }

      const before = new Set(dialogs());
      observer = new MutationObserver((records) => {
        const upsell = dialogs().find((dialog) => !before.has(dialog) && !dialog.querySelector('[role="menu"]'));
        if (upsell) return current.settle({ ok: false, code: "plan", message: "This format needs Genery Pro. Choose Image, or upgrade on Genery." });
        for (const record of records) for (const node of Array.from(record.addedNodes)) {
          const problem = FAILURE.exec(node.textContent || "");
          if (problem && (node.textContent || "").length < 400) return current.settle({ ok: false, code: "failed", message: `Genery: ${problem[0].trim()}` });
        }
      });
      observer.observe(document.body, { childList: true, subtree: true });
      const slow = kind === "video" || kind === "gif";
      timer = setTimeout(() => current.settle({ ok: false, code: "timeout", message: "Genery did not finish the download in time." }), slow ? 300000 : 60000);
      /** @type {HTMLElement} */ (item).click();
      return await result;
    } finally {
      clearTimeout(timer);
      observer?.disconnect();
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

  page.__eagleGenery = {
    save,
    focusSearch,
    cancel() { job?.settle({ ok: false, code: "cancelled", message: "Cancelled." }); },
    setSelecting(value) {
      selecting = Boolean(value);
      document.documentElement.classList.toggle("eagle-selecting", selecting);
      if (selecting) hideQuick();
    },
    setSelection(ids) {
      selected.clear();
      for (const id of ids) selected.add(id);
      selectionChanged();
    },
    setState(id, state) { states.set(id, state); renderQuick(); },
  };
  repairColours();
  return true;
}

const call = (method, args) => `window.__eagleGenery ? window.__eagleGenery.${method}(${args.map((value) => JSON.stringify(value)).join(",")}) : null`;

module.exports = {
  getInstallScript: () => `(${installGenery.toString()})()`,
  getSaveScript: (id, kind) => call("save", [id, kind]),
  getFocusSearchScript: () => call("focusSearch", []),
  getCancelScript: () => call("cancel", []),
  getSelectingScript: (value) => call("setSelecting", [value]),
  getSelectionScript: (ids) => call("setSelection", [ids]),
  getStateScript: (id, state) => call("setState", [id, state]),
};
