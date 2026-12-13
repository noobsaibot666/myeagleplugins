/* global setTimeout, clearTimeout */
"use strict";

const { URL, fileURLToPath, pathToFileURL } = require("url");
const fs = require("fs");
const os = require("os");
const path = require("path");
const modulePath = (name) => fileURLToPath(new URL(`js/${name}.js`, document.baseURI));

const { isVideoExtension, clampRange, proxyArgs } = require(modulePath("extract-commands"));
const { snapToFrame, frameIndex, formatClock, formatSeconds, toTimecode } = require(modulePath("timecode"));
const { buildName } = require(modulePath("naming"));
const { runFfmpeg, summarizeStderr } = require(modulePath("ffmpeg-runner"));
const { probeFile, canPlayNatively } = require(modulePath("probe"));
const { detectBinaries } = require(modulePath("binaries"));
const { createJobQueue } = require(modulePath("job-queue"));
const { createEagleImporter } = require(modulePath("eagle-import"));
const { createGrabRunner, TEMP_ROOT } = require(modulePath("grab-runner"));
const { createPlayer } = require(modulePath("player"));
const { DEFAULT_SETTINGS, normalizeSettings, buildTags, loadSettings, saveSettings, nextCounter } = require(modulePath("settings"));

const PROXY_ROOT = path.join(os.tmpdir(), "scene-grabber", "proxies");
const MAX_TOASTS = 4;

const $ = (id) => document.getElementById(id);
const el = {
  videoList: $("videoList"),
  videoCount: $("videoCount"),
  skippedNote: $("skippedNote"),
  reloadBtn: $("reloadBtn"),
  toolsBanner: $("toolsBanner"),
  toolsBannerText: $("toolsBannerText"),
  toolsBannerSettings: $("toolsBannerSettings"),
  video: /** @type {HTMLVideoElement} */ ($("video")),
  overlay: $("viewerOverlay"),
  overlayText: $("overlayText"),
  overlayBar: $("overlayBar"),
  emptyState: $("emptyState"),
  flash: $("flash"),
  targetLabel: $("targetLabel"),
  grabFrameBtn: /** @type {HTMLButtonElement} */ ($("grabFrameBtn")),
  grabClipBtn: /** @type {HTMLButtonElement} */ ($("grabClipBtn")),
  grabClipLen: $("grabClipLen"),
  shuttleBadge: $("shuttleBadge"),
  muteBtn: $("muteBtn"),
  customDuration: /** @type {HTMLInputElement} */ ($("customDuration")),
  settingsBtn: $("settingsBtn"),
  settingsPanel: $("settingsPanel"),
  settingsClose: $("settingsClose"),
  tray: $("tray"),
  trayToggle: $("trayToggle"),
  trayCounts: $("trayCounts"),
  trayBar: $("trayBar"),
  trayBarFill: $("trayBarFill"),
  clearDoneBtn: $("clearDoneBtn"),
  jobList: $("jobList"),
  toasts: $("toasts"),
  folderSelect: /** @type {HTMLSelectElement} */ ($("folderSelect")),
  subfolderPerVideo: /** @type {HTMLInputElement} */ ($("subfolderPerVideo")),
  clipAudio: /** @type {HTMLInputElement} */ ($("clipAudio")),
  patternInput: /** @type {HTMLInputElement} */ ($("patternInput")),
  previewFrame: $("previewFrame"),
  previewClip: $("previewClip"),
  tagsInput: /** @type {HTMLInputElement} */ ($("tagsInput")),
  addKindTag: /** @type {HTMLInputElement} */ ($("addKindTag")),
  concurrencySelect: /** @type {HTMLSelectElement} */ ($("concurrencySelect")),
  ffmpegPath: /** @type {HTMLInputElement} */ ($("ffmpegPath")),
  ffprobePath: /** @type {HTMLInputElement} */ ($("ffprobePath")),
  toolsStatus: $("toolsStatus"),
  redetectBtn: $("redetectBtn"),
  resetSettingsBtn: $("resetSettingsBtn"),
};

/**
 * @typedef {{id: string, item: EagleItemObject, name: string, ext: string, filePath: string, fileURL: string,
 *   thumb: string, media: any, probing: Promise<any>|null, probeError: string,
 *   proxy: {status: "none"|"queued"|"building"|"ready"|"failed", progress: number, path: string, error: string},
 *   counts: {frame: number, clip: number, failed: number}, marks: {t: number, kind: string, jobId?: string}[]}} Entry
 */

let pluginReady = false;
let settings = loadSettings(localStorage);
/** @type {{ffmpeg: {path: string, ok: boolean}, ffprobe: {path: string, ok: boolean}, encoder: string}} */
let bins = { ffmpeg: { path: "", ok: false }, ffprobe: { path: "", ok: false }, encoder: "libx264" };
let binsChecked = false;
let detectGeneration = 0;
/** @type {Entry[]} */
let entries = [];
let current = -1;
let allowClose = false;

const importer = createEagleImporter(eagle);
const runGrab = createGrabRunner({ importer, onNote: (msg) => toast({ title: msg }) });
const jobEls = new Map();
const announced = new Set();
/** Failure toasts by job id, closed once the job is retried. */
const failToasts = new Map();

const queue = createJobQueue({
  concurrency: settings.concurrency,
  runJob: runGrab,
  onUpdate: onJobUpdate,
});

