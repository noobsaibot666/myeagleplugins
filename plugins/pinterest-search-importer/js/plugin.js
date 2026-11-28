"use strict";

const { URL, fileURLToPath, pathToFileURL } = require("node:url");
const path = require("node:path");
const {
  buildSearchUrl,
  validateImportMessage,
  getInjectedCardScript,
  getCollectResultsScript,
  getAdvanceResultsScript,
} = require(fileURLToPath(new URL("js/pinterest-bridge.js", document.baseURI)));
const { dedupePinterestResults } = require(fileURLToPath(new URL("js/native-results.js", document.baseURI)));
const { getSearchApiScript, getSimilarApiScript, parseSearchApiResult } = require(fileURLToPath(new URL("js/pinterest-api.js", document.baseURI)));
const { createSessionState, reduceSessionState } = require(fileURLToPath(new URL("js/session-state.js", document.baseURI)));
const { createResultsView } = require(fileURLToPath(new URL("js/native-results-view.js", document.baseURI)));

const { importPin, getCurrentTargetFolderIds } = require(
  fileURLToPath(new URL("js/eagle-importer.js", document.baseURI)),
);
const { createImportQueue } = require(
  fileURLToPath(new URL("js/import-queue.js", document.baseURI)),
);
const {
  DEFAULT_SETTINGS,
  normalizeSettings,
  loadSettings,
  saveSettings,
} = require(fileURLToPath(new URL("js/settings.js", document.baseURI)));

/** @typedef {HTMLElement & {src: string, loadURL: (url: string) => Promise<void>, getURL: () => string, executeJavaScript: (script: string) => Promise<unknown>, send: (channel: string, status: object) => void}} PinterestWebview */
const searchForm = document.getElementById("searchForm");
const searchInput = /** @type {HTMLInputElement} */ (
  document.getElementById("searchInput")
);
const searchButton = /** @type {HTMLButtonElement} */ (
  document.getElementById("searchButton")
);
const importStatus = document.getElementById("importStatus");
const importCounts = document.getElementById("importCounts");
const clearHistoryButton = /** @type {HTMLButtonElement} */ (
  document.getElementById("clearHistoryButton")
);
const settingsButton = /** @type {HTMLButtonElement} */ (
  document.getElementById("settingsButton")
);
const openPinterestButton = document.getElementById("openPinterestButton");
const sessionAction = document.getElementById("sessionAction");
const sessionStatus = document.getElementById("sessionStatus");
const signInPanel = document.getElementById("signInPanel");
const resultsGrid = document.getElementById("resultsGrid");
const resultsPanel = document.getElementById("resultsPanel");
const emptyState = document.getElementById("emptyState");
const emptyTitle = document.getElementById("emptyTitle");
const emptyMessage = document.getElementById("emptyMessage");
const resultsTitle = document.getElementById("resultsTitle");
const resultsSubtitle = document.getElementById("resultsSubtitle");
const resultCount = document.getElementById("resultCount");
const resultsFooter = /** @type {HTMLButtonElement} */ (document.getElementById("resultsFooter"));
const pinterestView = /** @type {PinterestWebview} */ (
  document.getElementById("pinterestView")
);
let pluginReady = false;
let sessionState = createSessionState();
const refreshButton = /** @type {HTMLButtonElement} */ (document.getElementById("refreshSearchButton"));
const backButton = document.getElementById("backToSearchButton");
const SEARCH_KEY = "pinterest-search-importer:last-query";

/** @typedef {ReturnType<typeof createSearch>} Search */
function createSearch(query, pin = null) {
  return {
    query, pin, results: [], bookmark: /** @type {string|null} */ (null),
    seenBookmarks: new Set(), mode: "api", loading: false, failed: false, done: false,
    scrollTop: 0, emptyPages: 0,
  };
}
/** @type {Search|null} */
let activeSearch = null;
/** @type {Search|null} */
let keywordSearch = null;
let guestNavigation = null;

/** @param {string} text @param {boolean} [clickable] */
function setFooter(text, clickable = false) {
  if (!resultsFooter) return;
  resultsFooter.hidden = !text;
  resultsFooter.textContent = text;
  resultsFooter.disabled = !clickable;
}
let settings = { ...DEFAULT_SETTINGS };
try {
  settings = loadSettings(localStorage);
} catch (_error) {
  // Preferences still work for this session if storage is unavailable.
}
const settingsPanel = document.getElementById("settingsPanel");
const imageVariant = /** @type {HTMLSelectElement} */ (
  document.getElementById("imageVariant")
);
const addPinterestTag = /** @type {HTMLInputElement} */ (
  document.getElementById("addPinterestTag")
);
const addSearchTag = /** @type {HTMLInputElement} */ (
  document.getElementById("addSearchTag")
);
const openPinAfterImport = /** @type {HTMLInputElement} */ (
  document.getElementById("openPinAfterImport")
);

