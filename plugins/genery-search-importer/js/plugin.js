"use strict";

const path = require("node:path");
const { URL, fileURLToPath, pathToFileURL } = require("node:url");
const modulePath = (name) => fileURLToPath(new URL(`js/${name}.js`, document.baseURI));

const { ORIGIN, isGeneryUrl, techniqueUrl, describeLocation } = require(modulePath("genery-bridge"));
const { GROUPS, listTechniques } = require(modulePath("techniques"));
const guest = require(modulePath("guest-script"));
const { createIncomingFiles } = require(modulePath("incoming-files"));
const { createBatchRunner } = require(modulePath("batch-runner"));
const { getTargetFolders, importFile } = require(modulePath("eagle-importer"));
const { DEFAULT_SETTINGS, normalizeSettings, loadSettings, saveSettings } = require(modulePath("settings"));

const byId = (id) => /** @type {any} */ (document.getElementById(id));
const view = byId("generyView");
const searchInput = byId("searchInput");
const statusLabel = byId("status");
const tagControls = ["addGeneryTag", "addTechniqueTags", "addSearchTag"];

let settings = { ...DEFAULT_SETTINGS };
try { settings = loadSettings(localStorage); } catch (_error) { /* session defaults */ }
let group = "all";
let place = describeLocation("");
/** @type {string[]} */
let selection = [];
let selecting = false;
let viewReady = false;
const totals = { saved: 0, failed: 0 };
/** Folders captured when a download was started from Genery's own menu. */
const intentFolders = new Map();
/** Batch saves waiting for their file to reach Eagle, by transfer id. */
const waiting = new Map();
/** Imports that finished before the batch learned its transfer id. */
const settled = new Map();
/** @type {any} */
let activeJob = null;

function setStatus(message, error = false) {
  statusLabel.textContent = message;
  statusLabel.title = message;
  statusLabel.classList.toggle("error", error);
}

async function runInPage(script) {
  if (!viewReady || !isGeneryUrl(view.getURL())) return null;
  return view.executeJavaScript(script);
}
const tellPage = (script) => { runInPage(script).catch(() => { /* the page is navigating */ }); };

// --- Rendering ---------------------------------------------------------------
function renderTechniques() {
  byId("techniqueGroups").replaceChildren(...GROUPS.map(({ id, label }) => {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = `${label} ${listTechniques(id).length}`;
    button.setAttribute("aria-pressed", String(id === group));
    button.addEventListener("click", () => { group = id; renderTechniques(); });
    return button;
  }));
  const techniques = listTechniques(group, byId("techniqueFilter").value);
  const items = techniques.map(({ slug, name }) => {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = name;
    button.dataset.slug = slug;
    button.addEventListener("click", () => navigate(techniqueUrl(slug)));
    return button;
  });
  byId("techniqueList").replaceChildren(...(items.length
    ? items
    : [Object.assign(document.createElement("p"), { textContent: "No technique matches." })]));
  markTechnique();
}

function markTechnique() {
  for (const button of byId("techniqueList").querySelectorAll("button")) {
    if (button.dataset.slug === place.technique) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  }
}

function renderActions() {
  const running = batch.isRunning();
  byId("selectButton").disabled = !viewReady;
  byId("selectButton").setAttribute("aria-pressed", String(selecting));
  byId("clearButton").hidden = !selection.length;
  byId("selectionCount").textContent = selection.length
    ? `${selection.length} selected`
    : selecting ? "Click shots to select them." : "Hover a shot and press ↓, or select several.";
  byId("saveButton").disabled = !selection.length || running;
  byId("cancelButton").hidden = !running;
  byId("counts").textContent = `Saved ${totals.saved} · Failed ${totals.failed}`;
}

function renderSettings() {
  for (const key of tagControls) byId(key).checked = settings[key];
  byId("formatSelect").value = settings.format;
}

async function refreshTarget() {
  const target = await getTargetFolders(eagle);
  byId("targetLabel").textContent = `Saving to: ${target.label}`;
  byId("targetLabel").title = target.label;
  return target;
}

function showMessage(text, retry = false) {
  byId("viewMessage").hidden = !text;
  byId("viewMessageText").textContent = text;
  byId("retryButton").hidden = !retry;
}

// --- Navigation --------------------------------------------------------------
function navigate(url) {
  // loadURL rejects when a newer navigation replaces it; did-fail-load reports real errors.
  return view.loadURL(url).then(() => true, () => false);
}