const player = createPlayer(
  {
    video: el.video,
    playBtn: /** @type {HTMLButtonElement} */ ($("playBtn")),
    timecode: $("timecode"),
    total: $("totalTime"),
    scrubber: $("scrubber"),
    played: $("scrubPlayed"),
    band: $("scrubBand"),
    handle: $("scrubHandle"),
    hover: $("scrubHover"),
    marks: $("scrubMarks"),
  },
  {
    onLoaded: () => {
      const entry = entries[current];
      if (entry) player.setMarks(entry.marks);
      hideOverlay();
      updateGrabButtons();
    },
    onUnsupported: (reason) => {
      const entry = entries[current];
      if (!entry) return;
      updateGrabButtons();
      if (entry.proxy.status === "ready") {
        showOverlay("This video can't be previewed.", null, true);
        return;
      }
      if (reason === "timeout") {
        // Slow to load is not the same as unplayable: big files on external drives take a while.
        ensureProbe(entry)
          .then((media) => {
            if (entries[current] !== entry || player.isReady()) return;
            if (canPlayNatively(media, entry.ext)) showOverlay("Still loading… (large file or slow drive)", null);
            else requestProxy(entry, { urgent: true });
          })
          .catch(() => requestProxy(entry, { urgent: true }));
        return;
      }
      requestProxy(entry, { urgent: true });
    },
    onShuttle: ({ direction, speed }) => {
      el.shuttleBadge.hidden = direction === 0;
      el.shuttleBadge.textContent = `${direction < 0 ? "◀◀" : "▶▶"} ${speed}×`;
    },
  }
);

// ---------------------------------------------------------------------------
// Tools
// ---------------------------------------------------------------------------

async function detectTools() {
  const generation = ++detectGeneration;
  el.toolsStatus.className = "tools-status";
  el.toolsStatus.textContent = "Checking…";
  const found = await detectBinaries({ ffmpeg: settings.ffmpegPath, ffprobe: settings.ffprobePath });
  if (generation !== detectGeneration) return;
  bins = found;
  binsChecked = true;
  el.ffmpegPath.placeholder = found.ffmpeg.ok ? found.ffmpeg.path : "Not found";
  el.ffprobePath.placeholder = found.ffprobe.ok ? found.ffprobe.path : "Not found";
  const missing = [!found.ffmpeg.ok && "ffmpeg", !found.ffprobe.ok && "ffprobe"].filter(Boolean).join(" and ");
  el.toolsStatus.className = `tools-status ${missing ? "bad" : "ok"}`;
  el.toolsStatus.textContent = missing ? `${missing} not found` : `Ready · ${found.encoder === "h264_videotoolbox" ? "hardware encoding" : found.encoder}`;
  el.toolsBanner.hidden = found.ffmpeg.ok;
  el.toolsBannerText.textContent = `${missing} not found. Install it (brew install ffmpeg) or set its path in Settings.`;
  updateGrabButtons();
  if (found.ffprobe.ok) entries.forEach((entry) => ensureProbe(entry).catch(() => {}));
}

// ---------------------------------------------------------------------------
// Selection + rail
// ---------------------------------------------------------------------------

/** @param {{auto?: boolean}} [options] auto refreshes keep the list when the selection holds no videos */
async function loadSelection({ auto = false } = {}) {
  if (!pluginReady) return;
  let items = [];
  try {
    items = (await eagle.item.getSelected()) || [];
  } catch (_error) {
    items = [];
  }
  const videos = items.filter((item) => isVideoExtension(item.ext));
  if (auto && !videos.length) return;
  const skipped = items.length - videos.length;
  el.skippedNote.hidden = !skipped;
  el.skippedNote.textContent = `${skipped} non-video item${skipped === 1 ? "" : "s"} skipped.`;

  const previous = new Map(entries.map((e) => [e.id, e]));
  const currentId = entries[current] && entries[current].id;
  entries = videos.map((item) => {
    const old = previous.get(item.id);
    if (old && old.item.modifiedAt === item.modifiedAt) {
      old.item = item;
      old.name = item.name;
      return old;
    }
    return {
      id: item.id,
      item,
      name: item.name,
      ext: String(item.ext || "").toLowerCase(),
      filePath: item.filePath,
      // Build links from paths: Eagle's own fileURL isn't encoded, so names with # % ? fail to load.
      fileURL: pathToFileURL(item.filePath).href,
      thumb: item.thumbnailPath ? pathToFileURL(item.thumbnailPath).href : item.thumbnailURL,
      media: null,
      probing: null,
      probeError: "",
      proxy: { status: "none", progress: 0, path: "", error: "" },
      counts: old ? old.counts : { frame: 0, clip: 0, failed: 0 },
      marks: old ? old.marks : [],
    };
  });
  if (!auto) importer.reset();
  el.videoCount.textContent = String(entries.length);
  const keep = entries.findIndex((e) => e.id === currentId);
  if (keep >= 0 && entries[keep] === previous.get(currentId)) {
    current = keep;
    renderRail();
    updateTargetLabel();
  } else {
    current = -1;
    selectVideo(keep >= 0 ? keep : 0);
  }
  if (bins.ffprobe.ok) entries.forEach((entry) => ensureProbe(entry).catch(() => {}));
}