const resultsView = resultsGrid ? createResultsView({
  altText: "Pinterest result",
  grid: resultsGrid,
  emptyState,
  emptyTitle,
  emptyMessage,
  resultCount,
  onSave: (pin, action) => savePin(pin, action),
  onSimilar: (pin) => startSearch(activeSearch?.query || "", pin),
}) : null;

function renderSessionState() {
  if (!sessionStatus) return;
  sessionStatus.textContent = sessionState.status === "authenticated" ? "Pinterest connected" : sessionState.status === "required" ? "Sign in required" : "Checking session…";
  sessionStatus.className = sessionState.status;
  if (sessionAction) {
    sessionAction.hidden = sessionState.status !== "required";
    sessionAction.textContent = "Sign in";
  }
}

function applySessionEvent(event) {
  sessionState = reduceSessionState(sessionState, event);
  renderSessionState();
}

async function savePin(pin, action) {
  if (!pluginReady) return;
  const job = { ...pin, targetFolderIds: getCurrentTargetFolderIds(eagle), settings: { ...settings }, searchTerm: activeSearch?.query || "" };
  const retry = action.classList.contains("retry");
  action.disabled = true;
  action.className = "result-card-action saving";
  action.textContent = "…";
  action.setAttribute("aria-label", "Saving to Eagle");
  action.title = "Saving to Eagle";
  await (retry ? importQueue.retry(job) : importQueue.enqueue(job));
}

function renderSettings() {
  imageVariant.value = settings.imageVariant;
  addPinterestTag.checked = settings.addPinterestTag;
  addSearchTag.checked = settings.addSearchTag;
  openPinAfterImport.checked = settings.openPinAfterImport;
}

function persistSettings() {
  try {
    if (saveSettings(localStorage, settings)) return;
  } catch (_error) {
    // Access to localStorage itself can fail in some host configurations.
  }
  setStatus("Settings apply for this session; local storage is unavailable.");
}

for (const control of [
  imageVariant,
  addPinterestTag,
  addSearchTag,
  openPinAfterImport,
]) {
  control?.addEventListener("change", () => {
    settings = normalizeSettings({
      imageVariant: imageVariant.value,
      addPinterestTag: addPinterestTag.checked,
      addSearchTag: addSearchTag.checked,
      openPinAfterImport: openPinAfterImport.checked,
    });
    persistSettings();
  });
}
settingsButton?.addEventListener("click", () => {
  settingsPanel.hidden = !settingsPanel.hidden;
  settingsButton.setAttribute("aria-expanded", String(!settingsPanel.hidden));
});
document
  .getElementById("resetSettingsButton")
  ?.addEventListener("click", () => {
    settings = { ...DEFAULT_SETTINGS };
    renderSettings();
    persistSettings();
  });
renderSettings();

const importQueue = createImportQueue({
  concurrency: 3,
  importer: async (pin) => {
    const job =
      /** @type {import("./pinterest-bridge").PinterestPin & {targetFolderIds: Promise<string[]>, settings: import("./settings").ImportSettings, searchTerm: string}} */ (
        pin
      );
    return importPin(eagle, job, {
      folderIds: await job.targetFolderIds,
      settings: job.settings,
      searchTerm: job.searchTerm,
    });
  },
  onUpdate: (status) => {
    updateCounts();
    resultsView?.updateStatus(status);
    sendStatus(status);
    if (status.error) setStatus(status.error);
    else if (status.state === "done") setStatus("Imported to Eagle.");
  },
});

function updateCounts() {
  const { imported, queued, failed } = importQueue.getCounts();
  if (importCounts) {
    importCounts.textContent = `Imported ${imported} · Queued ${queued} · Failed ${failed}`;
  }
}

/** @param {object} status */
function sendStatus(status) {
  if (!pluginReady || !isPinterestPage()) return;
  try {
    pinterestView.send("eagle-pinterest-import-status", status);
  } catch (_error) {
    // The guest may be reloading; the native grid already received the update.
  }
}

