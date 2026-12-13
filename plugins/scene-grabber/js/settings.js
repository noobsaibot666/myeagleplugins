"use strict";

const { normalizePattern, DEFAULT_PATTERN } = require("./naming");

const SETTINGS_KEY = "scene-grabber:settings";
const COUNTERS_KEY = "scene-grabber:counters";

const DEFAULT_SETTINGS = Object.freeze({
  destination: "source", // "source" | "selected" | "chosen"
  chosenFolderId: "",
  subfolderPerVideo: false,
  frameFormat: "png", // "png" | "jpg"
  clipMode: "accurate", // "accurate" | "fast"
  clipAudio: true,
  clipDuration: 4,
  playbackSpeed: 1, // 1 | 1.5 | 3: preview only, never applied to extraction
  muted: false,
  pattern: DEFAULT_PATTERN,
  tags: "scene-grab",
  addKindTag: true,
  concurrency: 2,
  ffmpegPath: "",
  ffprobePath: "",
});

const oneOf = (value, options, fallback) => (options.includes(value) ? value : fallback);

function normalizeSettings(raw) {
  const s = raw && typeof raw === "object" ? raw : {};
  const d = DEFAULT_SETTINGS;
  const duration = Number(s.clipDuration);
  const concurrency = Math.floor(Number(s.concurrency));
  return {
    destination: oneOf(s.destination, ["source", "selected", "chosen"], d.destination),
    chosenFolderId: typeof s.chosenFolderId === "string" ? s.chosenFolderId : "",
    subfolderPerVideo: typeof s.subfolderPerVideo === "boolean" ? s.subfolderPerVideo : d.subfolderPerVideo,
    frameFormat: oneOf(s.frameFormat, ["png", "jpg"], d.frameFormat),
    clipMode: oneOf(s.clipMode, ["accurate", "fast"], d.clipMode),
    clipAudio: typeof s.clipAudio === "boolean" ? s.clipAudio : d.clipAudio,
    playbackSpeed: [1, 1.5, 3].includes(Number(s.playbackSpeed ?? s.clipSpeed)) ? Number(s.playbackSpeed ?? s.clipSpeed) : d.playbackSpeed,
    muted: typeof s.muted === "boolean" ? s.muted : d.muted,
    clipDuration: Number.isFinite(duration) && duration >= 0.5 && duration <= 120 ? Math.round(duration * 10) / 10 : d.clipDuration,
    pattern: normalizePattern(s.pattern),
    tags: typeof s.tags === "string" ? s.tags.slice(0, 300) : d.tags,
    addKindTag: typeof s.addKindTag === "boolean" ? s.addKindTag : d.addKindTag,
    concurrency: concurrency >= 1 && concurrency <= 4 ? concurrency : d.concurrency,
    ffmpegPath: typeof s.ffmpegPath === "string" ? s.ffmpegPath.trim() : "",
    ffprobePath: typeof s.ffprobePath === "string" ? s.ffprobePath.trim() : "",
  };
}

/** Tags for an import: the user's comma list plus "frame"/"clip". */
function buildTags(settings, kind) {
  const tags = String(settings.tags || "")
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);
  if (settings.addKindTag) tags.push(kind === "clip" ? "clip" : "frame");
  return [...new Set(tags)];
}

function readJson(storage, key) {
  try {
    return JSON.parse(storage.getItem(key) || "null");
  } catch (_error) {
    return null;
  }
}

function writeJson(storage, key, value) {
  try {
    storage.setItem(key, JSON.stringify(value));
  } catch (_error) {
    /* storage full or unavailable: keep for this session only */
  }
}

const loadSettings = (storage) => normalizeSettings(readJson(storage, SETTINGS_KEY));
const saveSettings = (storage, settings) => writeJson(storage, SETTINGS_KEY, normalizeSettings(settings));

/** Per-video grab counter for the {n} token; persisted so numbering continues across sessions. */
function nextCounter(storage, itemId) {
  const counters = readJson(storage, COUNTERS_KEY) || {};
  const n = (Number(counters[itemId]) || 0) + 1;
  counters[itemId] = n;
  writeJson(storage, COUNTERS_KEY, counters);
  return n;
}

module.exports = { DEFAULT_SETTINGS, normalizeSettings, buildTags, loadSettings, saveSettings, nextCounter };