function renderRail() {
  el.videoList.textContent = "";
  entries.forEach((entry, index) => {
    const li = document.createElement("li");
    li.className = `video-item${index === current ? " active" : ""}`;
    li.title = `${entry.name}.${entry.ext}`;
    li.addEventListener("click", () => selectVideo(index));

    const thumb = document.createElement("div");
    thumb.className = "video-thumb";
    const img = document.createElement("img");
    img.src = entry.thumb;
    img.alt = "";
    img.loading = "lazy";
    img.onerror = () => img.remove();
    const dur = document.createElement("span");
    dur.className = "dur";
    dur.textContent = entry.media ? formatClock(entry.media.duration) : entry.ext.toUpperCase();
    thumb.append(img, dur);

    const name = document.createElement("div");
    name.className = "video-name";
    name.textContent = entry.name;

    const meta = document.createElement("div");
    meta.className = "video-meta";
    if (entry.counts.frame) meta.append(badge(`◉ ${entry.counts.frame}`, "Frames grabbed"));
    if (entry.counts.clip) meta.append(badge(`▣ ${entry.counts.clip}`, "Clips grabbed"));
    if (entry.counts.failed) meta.append(badge(`✕ ${entry.counts.failed}`, "Failed grabs", "warn"));
    if (entry.proxy.status === "building") meta.append(badge(`preview ${Math.round(entry.proxy.progress * 100)}%`, "Preparing preview"));
    if (entry.proxy.status === "queued") meta.append(badge("preview queued", "Waiting to prepare a preview"));
    if (entry.proxy.status === "failed") meta.append(badge("no preview", entry.proxy.error, "warn"));
    if (entry.probeError) meta.append(badge("unreadable", entry.probeError, "warn"));

    li.append(thumb, name, meta);
    el.videoList.appendChild(li);
  });
  el.emptyState.hidden = entries.length > 0;
}

function badge(text, title, extra = "") {
  const span = document.createElement("span");
  span.className = `badge ${extra}`.trim();
  span.textContent = text;
  span.title = title;
  return span;
}

function selectVideo(index) {
  if (index < 0 || index >= entries.length) {
    current = -1;
    player.unload();
    hideOverlay();
    renderRail();
    updateGrabButtons();
    updateTargetLabel();
    return;
  }
  if (index === current) return;
  current = index;
  const entry = entries[index];
  renderRail();
  hideOverlay();
  showEntry(entry);
  ensureProbe(entry)
    .then((media) => {
      if (entries[current] === entry) {
        player.setMedia(media);
        player.setMarks(entry.marks);
      }
    })
    .catch(() => {});
  updateGrabButtons();
  updateTargetLabel();
  scrollActiveIntoView();
}

/** Puts an entry on screen: original file, preview copy, or the matching progress/error state. */
function showEntry(entry) {
  const status = entry.proxy.status;
  if (status === "ready") return loadInPlayer(entry, pathToFileURL(entry.proxy.path).href);
  if (status === "building" || status === "queued") {
    player.unload();
    return showProxyProgress(entry);
  }
  if (status === "failed") {
    player.unload();
    return showOverlay("Preview failed. The file may be damaged or use an unsupported codec.", null, true);
  }
  if (entry.media && !canPlayNatively(entry.media, entry.ext)) {
    player.unload();
    return requestProxy(entry, { urgent: true });
  }
  loadInPlayer(entry, entry.fileURL);
}

let loadingTimer = null;
function loadInPlayer(entry, url) {
  player.load(url, entry.media || {});
  clearTimeout(loadingTimer);
  // Only show "Loading…" if it takes long enough to notice, so quick loads don't flash.
  loadingTimer = setTimeout(() => {
    if (entries[current] === entry && !player.isReady() && el.overlay.hidden) showOverlay("Loading video…", null);
  }, 350);
}

function showProxyProgress(entry) {
  if (entries[current] !== entry) return;
  if (entry.proxy.status === "queued") showOverlay("Waiting to prepare preview… (another video is being prepared)", null);
  else showOverlay("Preparing preview… (this format can't play directly)", entry.proxy.progress);
}

function scrollActiveIntoView() {
  const active = el.videoList.querySelector(".video-item.active");
  if (active && active.scrollIntoView) active.scrollIntoView({ block: "nearest" });
}

/** Probes once per entry; the result is cached. */
function ensureProbe(entry) {
  if (entry.media) return Promise.resolve(entry.media);
  if (entry.probing) return entry.probing;
  if (!bins.ffprobe.ok) return Promise.reject(new Error("ffprobe not available"));
  entry.probing = probeFile(bins.ffprobe.path, entry.filePath)
    .then((media) => {
      if (!media.fps || !media.width) throw new Error("No video stream found.");
      entry.media = media;
      entry.probeError = "";
      // Formats the preview can't play get their copy prepared now, before they're even opened.
      if (!canPlayNatively(media, entry.ext)) {
        const isCurrent = entries[current] === entry;
        if (isCurrent && !player.isReady()) player.unload();
        requestProxy(entry, { urgent: isCurrent });
      }
      renderRail();
      return media;
    })
    .catch((error) => {
      entry.probeError = fs.existsSync(entry.filePath) ? summarizeStderr(error.stderr) || error.message : "Source file not found on disk.";
      renderRail();
      throw error;
    })
    .finally(() => {
      entry.probing = null;
    });
  return entry.probing;
}

// ---------------------------------------------------------------------------
// Preview proxy for formats Chromium can't play
// ---------------------------------------------------------------------------

/** @type {Entry[]} */
const proxyQueue = [];
let proxyBusy = false;

