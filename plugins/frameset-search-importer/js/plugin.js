/* global AbortController */
"use strict";

const { URL, fileURLToPath } = require("node:url");
const modulePath = (name) => fileURLToPath(new URL(`js/${name}.js`, document.baseURI));

const { searchFrameSet } = require(modulePath("frameset-bridge"));
const { dedupeFrameSetResults } = require(modulePath("native-results"));
const { createResultsView } = require(modulePath("native-results-view"));
const { createImportQueue } = require(modulePath("import-queue"));
const { importFrameSetFrame, getCurrentTargetFolderIds } = require(modulePath("eagle-importer"));
const { DEFAULT_SETTINGS, normalizeSettings, loadSettings, saveSettings, buildImportTags } = require(modulePath("settings"));

const searchForm = document.getElementById("searchForm");
const searchInput = /** @type {HTMLInputElement} */ (document.getElementById("searchInput"));
const searchButton = /** @type {HTMLButtonElement} */ (document.getElementById("searchButton"));
const settingsButton = document.getElementById("settingsButton");
const settingsPanel = document.getElementById("settingsPanel");
const addFrameSetTag = /** @type {HTMLInputElement} */ (document.getElementById("addFrameSetTag"));
const addSearchTag = /** @type {HTMLInputElement} */ (document.getElementById("addSearchTag"));
const resetSettingsButton = document.getElementById("resetSettingsButton");
const clearHistoryButton = /** @type {HTMLButtonElement} */ (document.getElementById("clearHistoryButton"));
const resultsPanel = document.getElementById("resultsPanel");
const resultsFooter = /** @type {HTMLButtonElement} */ (document.getElementById("resultsFooter"));
const refreshButton = /** @type {HTMLButtonElement} */ (document.getElementById("refreshSearchButton"));
const SEARCH_KEY = "frameset-search-importer:last-query";
const sessionStatus = document.getElementById("sessionStatus");
const importCounts = document.getElementById("importCounts");
const resultsGrid = document.getElementById("resultsGrid");
const emptyState = document.getElementById("emptyState");
const emptyTitle = document.getElementById("emptyTitle");
const emptyMessage = document.getElementById("emptyMessage");
const resultCount = document.getElementById("resultCount");
const resultsTitle = document.getElementById("resultsTitle");
const resultsSubtitle = document.getElementById("resultsSubtitle");

let pluginReady = false;
let currentResults = [];
let currentPage = 0;
let hasMore = false;
let loadingPage = false;
let failed = false;
let emptyPages = 0;
let controller;
let searchTerm = "";
let settings = { ...DEFAULT_SETTINGS };
try { settings = loadSettings(localStorage); } catch (_error) { /* session defaults */ }

function setStatus(message, error = false) {
  sessionStatus.textContent = message;
  sessionStatus.className = error ? "error" : "ready";
}

function updateCounts() {
  const { imported, queued, failed } = importQueue.getCounts();
  importCounts.textContent = `Imported ${imported} · Queued ${queued} · Failed ${failed}`;
}

function renderSettings() {
  addFrameSetTag.checked = settings.addFrameSetTag;
  addSearchTag.checked = settings.addSearchTag;
}

function persistSettings() {
  try { saveSettings(localStorage, settings); } catch (_error) { setStatus("Settings apply for this session."); }
}

function saveFrame(frame, action) {
  if (!pluginReady) return;
  const retry = action.classList.contains("retry");
  action.disabled = true;
  action.className = "result-card-action saving";
  action.textContent = "…";
  action.setAttribute("aria-label", "Saving to Eagle");
  const job = {
    ...frame,
    targetFolderIds: getCurrentTargetFolderIds(eagle),
    settings: { ...settings },
    searchTerm,
  };
  return retry ? importQueue.retry(job) : importQueue.enqueue(job);
}

function setFooter(message, clickable = false) {
  resultsFooter.textContent = message;
  resultsFooter.hidden = !message;
  resultsFooter.disabled = !clickable;
}

function nearEnd() {
  return resultsPanel.scrollTop + resultsPanel.clientHeight >= resultsPanel.scrollHeight - 600;
}

function startSearch(query) {
  if (!pluginReady) return;
  if (!query) { setStatus("Enter a Frame Set search term.", true); return; }
  controller?.abort();
  controller = new AbortController();
  searchTerm = query;
  currentResults = [];
  currentPage = 0;
  hasMore = true;
  loadingPage = false;
  failed = false;
  emptyPages = 0;
  refreshButton.disabled = false;
  try { localStorage.setItem(SEARCH_KEY, query); } catch (_error) { /* session only */ }
  resultsView.clear();
  resultsPanel.scrollTop = 0;
  resultsTitle.textContent = query;
  resultsSubtitle.textContent = "Searching Frame Set stills…";
  void loadMore();
}