function locationChanged() {
  const next = describeLocation(view.getURL());
  if (next.pageKey !== place.pageKey && selection.length) tellPage(guest.getSelectionScript([]));
  if (next.pageKey !== place.pageKey) selection = [];
  place = next;
  if (place.searchTerm) searchInput.value = place.searchTerm;
  byId("backButton").disabled = !view.canGoBack();
  byId("forwardButton").disabled = !view.canGoForward();
  markTechnique();
  renderActions();
}

async function search(query) {
  if (!viewReady || !query) return;
  // On a technique or title page Genery's box only searches inside that page.
  if (!/^\/(gallery|search)?$/.test(new URL(view.getURL()).pathname) || !place.onGenery) await navigate(`${ORIGIN}/gallery`);
  view.focus();
  const found = await runInPage(guest.getInstallScript()).then(() => runInPage(guest.getFocusSearchScript())).catch(() => false);
  if (!found) { setStatus("Genery's search box did not load. Reload and try again.", true); return; }
  await view.insertText(query);
  // Give the page a moment to take over the text before submitting it.
  await new Promise((resolve) => window.setTimeout(resolve, 300));
  view.sendInputEvent({ type: "keyDown", keyCode: "Return" });
  view.sendInputEvent({ type: "char", keyCode: "\r" });
  view.sendInputEvent({ type: "keyUp", keyCode: "Return" });
}

// --- Saving --------------------------------------------------------------------
function settleTransfer(id, result) {
  const resolve = waiting.get(id);
  waiting.delete(id);
  if (resolve) return resolve(result);
  settled.set(id, result);
  // Manual downloads have no batch to collect their result.
  if (settled.size > 50) settled.delete(settled.keys().next().value);
}

const waitForTransfer = (id) => new Promise((resolve) => {
  if (settled.has(id)) { resolve(settled.get(id)); settled.delete(id); } else waiting.set(id, resolve);
});

const incoming = createIncomingFiles({
  onFile: async (file) => {
    const fromBatch = activeJob?.format === file.kind && activeJob.itemId === file.meta.itemId ? activeJob : null;
    const folders = fromBatch ? fromBatch.folders : intentFolders.get(file.kind) || getTargetFolders(eagle);
    if (!fromBatch) intentFolders.delete(file.kind);
    try {
      await importFile(eagle, file, { folderIds: (await folders).ids, settings: fromBatch?.settings || settings });
      totals.saved += 1;
      setStatus(`Saved ${file.name} to Eagle.`);
      settleTransfer(file.id, { ok: true });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      totals.failed += 1;
      setStatus(`${file.name}: ${message}`, true);
      settleTransfer(file.id, { ok: false, code: "failed", message });
    }
    renderActions();
  },
  onError: ({ id, message }) => {
    totals.failed += 1;
    setStatus(message, true);
    settleTransfer(id, { ok: false, code: "failed", message });
    renderActions();
  },
});

const batch = createBatchRunner({
  saveOne: async (job) => {
    // A page that navigates away never answers, so leaving it has to end the save.
    const left = new Promise((resolve) => {
      activeJob = { ...job, leave: () => resolve({ ok: false, code: "cancelled", message: "The page changed before the shot was saved." }) };
    });
    try {
      const saving = runInPage(guest.getSaveScript(job.itemId, job.format)).catch(() => null);
      const result = /** @type {any} */ (await Promise.race([saving, left]))
        || { ok: false, code: "failed", message: "Genery is not ready. Reload and try again." };
      if (!result.ok) { totals.failed += 1; return result; }
      return await waitForTransfer(result.id);
    } finally {
      activeJob = null;
    }
  },
  onUpdate: ({ job, state, message, done, failed, total, finished }) => {
    if (finished) {
      if (total > 1 && !failed) setStatus(`Saved ${done} shots to Eagle.`);
      else if (total > 1) setStatus(`Saved ${done} of ${total}. ${statusLabel.textContent}`, true);
    } else {
      tellPage(guest.getStateScript(job.itemId, state));
      if (state === "saving") setStatus(`Saving ${done + failed + 1} of ${total}…`);
      // Shots that did not save stay selected, so Save selected retries just those.
      if (state === "saved" && selection.includes(job.itemId)) {
        tellPage(guest.getSelectionScript(selection.filter((id) => id !== job.itemId)));
      }
      if (message) setStatus(message, true);
    }
    renderActions();
  },
});

function startSave(ids) {
  const folders = refreshTarget();
  batch.add(ids.map((itemId) => ({ itemId, format: settings.format, folders, settings: { ...settings } })));
  renderActions();
}

function setSelecting(value) {
  selecting = value;
  tellPage(guest.getSelectingScript(value));
  renderActions();
}