/** Queues a preview copy; one is built at a time, the open video first. */
function requestProxy(entry, { urgent = false } = {}) {
  const status = entry.proxy.status;
  if (status === "ready" || status === "building") {
    showProxyProgress(entry);
    return;
  }
  const queued = proxyQueue.indexOf(entry);
  if (queued >= 0) proxyQueue.splice(queued, 1);
  if (urgent) proxyQueue.unshift(entry);
  else proxyQueue.push(entry);
  entry.proxy = { status: "queued", progress: 0, path: "", error: "" };
  showProxyProgress(entry);
  renderRail();
  pumpProxies();
}

async function pumpProxies() {
  if (proxyBusy) return;
  const next = proxyQueue.shift();
  if (!next) return;
  proxyBusy = true;
  try {
    await buildProxy(next);
  } finally {
    proxyBusy = false;
    pumpProxies();
  }
}

async function buildProxy(entry) {
  if (!entries.includes(entry)) {
    entry.proxy.status = "none";
    return;
  }
  while (!binsChecked) await new Promise((resolve) => setTimeout(resolve, 300));
  if (!bins.ffmpeg.ok) {
    entry.proxy.status = "none";
    if (entries[current] === entry) showOverlay("This format needs ffmpeg to preview. Set it up in Settings.", null, true);
    return;
  }
  const out = path.join(PROXY_ROOT, `${entry.id}-${entry.item.modifiedAt || 0}.mp4`);
  const done = () => {
    entry.proxy = { status: "ready", progress: 1, path: out, error: "" };
    renderRail();
    if (entries[current] === entry) {
      hideOverlay();
      loadInPlayer(entry, pathToFileURL(out).href);
    }
  };
  try {
    if (fs.statSync(out).size > 0) return done();
  } catch (_error) {
    /* not cached yet */
  }
  entry.proxy = { status: "building", progress: 0, path: "", error: "" };
  showProxyProgress(entry);
  renderRail();
  try {
    const media = await ensureProbe(entry).catch(() => null);
    fs.mkdirSync(PROXY_ROOT, { recursive: true });
    const partial = `${out}.partial.mp4`;
    let lastRail = 0;
    await runFfmpeg(bins.ffmpeg.path, proxyArgs({ src: entry.filePath, out: partial, encoder: bins.encoder }), {
      expectedDuration: media ? media.duration : 0,
      timeout: 60 * 60 * 1000,
      onProgress: (f) => {
        entry.proxy.progress = f;
        showProxyProgress(entry);
        if (Date.now() - lastRail > 1000) {
          lastRail = Date.now();
          renderRail();
        }
      },
    }).promise;
    fs.renameSync(partial, out);
    done();
  } catch (error) {
    entry.proxy = { status: "failed", progress: 0, path: "", error: summarizeStderr(error.stderr) || error.message };
    renderRail();
    if (entries[current] === entry) showOverlay("Preview failed. The file may be damaged or use an unsupported codec.", null, true);
    toast({ title: `Couldn't preview ${entry.name}`, detail: entry.proxy.error, error: true });
  }
}

function showOverlay(text, progress, isError = false) {
  el.overlay.hidden = false;
  el.overlayText.textContent = text;
  const bar = el.overlayBar.parentElement;
  bar.hidden = isError;
  bar.classList.toggle("indeterminate", progress == null);
  el.overlayBar.style.width = progress == null ? "" : `${Math.round(progress * 100)}%`;
}

function hideOverlay() {
  el.overlay.hidden = true;
}

// ---------------------------------------------------------------------------
// Grabbing
// ---------------------------------------------------------------------------

function canGrab() {
  return bins.ffmpeg.ok && current >= 0 && player.isReady();
}

function updateGrabButtons() {
  const ok = canGrab();
  el.grabFrameBtn.disabled = !ok;
  el.grabClipBtn.disabled = !ok;
  el.grabClipLen.textContent = formatSeconds(settings.clipDuration);
}

function flash() {
  el.flash.classList.add("on");
  setTimeout(() => el.flash.classList.remove("on"), 60);
}

/** Takes the timestamp now (playback keeps going) and queues the extraction. */
async function grab(kind) {
  if (!canGrab()) return;
  const entry = entries[current];
  const clickedAt = player.currentTime();
  const clipLength = settings.clipDuration;
  flash();
  let media = entry.media;
  if (!media) {
    try {
      media = await ensureProbe(entry);
    } catch (_error) {
      media = { fps: 25, duration: el.video.duration || 0, height: el.video.videoHeight || 1080 };
    }
  }
  const start = snapToFrame(clickedAt, media.fps);
  const range = kind === "clip" ? clampRange(start, clipLength, media.duration, media.fps) : { start, duration: 0 };
  const snapshot = normalizeSettings(settings);
  const job = queue.add({
    kind,
    dedupeKey: `${entry.id}:${kind}:${frameIndex(start, media.fps)}:${range.duration}`,
    spec: {
      kind,
      source: { id: entry.id, name: entry.name, filePath: entry.filePath, ext: entry.ext, folders: entry.item.folders || [] },
      start: range.start,
      duration: range.duration,
      media: { fps: media.fps, height: media.height, color: media.color, duration: media.duration },
      settings: snapshot,
      n: nextCounter(localStorage, entry.id),
      tags: buildTags(snapshot, kind),
      ffmpeg: bins.ffmpeg.path,
      encoder: bins.encoder,
      entryId: entry.id,
      thumb: entry.thumb,
      label: buildName({ pattern: snapshot.pattern, video: entry.name, sec: range.start, fps: media.fps, kind, duration: range.duration, n: 1 }),
    },
  });
  if (!entry.marks.some((m) => m.jobId === job.id)) {
    entry.marks.push({ t: range.start, kind, jobId: job.id });
    if (entries[current] === entry) player.setMarks(entry.marks);
  }
}

