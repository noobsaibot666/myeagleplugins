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
const tagControls = ["addGeneryTag", "addTechniqueTags", "addSearchTag"];
/** Fits about twice as many shots as the site does at the same window size. */
const ZOOM = 0.7;

let settings = { ...DEFAULT_SETTINGS };
try { settings = loadSettings(localStorage); } catch (_error) { /* session defaults */ }
let place = describeLocation("");
/** @type {string[]} */
let selection = [];
let viewReady = false;
/** Null until Genery has said whether someone is signed in. @type {boolean|null} */
let signedIn = null;
/** Set while Genery is logging out, so its answer can be reported. */
let logoutTimer = 0;
/** The running batch, and how far Genery is with the current file (null when it does not say). */
let batchProgress = { done: 0, failed: 0, total: 0 };
/** @type {number|null} */
let filePercent = null;
let toastTimer = 0;
let coverTimer = 0;
let lastProblem = { message: "", code: "" };
/** Folders captured when a download was started from Genery's own menu. */
const intentFolders = new Map();
/** Batch saves waiting for their file to reach Eagle, by transfer id. */
const waiting = new Map();
/** Imports that finished before the batch learned its transfer id. */
const settled = new Map();
/** @type {any} */
let activeJob = null;

/** Good news fades out; a problem stays until the next message or a click. */
function setStatus(message, error = false, offerLogin = false) {
  window.clearTimeout(toastTimer);
  byId("status").textContent = message;
  byId("toast").hidden = !message;
  byId("toast").classList.toggle("error", error);
  byId("toastLogin").hidden = !offerLogin;
  if (message && !error) toastTimer = window.setTimeout(() => setStatus(""), 3500);
}

async function runInPage(script) {
  if (!viewReady || !isGeneryUrl(view.getURL())) return null;
  return view.executeJavaScript(script);
}
const tellPage = (script) => { runInPage(script).catch(() => { /* the page is navigating */ }); };