async function loadMore(force = false) {
  if (!hasMore || loadingPage || (failed && !force)) return;
  const request = controller;
  loadingPage = true;
  failed = false;
  if (!currentResults.length) resultsView.setEmpty(true, "Searching Frame Set…", "Waiting for still frames.");
  setStatus(currentPage ? "Loading more frames…" : "Searching Frame Set…");
  setFooter(currentPage ? "Loading more…" : "");
  try {
    const payload = await searchFrameSet(searchTerm, currentPage + 1, undefined, undefined, request.signal);
    if (request !== controller) return;
    const previousCount = currentResults.length;
    currentResults = dedupeFrameSetResults([...currentResults, ...payload.results]);
    const fresh = currentResults.slice(previousCount);
    emptyPages = fresh.length ? 0 : emptyPages + 1;
    currentPage = payload.currentPage;
    hasMore = payload.hasMore;
    resultsView.append(fresh);
    for (const status of importQueue.getUpdates()) resultsView.updateStatus(status);
    if (!currentResults.length) {
      resultsView.setEmpty(true, hasMore ? "No matching frames on this page" : "No Frame Set results",
        hasMore ? "More pages are available." : "Try a different or broader keyword.");
    }
    resultsSubtitle.textContent = "Save still frames directly into your current Eagle library.";
    setStatus(hasMore ? "Scroll for more frames." : "All available still frames loaded.");
    setFooter(hasMore ? "Load more" : currentResults.length ? "End of results" : "", hasMore);
  } catch (error) {
    if (request !== controller) return;
    failed = true;
    const message = error instanceof Error ? error.message : String(error);
    if (!currentResults.length) resultsView.setEmpty(true, "Frame Set search failed", message);
    setStatus(message, true);
    setFooter("Retry", true);
  } finally {
    if (request === controller) loadingPage = false;
  }
  if (request === controller && hasMore && !failed && emptyPages < 3 && nearEnd()) void loadMore();
}

const resultsView = createResultsView({
  grid: resultsGrid,
  emptyState,
  emptyTitle,
  emptyMessage,
  resultCount,
  onSave: (frame, action) => saveFrame(frame, action),
});

const importQueue = createImportQueue({
  concurrency: 3,
  importer: async (frame) => importFrameSetFrame(eagle, frame, {
    folderIds: await frame.targetFolderIds,
    settings: frame.settings,
    searchTerm: frame.searchTerm,
  }),
  onUpdate: (status) => {
    updateCounts();
    resultsView.updateStatus(status);
    if (status.error) setStatus(status.error, true);
    else if (status.state === "done") setStatus("Imported to Eagle.");
  },
});

for (const control of [addFrameSetTag, addSearchTag]) control.addEventListener("change", () => {
  settings = normalizeSettings({ addFrameSetTag: addFrameSetTag.checked, addSearchTag: addSearchTag.checked });
  persistSettings();
});
settingsButton.addEventListener("click", () => {
  settingsPanel.hidden = !settingsPanel.hidden;
  settingsButton.setAttribute("aria-expanded", String(!settingsPanel.hidden));
});
resetSettingsButton.addEventListener("click", () => { settings = { ...DEFAULT_SETTINGS }; renderSettings(); persistSettings(); });
clearHistoryButton.addEventListener("click", () => { importQueue.clearHistory(); updateCounts(); setStatus("Session history cleared."); });
searchForm.addEventListener("submit", (event) => { event.preventDefault(); startSearch(searchInput.value.trim()); });
refreshButton.addEventListener("click", () => startSearch(searchTerm));
resultsFooter.addEventListener("click", () => void loadMore(true));
resultsPanel.addEventListener("scroll", () => { if (nearEnd()) void loadMore(); }, { passive: true });

window.addEventListener("error", (event) => setStatus(`Plugin error: ${event.error?.message || event.message}`, true));
window.addEventListener("unhandledrejection", (event) => setStatus(`Plugin error: ${event.reason?.message || event.reason}`, true));

renderSettings();
updateCounts();
searchButton.disabled = true;
clearHistoryButton.disabled = true;
if (typeof eagle !== "undefined") {
  eagle.onPluginCreate(() => {
    pluginReady = true;
    searchButton.disabled = false;
    clearHistoryButton.disabled = false;
    setStatus("Ready");
    try { searchInput.value = localStorage.getItem(SEARCH_KEY) || ""; } catch (_error) { /* session only */ }
    if (searchInput.value) startSearch(searchInput.value);
  });
} else {
  setStatus("Eagle is unavailable.", true);
}

module.exports = { buildImportTags };