// ---------------------------------------------------------------------------
// Job tray
// ---------------------------------------------------------------------------

const ICONS = {
  cancel: '<svg viewBox="0 0 16 16"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
  retry: '<svg viewBox="0 0 16 16"><path d="M13 8a5 5 0 1 1-1.5-3.6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="M13.4 2.2v3.6H9.8z"/></svg>',
  details: '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M7.2 7h1.6v4.5H7.2zM7.2 4.5h1.6V6H7.2z"/></svg>',
  file: '<svg viewBox="0 0 16 16"><path d="M2 4.5A1.5 1.5 0 0 1 3.5 3h3l1.5 1.5h4.5A1.5 1.5 0 0 1 14 6v5.5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5z"/></svg>',
  reveal: '<svg viewBox="0 0 16 16"><path d="M9 3h4v4M13 3L7.5 8.5M11 9.5V13H3V5h3.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
};

/** Short status for a job row. */
function statusText(job) {
  switch (job.status) {
    case "queued":
      return "Queued";
    case "running":
      return job.progress == null ? "Extracting" : `${Math.round(job.progress * 100)}%`;
    case "importing":
      return "Saving";
    case "done":
      return "Saved";
    case "cancelled":
      return "Cancelled";
    default:
      return "Failed";
  }
}

function onJobUpdate(job) {
  renderJob(job);
  if (job.status !== "failed" && failToasts.has(job.id)) {
    failToasts.get(job.id).remove();
    failToasts.delete(job.id);
  }
  renderTrayHead();
  const entry = entries.find((e) => e.id === job.spec.entryId);
  if (job.status === "done" && !announced.has(job.id)) {
    announced.add(job.id);
    if (entry) entry.counts[job.kind]++;
    if (entry && job.attempts > 1) entry.counts.failed = Math.max(0, entry.counts.failed - 1);
    renderRail();
    toast({ title: `${job.kind === "clip" ? "Clip" : "Frame"} saved`, body: job.result && job.result.name });
  } else if (job.status === "failed") {
    if (entry && job.attempts === 1) entry.counts.failed++;
    renderRail();
    setTrayOpen(true);
    if (failToasts.has(job.id)) failToasts.get(job.id).remove();
    const node = toast({
      title: `${job.kind === "clip" ? "Clip" : "Frame"} failed`,
      body: job.error,
      detail: job.detail,
      error: true,
      action: { label: "Retry", run: () => queue.retry(job.id) },
    });
    failToasts.set(job.id, node);
  } else if (job.status === "cancelled" && entry) {
    entry.marks = entry.marks.filter((m) => m.jobId !== job.id);
    if (entries[current] === entry) player.setMarks(entry.marks);
  }
  updateCloseGuard();
}

function renderJob(job) {
  let row = jobEls.get(job.id);
  if (!row) {
    row = document.createElement("li");
    const img = document.createElement("img");
    img.src = job.spec.thumb || "";
    img.alt = "";
    img.onerror = () => (img.style.visibility = "hidden");
    const main = document.createElement("div");
    main.className = "job-main";
    main.innerHTML = '<span class="job-name"></span><span class="job-error"></span>';
    const status = document.createElement("div");
    status.className = "job-status";
    status.innerHTML = '<div class="bar"><div class="bar-fill"></div></div><span class="job-text"></span>';
    const actions = document.createElement("div");
    actions.className = "job-actions";
    row.append(img, main, status, actions);
    el.jobList.prepend(row);
    jobEls.set(job.id, row);
  }
  const active = job.status === "running" || job.status === "importing";
  row.className = `job ${job.status}`;
  row.querySelector(".job-name").textContent = (job.result && job.result.name) || job.data.name || job.spec.label;
  row.querySelector(".job-error").textContent = job.status === "failed" ? job.error : "";
  row.querySelector(".job-text").textContent = statusText(job);
  row.title = job.status === "failed" ? job.error : `${job.spec.source.name} @ ${toTimecode(job.spec.start, job.spec.media.fps)}`;
  const bar = row.querySelector(".bar");
  bar.hidden = !active;
  bar.classList.toggle("indeterminate", active && job.progress == null);
  /** @type {HTMLElement} */ (bar.firstElementChild).style.width = job.progress == null ? "" : `${Math.round(job.progress * 100)}%`;

  const actions = row.querySelector(".job-actions");
  actions.textContent = "";
  const action = (icon, label, run) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "ctl-btn";
    b.title = label;
    b.setAttribute("aria-label", label);
    b.innerHTML = ICONS[icon];
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      run();
    });
    actions.appendChild(b);
  };
  if (job.status === "queued" || active) action("cancel", "Cancel", () => queue.cancel(job.id));
  if (job.status === "failed" && job.detail) action("details", "Details", () => toggleDetail(row, job));
  if (job.status === "failed" && job.data.outputPath && fs.existsSync(job.data.outputPath)) {
    action("file", "Show file", () => eagle.shell.showItemInFolder(job.data.outputPath));
  }
  if (job.status === "failed" || job.status === "cancelled") action("retry", "Retry", () => queue.retry(job.id));
  if (job.status === "done" && job.result && job.result.itemId) {
    action("reveal", "Show in Eagle", () => eagle.item.select([job.result.itemId]).catch(() => {}));
  }
  const detail = row.querySelector(".job-detail");
  if (detail && job.status !== "failed") detail.remove();
  else if (detail) detail.textContent = job.detail;
}