// --- Rendering ---------------------------------------------------------------
function renderTechniques() {
  const items = listTechniques(byId("techniqueGroup").value, byId("techniqueFilter").value).map(({ slug, name }) => {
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

function renderSection() {
  byId("techniquesPanel").hidden = !place.onTechniques;
  byId("techniquesButton").setAttribute("aria-pressed", String(place.onTechniques));
  byId("galleryButton").setAttribute("aria-pressed", String(!place.onTechniques));
}

function renderActions() {
  const running = batch.isRunning();
  byId("selectionBar").hidden = !selection.length || running;
  byId("selectionCount").textContent = `${selection.length} selected`;
  byId("saveButton").textContent = `Save ${byId("formatSelect").selectedOptions[0].dataset.noun}`;
  byId("cancelButton").hidden = !running;
  renderProgress();
  byId("loginButton").hidden = signedIn !== false;
  byId("signedIn").hidden = signedIn !== true;
  byId("logoutButton").hidden = signedIn !== true;
}

/** Progress lives in the top bar, so it never covers a shot. */
function renderProgress() {
  const running = batch.isRunning();
  const active = running || filePercent !== null;
  for (const id of ["progressBar", "progressText"]) byId(id).hidden = !active;
  byId("targetLabel").hidden = active;
  if (!active) { byId("progressFill").style.width = "0"; return; }
  const { done, failed, total } = batchProgress;
  const file = (filePercent || 0) / 100;
  const overall = Math.round((running && total ? (done + failed + file) / total : file) * 100);
  byId("progressFill").style.width = `${Math.max(overall, 3)}%`;
  byId("progressBar").setAttribute("aria-valuenow", String(overall));
  const count = running && total > 1 ? ` ${Math.min(done + failed + 1, total)} of ${total}` : "";
  byId("progressText").textContent = `Saving${count}${filePercent === null ? "…" : ` · ${filePercent}%`}`;
}

function renderSettings() {
  for (const key of tagControls) byId(key).checked = settings[key];
  byId("formatSelect").value = settings.format;
}

async function refreshTarget() {
  const target = await getTargetFolders(eagle);
  byId("targetLabel").textContent = target.label;
  byId("targetLabel").title = `Saves go to: ${target.label}`;
  return target;
}

function showCover(text, retry = false) {
  window.clearTimeout(coverTimer);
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
  if (next.pageKey !== place.pageKey) {
    if (selection.length) tellPage(guest.getSelectionScript([]));
    selection = [];
    if (!batch.isRunning()) setStatus("");
    searchInput.value = next.searchTerm;
  }
  place = next;
  tellPage(guest.getLocationScript());
  renderSection();
  markTechnique();
  renderActions();
}

const pause = (ms) => new Promise((resolve) => window.setTimeout(resolve, ms));
let searchRun = 0;

/** Types into Genery's own box and submits it; false when the page did not react. */
async function submitSearch(query) {
  view.focus();
  if (!await runInPage(guest.getFocusSearchScript())) return false;
  await view.insertText(query);
  // Give the page a moment to take over the text before submitting it.
  await pause(300);
  view.sendInputEvent({ type: "keyDown", keyCode: "Return" });
  view.sendInputEvent({ type: "char", keyCode: "\r" });
  view.sendInputEvent({ type: "keyUp", keyCode: "Return" });
  for (let waited = 0; waited < 4000; waited += 200) {
    await pause(200);
    if (describeLocation(view.getURL()).searchTerm.toLowerCase() === query.toLowerCase()) return true;
    // Genery answers with its sign-up dialog once a guest's free searches are used.
    if (await runInPage("!!document.querySelector('[role=dialog]')")) return true;
  }
  return false;
}

async function search(query) {
  if (!viewReady || !query) return;
  const run = ++searchRun;
  setStatus("");
  // On a technique page Genery's box only searches inside that page.
  if (!place.onGenery || !/^\/(gallery|search)?$/.test(new URL(view.getURL()).pathname)) await navigate(`${ORIGIN}/gallery`);
  searchInput.value = query;
  for (let attempt = 0; attempt < 2 && run === searchRun; attempt += 1) {
    const done = await runInPage(guest.getInstallScript()).then(() => submitSearch(query)).catch(() => false);
    if (done) return;
  }
  if (run === searchRun) setStatus("Search did not load. Reload from the ⋯ menu and try again.", true);
}

async function login() {
  setStatus("");
  if (!isGeneryUrl(view.getURL())) await navigate(`${ORIGIN}/gallery`);
  const opened = await runInPage(guest.getInstallScript()).then(() => runInPage(guest.getLoginScript())).catch(() => false);
  if (!opened) setStatus("Genery's login did not open. Reload from the ⋯ menu and try again.", true);
}

function logoutEnded(done) {
  window.clearTimeout(logoutTimer);
  logoutTimer = 0;
  if (!done) { setStatus("Genery did not log you out. Try again.", true); return; }
  // Genery ends on its start page; go back to the shots.
  void navigate(`${ORIGIN}/gallery`).then(() => setStatus("You are logged out of Genery"));
}

async function logout() {
  toggleSettings(false);
  if (logoutTimer) return;
  setStatus("");
  logoutTimer = window.setTimeout(() => logoutEnded(false), 20000);
  if (!isGeneryUrl(view.getURL())) await navigate(`${ORIGIN}/gallery`);
  const started = await runInPage(guest.getInstallScript()).then(() => runInPage(guest.getLogoutScript())).catch(() => true);
  if (!started && logoutTimer) logoutEnded(false);
}

/** Google turns some embedded windows away; say what works instead. */
function checkGoogleSignIn() {
  const url = new URL(view.getURL());
  if (url.hostname === "accounts.google.com" && /\/rejected/.test(url.pathname)) {
    setStatus("Google does not allow sign-in from this window. Log in with email instead; “Forgot password?” sets a password for your account.", true, true);
  }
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

let stillTimer = 0;
/** Holds a picture of the page over it while saving has to scroll to a shot and back. */
async function showStill() {
  const picture = await view.capturePage();
  if (picture.isEmpty()) return;
  byId("still").src = picture.toDataURL();
  await byId("still").decode();
  byId("still").hidden = false;
  window.clearTimeout(stillTimer);
  stillTimer = window.setTimeout(hideStill, 15000);
}
function hideStill() {
  window.clearTimeout(stillTimer);
  byId("still").hidden = true;
  byId("still").removeAttribute("src");
}

const incoming = createIncomingFiles({
  onFile: async (file) => {
    const fromBatch = activeJob?.format === file.kind && activeJob.itemId === file.meta.itemId ? activeJob : null;
    const folders = fromBatch ? fromBatch.folders : intentFolders.get(file.kind) || getTargetFolders(eagle);
    if (!fromBatch) intentFolders.delete(file.kind);
    try {
      await importFile(eagle, file, { folderIds: (await folders).ids, settings: fromBatch?.settings || settings });
      if (!fromBatch) setStatus("Saved to Eagle");
      settleTransfer(file.id, { ok: true });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!fromBatch) setStatus(message, true);
      settleTransfer(file.id, { ok: false, code: "failed", message });
    }
  },
  onError: ({ id, message }) => {
    if (!waiting.has(id)) setStatus(message, true);
    settleTransfer(id, { ok: false, code: "failed", message });
  },
});

const batch = createBatchRunner({
  saveOne: async (job) => {
    // A page that navigates away never answers, so leaving it has to end the save.
    const left = new Promise((resolve) => {
      activeJob = { ...job, leave: () => resolve({ ok: false, code: "cancelled", message: "The page changed before the shot was saved." }) };
    });
    try {
      if (await runInPage(guest.getMustScrollScript(job.itemId)).catch(() => false)) await showStill().catch(() => { /* scrolls visibly instead */ });
      const saving = runInPage(guest.getSaveScript(job.itemId, job.format)).catch(() => null);
      const result = /** @type {any} */ (await Promise.race([saving, left]))
        || { ok: false, code: "failed", message: "Genery is not ready. Reload from the ⋯ menu and try again." };
      return result.ok ? await waitForTransfer(result.id) : result;
    } finally {
      activeJob = null;
    }
  },
  onUpdate: ({ job, state, message, code, done, failed, total, finished }) => {
    batchProgress = { done, failed, total };
    filePercent = null;
    if (finished) {
      const offerLogin = lastProblem.code === "signin";
      if (!failed) setStatus(total === 1 ? "Saved to Eagle" : `Saved ${total} shots to Eagle`);
      else setStatus(total === 1 ? lastProblem.message : (done ? `Saved ${done} of ${total}. ` : "") + lastProblem.message, true, offerLogin);
      lastProblem = { message: "", code: "" };
    } else {
      tellPage(guest.getStateScript(job.itemId, state));
      if (state === "error") lastProblem = { message, code };
      // Cancelling skips shots without an error of their own.
      if (state === "idle" && !lastProblem.message) lastProblem = { message, code: "cancelled" };
      // Shots that did not save stay selected, so saving again retries just those.
      if (state === "saved" && selection.includes(job.itemId)) {
        selection = selection.filter((id) => id !== job.itemId);
        tellPage(guest.getSelectionScript(selection));
      }
    }
    renderActions();
  },
});

function startSave(ids) {
  setStatus("");
  const folders = refreshTarget();
  batch.add(ids.map((itemId) => ({ itemId, format: settings.format, folders, settings: { ...settings } })));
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
  } else if (type === "account") {
    const next = payload?.signedIn === true;
    if (next && signedIn === false) setStatus("You are signed in to Genery");
    signedIn = next;
    // A page only reports again after a change or a reload, so this is the answer to the logout.
    if (logoutTimer) logoutEnded(!next);
    renderActions();
  } else if (type === "still") {
    // Give the page a moment to draw the shots it is back at.
    window.clearTimeout(stillTimer);
    stillTimer = window.setTimeout(hideStill, 300);
  } else if (type === "progress") {
    filePercent = Number.isFinite(payload?.percent) ? Math.min(100, Math.max(0, payload.percent)) : null;
    renderProgress();
  } else if (type === "intent") {
    intentFolders.set(payload?.kind, refreshTarget());
  } else {
    incoming.receive(type, payload, data);
  }
});

// --- Page lifecycle --------------------------------------------------------------
// A page stays covered until it is reduced to its shots, so the website never flashes up.
view.addEventListener("did-start-navigation", (event) => {
  if (event.isMainFrame && !event.isInPlace) showCover("Loading…");
});
view.addEventListener("dom-ready", async () => {
  viewReady = true;
  searchInput.disabled = false;
  view.setZoomFactor(isGeneryUrl(view.getURL()) ? ZOOM : 1);
  try {
    await runInPage(guest.getInstallScript());
  } catch (_error) {
    setStatus("Saving is unavailable on this page. Reload from the ⋯ menu.", true);
  }
  locationChanged();
  window.clearTimeout(coverTimer);
  coverTimer = window.setTimeout(() => showCover(""), 250);
});
view.addEventListener("did-navigate", () => { selection = []; filePercent = null; hideStill(); incoming.abortAll(); activeJob?.leave(); locationChanged(); checkGoogleSignIn(); });
view.addEventListener("did-navigate-in-page", (event) => { if (event.isMainFrame) { locationChanged(); checkGoogleSignIn(); } });
view.addEventListener("did-fail-load", (event) => {
  // -3 is an aborted load, for example when another link was clicked first.
  if (event.isMainFrame && event.errorCode !== -3) showCover("Genery could not be loaded. Check your connection.", true);
});

// --- Controls ----------------------------------------------------------------------
byId("searchForm").addEventListener("submit", (event) => { event.preventDefault(); void search(searchInput.value.trim()); });
byId("techniqueFilter").addEventListener("input", renderTechniques);
byId("techniqueGroup").addEventListener("change", renderTechniques);
byId("techniquesButton").addEventListener("click", () => navigate(`${ORIGIN}/effects`));
byId("galleryButton").addEventListener("click", () => navigate(`${ORIGIN}/gallery`));
byId("loginButton").addEventListener("click", login);
byId("toastLogin").addEventListener("click", login);
byId("toastClose").addEventListener("click", () => setStatus(""));
byId("retryButton").addEventListener("click", () => { showCover("Loading…"); void navigate(`${ORIGIN}/gallery`); });
byId("clearButton").addEventListener("click", () => tellPage(guest.getSelectionScript([])));
byId("saveButton").addEventListener("click", () => startSave([...selection]));
byId("cancelButton").addEventListener("click", () => { batch.cancel(); tellPage(guest.getCancelScript()); });

function toggleSettings(open) {
  byId("settingsPanel").hidden = !open;
  byId("settingsButton").setAttribute("aria-expanded", String(open));
}
byId("settingsButton").addEventListener("click", () => toggleSettings(byId("settingsPanel").hidden));
byId("logoutButton").addEventListener("click", logout);
byId("reloadButton").addEventListener("click", () => { toggleSettings(false); if (viewReady) view.reload(); });
view.addEventListener("focus", () => toggleSettings(false));
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  if (!byId("settingsPanel").hidden) toggleSettings(false);
  else if (selection.length) tellPage(guest.getSelectionScript([]));
});