clearHistoryButton?.addEventListener("click", () => {
  if (!pluginReady) return;
  importQueue.clearHistory();
  updateCounts();
  setStatus("Session history cleared.");
});

function setStatus(text) {
  if (importStatus) importStatus.textContent = text;
}

function supportsWebview() {
  return (
    pinterestView &&
    typeof pinterestView.loadURL === "function" &&
    typeof pinterestView.executeJavaScript === "function" &&
    typeof pinterestView.send === "function"
  );
}

function isPinterestPage() {
  try {
    const url = new URL(pinterestView.getURL());
    return (
      url.protocol === "https:" && /(^|\.)pinterest\.com$/.test(url.hostname)
    );
  } catch (_error) {
    return false;
  }
}

/** Bound host calls as well as the fetch running inside the webview. */
async function withTimeout(operation, timeout = 15000) {
  let timer;
  try {
    return await Promise.race([operation, new Promise((_resolve, reject) => {
      timer = window.setTimeout(() => reject(new Error("Pinterest did not respond in time.")), timeout);
    })]);
  } finally {
    window.clearTimeout(timer);
  }
}

function needsMoreResults() {
  const panel = /** @type {HTMLElement} */ (resultsPanel);
  return panel && panel.scrollTop + panel.clientHeight >= panel.scrollHeight - Math.max(panel.clientHeight, 600);
}

function appendResults(state, results) {
  const count = state.results.length;
  state.results = dedupePinterestResults([...state.results, ...results]);
  resultsView?.append(state.results.slice(count));
  for (const status of importQueue.getUpdates()) resultsView?.updateStatus(status);
  return state.results.length - count;
}

function renderSearch(state) {
  resultsView?.clear();
  resultsView?.append(state.results);
  for (const status of importQueue.getUpdates()) resultsView?.updateStatus(status);
  if (resultsPanel) resultsPanel.scrollTop = state.scrollTop;
  if (resultsTitle) resultsTitle.textContent = state.pin ? "Similar Pins" : state.query;
  if (resultsSubtitle) resultsSubtitle.textContent = state.pin?.title || "Save Pins to your current Eagle library.";
  if (backButton) backButton.hidden = !state.pin;
  refreshButton.disabled = false;
  renderSearchStatus(state);
}

function renderSearchStatus(state) {
  if (state.loading) {
    if (!state.results.length) resultsView?.setEmpty(true, state.pin ? "Finding similar Pins…" : "Searching Pinterest…", "Waiting for Pinterest results.");
    setFooter(state.results.length ? "Loading more…" : "");
    return;
  }
  if (state.failed) {
    const signIn = sessionState.status === "required";
    if (!state.results.length) resultsView?.setEmpty(true, signIn ? "Sign in to Pinterest" : "Couldn’t load Pinterest results",
      signIn ? "Sign in above, then retry your search." : "Check your connection and try again.");
    setFooter("Retry", true);
    return;
  }
  if (!state.results.length) {
    resultsView?.setEmpty(true, state.done ? (state.pin ? "No similar Pins found" : "No Pinterest results") : "No matching Pins on this page",
      state.done ? (state.pin ? "Go back and try another Pin." : "Try a different or broader keyword.") : "More pages are available.");
  }
  setFooter(state.done ? (state.results.length ? "End of results" : "") : "Load more", !state.done);
}

function isCurrent(state) {
  return state === activeSearch && (!signInPanel || signInPanel.hidden);
}