function toggleDetail(row, job) {
  const existing = row.querySelector(".job-detail");
  if (existing) return existing.remove();
  const pre = document.createElement("pre");
  pre.className = "job-detail";
  pre.textContent = job.detail;
  row.appendChild(pre);
}

function renderTrayHead() {
  const c = queue.counts();
  const busy = c.running + c.queued;
  el.trayCounts.textContent = "";
  if (!(busy + c.done + c.failed)) {
    el.trayCounts.textContent = "No grabs yet";
  } else {
    const add = (text, cls = "") => {
      if (el.trayCounts.childNodes.length) el.trayCounts.append(" · ");
      const span = document.createElement("span");
      if (cls) span.className = cls;
      span.textContent = text;
      el.trayCounts.append(span);
    };
    if (busy) add(`${busy} in progress`, "live");
    if (c.done) add(`${c.done} saved`);
    if (c.failed) add(`${c.failed} failed`, "bad");
  }
  el.trayBar.hidden = !busy;
  if (busy) {
    const batch = queue.list().filter((j) => j.status !== "cancelled" && (j.status !== "done" || j.createdAt > Date.now() - 60000));
    const finished = batch.filter((j) => j.status === "done" || j.status === "failed").length;
    el.trayBarFill.style.width = `${Math.max(4, Math.round((finished / Math.max(1, batch.length)) * 100))}%`;
  }
  el.clearDoneBtn.hidden = !(c.done || c.cancelled);
}

function setTrayOpen(open) {
  el.tray.classList.toggle("collapsed", !open);
  el.trayToggle.setAttribute("aria-expanded", String(open));
}

el.trayToggle.addEventListener("click", () => setTrayOpen(el.tray.classList.contains("collapsed")));
el.clearDoneBtn.addEventListener("click", () => {
  for (const job of queue.list()) {
    if (job.status === "done" || job.status === "cancelled") {
      const row = jobEls.get(job.id);
      if (row) row.remove();
      jobEls.delete(job.id);
    }
  }
  queue.clearFinished();
  renderTrayHead();
});

// ---------------------------------------------------------------------------
// Toasts
// ---------------------------------------------------------------------------

/** @param {{title: string, body?: string, detail?: string, error?: boolean, action?: {label: string, run: () => void}}} t */
function toast({ title, body = "", detail = "", error = false, action }) {
  const node = document.createElement("div");
  node.className = `toast${error ? " bad" : ""}`;
  const text = document.createElement("div");
  text.className = "toast-text";
  const b = document.createElement("b");
  b.textContent = title;
  text.appendChild(b);
  if (body) text.append(body);
  node.appendChild(text);
  const dismiss = () => node.remove();
  if (action) {
    const btn = document.createElement("button");
    btn.className = "link-btn";
    btn.type = "button";
    btn.textContent = action.label;
    btn.addEventListener("click", () => {
      action.run();
      dismiss();
    });
    node.appendChild(btn);
  }
  if (detail) {
    const btn = document.createElement("button");
    btn.className = "link-btn";
    btn.type = "button";
    btn.textContent = "Details";
    btn.addEventListener("click", () => {
      setTrayOpen(true);
      eagle.dialog.showMessageBox({ type: "error", message: title, detail: `${body}\n\n${detail}`, buttons: ["OK"] }).catch(() => {});
    });
    node.appendChild(btn);
  }
  const close = document.createElement("button");
  close.className = "toast-close";
  close.type = "button";
  close.setAttribute("aria-label", "Dismiss");
  close.textContent = "✕";
  close.addEventListener("click", dismiss);
  node.appendChild(close);
  el.toasts.appendChild(node);
  // Errors stay until dismissed; successes fade. Keep the stack short, dropping old successes first.
  if (!error) setTimeout(dismiss, 2600);
  const nodes = Array.from(el.toasts.children);
  if (nodes.length > MAX_TOASTS) {
    const victim = nodes.find((n) => !n.classList.contains("bad")) || nodes[0];
    victim.remove();
  }
  return node;
}

// ---------------------------------------------------------------------------
// Target label + duration chips
// ---------------------------------------------------------------------------

let targetToken = 0;
async function updateTargetLabel() {
  const token = ++targetToken;
  const entry = entries[current];
  if (!entry || !pluginReady) {
    el.targetLabel.textContent = "Saving to: —";
    return;
  }
  let label = "Library (unfiled)";
  try {
    const { folderId } = await importer.resolveTargetFolder(settings, entry.item);
    if (folderId) {
      const folder = await eagle.folder.getById(folderId);
      if (folder && folder.name) label = folder.name;
    }
  } catch (_error) {
    /* keep default */
  }
  if (settings.subfolderPerVideo) label += ` / ${entry.name} – Scenes`;
  if (token === targetToken) {
    el.targetLabel.textContent = `Saving to: ${label}`;
    el.targetLabel.title = label;
  }
}