view.addEventListener("ipc-message", (event) => {
  if (event.channel !== "eagle-genery" || !isGeneryUrl(view.getURL())) return;
  const [type, payload, data] = event.args;
  if (type === "selection") {
    selection = Array.isArray(payload?.ids) ? payload.ids.filter((id) => typeof id === "string") : [];
    renderActions();
  } else if (type === "quick-save") {
    if (typeof payload?.itemId === "string") startSave([payload.itemId]);
  } else if (type === "intent") {
    intentFolders.set(payload?.kind, refreshTarget());
  } else {
    if (type === "begin") setStatus("Receiving the file from Genery…");
    incoming.receive(type, payload, data);
  }
});

// --- Page lifecycle --------------------------------------------------------------
view.addEventListener("dom-ready", async () => {
  viewReady = true;
  byId("searchButton").disabled = false;
  showMessage("");
  try {
    await runInPage(guest.getInstallScript());
    if (selecting) await runInPage(guest.getSelectingScript(true));
  } catch (_error) {
    setStatus("Saving is unavailable on this page. Reload to try again.", true);
  }
  locationChanged();
});
view.addEventListener("did-navigate", () => { selection = []; incoming.abortAll(); activeJob?.leave(); locationChanged(); });
view.addEventListener("did-navigate-in-page", (event) => { if (event.isMainFrame) locationChanged(); });
view.addEventListener("did-start-loading", () => { byId("loadingBar").hidden = false; });
view.addEventListener("did-stop-loading", () => { byId("loadingBar").hidden = true; });
view.addEventListener("did-fail-load", (event) => {
  // -3 is an aborted load, for example when another link was clicked first.
  if (event.isMainFrame && event.errorCode !== -3) showMessage("Genery could not be loaded. Check your connection and try again.", true);
});

// --- Controls ----------------------------------------------------------------------
byId("searchForm").addEventListener("submit", (event) => { event.preventDefault(); void search(searchInput.value.trim()); });
byId("techniqueFilter").addEventListener("input", renderTechniques);
byId("techniquesButton").addEventListener("click", (event) => {
  const panel = byId("techniquesPanel");
  panel.hidden = !panel.hidden;
  event.currentTarget.setAttribute("aria-expanded", String(!panel.hidden));
});
byId("allTechniquesButton").addEventListener("click", () => navigate(`${ORIGIN}/effects`));
byId("galleryButton").addEventListener("click", () => navigate(`${ORIGIN}/gallery`));
byId("backButton").addEventListener("click", () => view.goBack());
byId("forwardButton").addEventListener("click", () => view.goForward());
byId("reloadButton").addEventListener("click", () => { if (viewReady) view.reload(); });
byId("retryButton").addEventListener("click", () => { showMessage("Opening Genery…"); if (viewReady) view.reload(); else void navigate(`${ORIGIN}/gallery`); });
byId("selectButton").addEventListener("click", () => setSelecting(!selecting));
byId("clearButton").addEventListener("click", () => tellPage(guest.getSelectionScript([])));
byId("saveButton").addEventListener("click", () => startSave([...selection]));
byId("cancelButton").addEventListener("click", () => { batch.cancel(); tellPage(guest.getCancelScript()); });
byId("settingsButton").addEventListener("click", (event) => {
  const panel = byId("settingsPanel");
  panel.hidden = !panel.hidden;
  event.currentTarget.setAttribute("aria-expanded", String(!panel.hidden));
});

function changeSettings(change) {
  settings = normalizeSettings({ ...settings, ...change });
  renderSettings();
  let stored = false;
  try { stored = saveSettings(localStorage, settings); } catch (_error) { /* reported below */ }
  if (!stored) setStatus("Settings apply for this session only.");
}
for (const key of tagControls) byId(key).addEventListener("change", (event) => changeSettings({ [key]: event.target.checked }));
byId("formatSelect").addEventListener("change", (event) => changeSettings({ format: event.target.value }));
byId("resetSettingsButton").addEventListener("click", () => changeSettings(DEFAULT_SETTINGS));
window.addEventListener("unhandledrejection", (event) => setStatus(`Plugin error: ${event.reason?.message || event.reason}`, true));

renderSettings();
renderTechniques();
renderActions();
if (typeof eagle === "undefined") {
  showMessage("Eagle is unavailable.");
} else {
  eagle.onPluginCreate((plugin) => {
    if (typeof view.loadURL !== "function") { showMessage("This Eagle version cannot open Genery. Update Eagle and try again."); return; }
    view.setAttribute("preload", pathToFileURL(path.join(plugin.path, "js", "webview-preload.js")).href);
    view.setAttribute("src", `${ORIGIN}/gallery`);
    void refreshTarget();
    window.addEventListener("focus", () => void refreshTarget());
  });
}