function changeSettings(change) {
  settings = normalizeSettings({ ...settings, ...change });
  renderSettings();
  renderActions();
  let stored = false;
  try { stored = saveSettings(localStorage, settings); } catch (_error) { /* reported below */ }
  if (!stored) setStatus("Options apply for this session only.");
}
for (const key of tagControls) byId(key).addEventListener("change", (event) => changeSettings({ [key]: event.target.checked }));
byId("formatSelect").addEventListener("change", (event) => changeSettings({ format: event.target.value }));
window.addEventListener("unhandledrejection", (event) => setStatus(`Plugin error: ${event.reason?.message || event.reason}`, true));

byId("techniqueGroup").append(...GROUPS.map(({ id, label }) => new window.Option(`${label} (${listTechniques(id).length})`, id)));
renderSettings();
renderSection();
renderTechniques();
renderActions();
if (typeof eagle === "undefined") {
  showCover("Eagle is unavailable.");
} else {
  eagle.onPluginCreate((plugin) => {
    if (typeof view.loadURL !== "function") { showCover("This Eagle version cannot open Genery. Update Eagle and try again."); return; }
    view.setAttribute("preload", pathToFileURL(path.join(plugin.path, "js", "webview-preload.js")).href);
    view.setAttribute("src", `${ORIGIN}/gallery`);
    void refreshTarget();
    window.addEventListener("focus", () => void refreshTarget());
  });
}