function renderChips() {
  const d = settings.clipDuration;
  let preset = false;
  document.querySelectorAll(".chip[data-duration]").forEach((chip) => {
    const on = Number(/** @type {HTMLElement} */ (chip).dataset.duration) === d;
    preset = preset || on;
    chip.classList.toggle("active", on);
    chip.setAttribute("aria-checked", String(on));
  });
  const custom = el.customDuration.parentElement;
  custom.classList.toggle("active", !preset);
  if (!preset && document.activeElement !== el.customDuration) el.customDuration.value = String(d);
  if (preset && document.activeElement !== el.customDuration) el.customDuration.value = "";
  document.querySelectorAll(".chip[data-speed]").forEach((chip) => {
    const on = Number(/** @type {HTMLElement} */ (chip).dataset.speed) === settings.playbackSpeed;
    chip.classList.toggle("active", on);
    chip.setAttribute("aria-checked", String(on));
  });
  player.setClipDuration(d);
  player.setPlaybackRate(settings.playbackSpeed);
  renderMute();
  updateGrabButtons();
}

function renderMute() {
  player.setMuted(settings.muted);
  el.muteBtn.classList.toggle("muted", settings.muted);
  el.muteBtn.setAttribute("aria-pressed", String(settings.muted));
  el.muteBtn.setAttribute("aria-label", settings.muted ? "Unmute" : "Mute");
  el.muteBtn.title = settings.muted ? "Unmute (M)" : "Mute (M)";
}

function updateSetting(patch) {
  settings = normalizeSettings({ ...settings, ...patch });
  saveSettings(localStorage, settings);
  renderChips();
  renderNamePreview();
}

const toggleMute = () => updateSetting({ muted: !settings.muted });
el.muteBtn.addEventListener("click", toggleMute);
document.querySelectorAll(".chip[data-speed]").forEach((chip) =>
  chip.addEventListener("click", () => updateSetting({ playbackSpeed: Number(/** @type {HTMLElement} */ (chip).dataset.speed) }))
);

function setDuration(sec) {
  updateSetting({ clipDuration: sec });
}

document.querySelectorAll(".chip[data-duration]").forEach((chip) =>
  chip.addEventListener("click", () => setDuration(Number(/** @type {HTMLElement} */ (chip).dataset.duration)))
);
el.customDuration.addEventListener("change", () => {
  const value = Number(el.customDuration.value);
  if (value >= 0.5 && value <= 120) setDuration(value);
  else renderChips();
});
el.customDuration.addEventListener("keydown", (e) => {
  if (e.key === "Enter") el.customDuration.blur();
});

// ---------------------------------------------------------------------------
// Settings panel
// ---------------------------------------------------------------------------

function radios(name) {
  return /** @type {NodeListOf<HTMLInputElement>} */ (document.querySelectorAll(`input[name="${name}"]`));
}

function fillSettingsForm() {
  for (const name of ["destination", "frameFormat", "clipMode"]) {
    radios(name).forEach((r) => (r.checked = r.value === settings[name]));
  }
  el.subfolderPerVideo.checked = settings.subfolderPerVideo;
  el.clipAudio.checked = settings.clipAudio;
  el.clipAudio.disabled = false;
  el.patternInput.value = settings.pattern;
  el.tagsInput.value = settings.tags;
  el.addKindTag.checked = settings.addKindTag;
  el.concurrencySelect.value = String(settings.concurrency);
  el.ffmpegPath.value = settings.ffmpegPath;
  el.ffprobePath.value = settings.ffprobePath;
  el.folderSelect.disabled = settings.destination !== "chosen";
  renderNamePreview();
}

function renderNamePreview() {
  const entry = entries[current];
  const video = entry ? entry.name : "My Video";
  const fps = entry && entry.media ? entry.media.fps : 25;
  el.previewFrame.textContent = `${buildName({ pattern: el.patternInput.value, video, sec: 83.48, fps, kind: "frame", n: 1 })}.${settings.frameFormat}`;
  const clipExt = settings.clipMode === "fast" && entry ? entry.ext : "mp4";
  el.previewClip.textContent = `${buildName({ pattern: el.patternInput.value, video, sec: 83.48, fps, kind: "clip", duration: settings.clipDuration, n: 2 })}.${clipExt}`;
}

function readSettingsForm() {
  const pick = (name) => {
    const checked = Array.from(radios(name)).find((r) => r.checked);
    return checked ? checked.value : undefined;
  };
  const toolsChanged = el.ffmpegPath.value.trim() !== settings.ffmpegPath || el.ffprobePath.value.trim() !== settings.ffprobePath;
  settings = normalizeSettings({
    ...settings,
    destination: pick("destination"),
    chosenFolderId: el.folderSelect.value || settings.chosenFolderId,
    subfolderPerVideo: el.subfolderPerVideo.checked,
    frameFormat: pick("frameFormat"),
    clipMode: pick("clipMode"),
    clipAudio: el.clipAudio.checked,
    pattern: el.patternInput.value,
    tags: el.tagsInput.value,
    addKindTag: el.addKindTag.checked,
    concurrency: Number(el.concurrencySelect.value),
    ffmpegPath: el.ffmpegPath.value,
    ffprobePath: el.ffprobePath.value,
  });
  saveSettings(localStorage, settings);
  queue.setConcurrency(settings.concurrency);
  el.folderSelect.disabled = settings.destination !== "chosen";
  renderNamePreview();
  updateTargetLabel();
  if (toolsChanged) detectTools();
}

async function fillFolderSelect() {
  const folders = await importer.listFolders();
  el.folderSelect.textContent = "";
  const none = document.createElement("option");
  none.value = "";
  none.textContent = folders.length ? "Choose a folder…" : "No folders in this library";
  el.folderSelect.appendChild(none);
  for (const folder of folders) {
    const opt = document.createElement("option");
    opt.value = folder.id;
    opt.textContent = `${" ".repeat(folder.depth)}${folder.name}`;
    el.folderSelect.appendChild(opt);
  }
  el.folderSelect.value = folders.some((f) => f.id === settings.chosenFolderId) ? settings.chosenFolderId : "";
}