async function loadPinterestPage(state, advance = false) {
  const url = buildSearchUrl(state.query);
  if (advance && isPinterestPage() && new URL(pinterestView.getURL()).searchParams.get("q") === state.query) {
    await withTimeout(pinterestView.executeJavaScript(getAdvanceResultsScript()));
  } else {
    await withTimeout(pinterestView.loadURL(url));
  }
  // The page can finish navigation before its lazy-loaded Pin cards appear.
  for (let attempt = 0; attempt < 8 && isCurrent(state); attempt++) {
    if (attempt || advance) await new Promise((resolve) => window.setTimeout(resolve, 500));
    if (!isCurrent(state)) return;
    if (!isPinterestPage()) throw new Error("Pinterest disconnected.");
    const location = new URL(pinterestView.getURL());
    const isSearchPage = location.pathname.startsWith("/search/pins") && location.searchParams.get("q") === state.query;
    if (!isSearchPage && !/^\/(login|challenge|auth)(?:\/|$)/.test(location.pathname)) throw new Error("Pinterest changed pages.");
    const payload = /** @type {{results?: unknown[], authenticated?: boolean, required?: boolean}} */ (
      await withTimeout(pinterestView.executeJavaScript(getCollectResultsScript()))
    );
    if (!isCurrent(state)) return;
    if (pinterestView.getURL() !== location.href) continue;
    if (payload?.required || !isSearchPage) {
      applySessionEvent({ type: "probe", required: true });
      throw new Error("Sign in to Pinterest to continue.");
    }
    if (payload?.results?.length && appendResults(state, payload.results)) {
      applySessionEvent({ type: "probe", authenticated: true });
      state.emptyPages = 0;
      return;
    }
  }
  if (!isCurrent(state)) return;
  if (!state.results.length) throw new Error("The Pinterest page did not return any Pins.");
  // Lazy rendering and duplicate cards are normal when handing off from JSON.
  // The page has no reliable end marker, so leave manual pagination available.
  state.emptyPages++;
}

async function loadMore(state, force = false) {
  if (!isCurrent(state) || state.loading || state.done || (state.failed && !force)) return;
  const retrying = state.failed;
  state.failed = false;
  state.loading = true;
  renderSearchStatus(state);
  try {
    if (!supportsWebview()) {
      if (openPinterestButton) openPinterestButton.hidden = false;
      throw new Error("Pinterest is unavailable in this Eagle version.");
    }
    if (state.mode === "dom") {
      await loadPinterestPage(state, !retrying);
    } else {
      if (!isPinterestPage()) {
        if (!guestNavigation) guestNavigation = withTimeout(pinterestView.loadURL(buildSearchUrl(state.query))).finally(() => { guestNavigation = null; });
        await guestNavigation;
      }
      if (!isCurrent(state)) return;
      if (!isPinterestPage()) throw new Error("Pinterest disconnected.");
      const script = state.pin ? getSimilarApiScript(state.pin.pinId, state.bookmark) : getSearchApiScript(state.query, state.bookmark);
      const page = parseSearchApiResult(await withTimeout(pinterestView.executeJavaScript(script)));
      if (!isCurrent(state)) return;
      if (page.status === 401 || (page.ok && !page.authenticated && (page.rawCount || page.signedOut)) ||
        (state.pin && page.status === 403 && !page.authenticated)) {
        applySessionEvent({ type: "probe", required: true });
        throw new Error("Sign in to Pinterest to continue.");
      }
      if (!page.ok) {
        if (state.pin || page.status === 429) throw new Error("Pinterest search is temporarily unavailable.");
        state.mode = "dom";
        await loadPinterestPage(state);
      } else {
        if (page.authenticated) applySessionEvent({ type: "probe", authenticated: true });
        const added = appendResults(state, page.results);
        state.done = page.done || state.seenBookmarks.has(page.bookmark);
        state.bookmark = page.bookmark;
        if (page.bookmark) state.seenBookmarks.add(page.bookmark);
        state.emptyPages = added ? 0 : state.emptyPages + 1;
      }
    }
  } catch (_error) {
    state.failed = true;
  } finally {
    state.loading = false;
    if (isCurrent(state)) renderSearchStatus(state);
  }
  if (isCurrent(state) && state.mode === "api" && !state.failed && !state.done && state.emptyPages < 3 && needsMoreResults()) {
    window.setTimeout(() => { if (isCurrent(state)) void loadMore(state); }, 0);
  }
}

function startSearch(query, pin = null) {
  if (!pluginReady || searchButton.disabled || !query || (signInPanel && !signInPanel.hidden)) return;
  if (activeSearch === keywordSearch && keywordSearch && pin && resultsPanel) keywordSearch.scrollTop = resultsPanel.scrollTop;
  const state = createSearch(query, pin);
  activeSearch = state;
  if (!pin) {
    keywordSearch = state;
    try { localStorage.setItem(SEARCH_KEY, query); } catch (_error) { /* session only */ }
  }
  renderSearch(state);
  return loadMore(state);
}