function setSettingsOpen(open) {
  el.settingsPanel.hidden = !open;
  el.settingsBtn.setAttribute("aria-expanded", String(open));
  if (open) {
    fillSettingsForm();
    if (pluginReady) fillFolderSelect();
  }
}

el.settingsBtn.addEventListener("click", () => setSettingsOpen(el.settingsPanel.hidden));
el.settingsClose.addEventListener("click", () => setSettingsOpen(false));
el.toolsBannerSettings.addEventListener("click", () => setSettingsOpen(true));
el.settingsPanel.addEventListener("change", readSettingsForm);
el.patternInput.addEventListener("input", renderNamePreview);
el.redetectBtn.addEventListener("click", () => detectTools());
el.resetSettingsBtn.addEventListener("click", () => {
  settings = normalizeSettings({ ...DEFAULT_SETTINGS });
  saveSettings(localStorage, settings);
  fillSettingsForm();
  renderChips();
  queue.setConcurrency(settings.concurrency);
  updateTargetLabel();
  detectTools();
});

// ---------------------------------------------------------------------------
// Keyboard + buttons
// ---------------------------------------------------------------------------

el.grabFrameBtn.addEventListener("click", () => grab("frame"));
el.grabClipBtn.addEventListener("click", () => grab("clip"));
el.reloadBtn.addEventListener("click", () => loadSelection());
$("stepBackBtn").addEventListener("click", () => player.stepFrames(-1));
$("stepFwdBtn").addEventListener("click", () => player.stepFrames(1));

// Editor-style shuttle: L forward, J reverse (press again for faster), K stop.
// While K is held, J / L step one frame, as in most editors.
let kHeld = false;

/** @param {KeyboardEvent} e */
function onKey(e) {
  const target = /** @type {HTMLElement} */ (e.target);
  if (target && (target.tagName === "INPUT" || target.tagName === "SELECT" || target.tagName === "TEXTAREA")) return;
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const key = e.key.toLowerCase();
  const handlers = {
    " ": () => player.togglePlay(),
    f: () => grab("frame"),
    c: () => grab("clip"),
    m: () => toggleMute(),
    j: () => (kHeld ? player.stepFrames(-1) : player.shuttle(-1)),
    k: () => {
      kHeld = true;
      player.stop();
    },
    l: () => (kHeld ? player.stepFrames(1) : player.shuttle(1)),
    1: () => setDuration(2),
    2: () => setDuration(4),
    3: () => setDuration(6),
    arrowleft: () => (e.shiftKey ? player.seekBy(-1) : player.stepFrames(-1)),
    arrowright: () => (e.shiftKey ? player.seekBy(1) : player.stepFrames(1)),
    arrowup: () => selectVideo(Math.max(0, current - 1)),
    arrowdown: () => selectVideo(Math.min(entries.length - 1, current + 1)),
    escape: () => setSettingsOpen(false),
  };
  const run = handlers[key];
  if (!run) return;
  e.preventDefault();
  if (!e.repeat || key.startsWith("arrow")) run();
}
document.addEventListener("keydown", onKey);
document.addEventListener("keyup", (e) => {
  if (e.key.toLowerCase() === "k") kHeld = false;
});
window.addEventListener("blur", () => (kHeld = false));

// ---------------------------------------------------------------------------
// Closing while jobs run
// ---------------------------------------------------------------------------

function updateCloseGuard() {
  const c = queue.counts();
  const busy = c.running + c.queued;
  window.onbeforeunload = busy && !allowClose ? onBeforeUnload : null;
}

function onBeforeUnload(event) {
  const c = queue.counts();
  const busy = c.running + c.queued;
  if (!busy || allowClose) return undefined;
  event.returnValue = false;
  setTimeout(async () => {
    try {
      const result = await eagle.dialog.showMessageBox({
        type: "warning",
        message: `${busy} grab${busy === 1 ? " is" : "s are"} still running`,
        detail: "Closing now cancels them. Grabs already saved stay in Eagle.",
        buttons: ["Keep open", "Close anyway"],
      });
      if (!result || result.response !== 1) return;
    } catch (_error) {
      /* no dialog available: never trap the user */
    }
    allowClose = true;
    for (const job of queue.list()) queue.cancel(job.id);
    window.close();
  }, 0);
  return false;
}

// ---------------------------------------------------------------------------
// Startup
// ---------------------------------------------------------------------------

function cleanupOldTemp() {
  // Remove leftovers from earlier sessions (kept files from failed imports older than a day).
  try {
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    for (const name of fs.readdirSync(TEMP_ROOT)) {
      const dir = path.join(TEMP_ROOT, name);
      if (fs.statSync(dir).mtimeMs < cutoff) fs.rmSync(dir, { recursive: true, force: true });
    }
  } catch (_error) {
    /* nothing to clean */
  }
}

renderChips();
fillSettingsForm();
renderRail();
updateGrabButtons();

let selectionTimer = null;
eagle.onPluginCreate(() => {
  pluginReady = true;
  cleanupOldTemp();
  detectTools();
  loadSelection();
});
eagle.onPluginShow(() => {
  if (!pluginReady) return;
  clearTimeout(selectionTimer);
  selectionTimer = setTimeout(() => loadSelection({ auto: true }), 150);
});
eagle.onPluginHide(() => el.video.pause());