searchForm?.addEventListener("submit", (event) => {
  event.preventDefault();
  const query = searchInput.value.trim();
  if (query) return startSearch(query);
  setStatus("Enter a Pinterest search term.");
});
refreshButton.addEventListener("click", () => {
  if (activeSearch) startSearch(activeSearch.query, activeSearch.pin);
});
backButton?.addEventListener("click", () => {
  if (!keywordSearch) return;
  activeSearch = keywordSearch;
  searchInput.value = keywordSearch.query;
  renderSearch(keywordSearch);
  if (!keywordSearch.results.length) void loadMore(keywordSearch);
});
resultsFooter?.addEventListener("click", () => {
  if (activeSearch) void loadMore(activeSearch, true);
});
resultsPanel?.addEventListener("scroll", () => {
  if (activeSearch && (activeSearch.mode === "api" || !activeSearch.emptyPages) && needsMoreResults()) return loadMore(activeSearch);
}, { passive: true });

sessionAction?.addEventListener("click", () => {
  if (signInPanel) signInPanel.hidden = false;
  pinterestView?.classList.add("visible");
  pinterestView?.setAttribute("aria-hidden", "false");
  void withTimeout(pinterestView.loadURL("https://www.pinterest.com/login/")).catch(() => {
    setStatus("Couldn’t open Pinterest sign-in.");
  });
});
document.getElementById("closeSignInButton")?.addEventListener("click", () => {
  if (signInPanel) signInPanel.hidden = true;
  pinterestView?.classList.remove("visible");
  pinterestView?.setAttribute("aria-hidden", "true");
  if (activeSearch) startSearch(activeSearch.query, activeSearch.pin);
});

openPinterestButton?.addEventListener("click", async () => {
  if (!pluginReady) return;
  try {
    await eagle.shell.openExternal(
      searchInput?.value.trim()
        ? buildSearchUrl(searchInput.value)
        : "https://www.pinterest.com/",
    );
  } catch (_error) {
    setStatus("Pinterest could not be opened.");
  }
});

pinterestView?.addEventListener("did-finish-load", async () => {
  if (!pluginReady || !supportsWebview() || !isPinterestPage()) return;
  try {
    await withTimeout(pinterestView.executeJavaScript(getInjectedCardScript()));
    sendStatus({ history: importQueue.getUpdates() });
  } catch (_error) { /* Native results work independently of the guest controls. */ }
});

pinterestView?.addEventListener("ipc-message", async (event) => {
  if (!pluginReady || !isPinterestPage()) return;
  const ipc = /** @type {Event & {channel?: string, args?: unknown[]}} */ (
    event
  );
  if (ipc.channel !== "eagle-pinterest-import") return;
  const envelope =
    /** @type {{type?: string, payload?: unknown, retry?: boolean}} */ (
      ipc.args?.[0]
    );
  if (!envelope || envelope.type !== "eagle-pinterest-import") return;
  const pin = validateImportMessage(envelope.payload);
  if (!pin) return;
  // Capture the destination now without awaiting it, so queued jobs keep
  // click order and cannot drift into a folder selected later.
  const job = {
    ...pin,
    targetFolderIds: getCurrentTargetFolderIds(eagle),
    settings: { ...settings },
    searchTerm: new URL(pinterestView.getURL()).searchParams.get("q") || "",
  };
  await (envelope.retry === true
    ? importQueue.retry(job)
    : importQueue.enqueue(job));
});

if (searchButton) searchButton.disabled = true;
if (clearHistoryButton) clearHistoryButton.disabled = true;
updateCounts();
renderSessionState();

if (typeof eagle !== "undefined") {
  eagle.onPluginCreate((plugin) => {
    // Configure isolation and an absolute file URL before creating the guest.
    pinterestView?.setAttribute(
      "webpreferences",
      "contextIsolation=yes,nodeIntegration=no,sandbox=yes",
    );
    pinterestView?.setAttribute(
      "preload",
      pathToFileURL(path.join(plugin.path, "js", "webview-preload.js")).href,
    );
    pluginReady = true;
    if (clearHistoryButton) clearHistoryButton.disabled = false;
    const enableSearch = () => {
      if (searchButton) searchButton.disabled = false;
      let query;
      try { query = localStorage.getItem(SEARCH_KEY); } catch (_error) { /* session only */ }
      if (query) {
        searchInput.value = query;
        void startSearch(query);
      }
    };
    if (supportsWebview()) {
      pinterestView.addEventListener("dom-ready", enableSearch, { once: true });
      pinterestView.src = "about:blank";
    } else {
      setStatus("This Eagle version could not open the Pinterest session.");
      if (openPinterestButton) openPinterestButton.hidden = false;
    }
  });
} else {
  setStatus("Eagle is unavailable.");
}
