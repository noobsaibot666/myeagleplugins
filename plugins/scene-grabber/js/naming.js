"use strict";

const { toFileTimecode, formatSeconds } = require("./timecode");

const DEFAULT_PATTERN = "{video}_{tc}_{type}";
const MAX_NAME_LENGTH = 120;
const TOKENS = ["video", "tc", "type", "n", "date"];

/** Makes a string safe as a file name on macOS and Windows. */
function sanitize(value, maxLength = MAX_NAME_LENGTH) {
  const cleaned = String(value == null ? "" : value)
    // eslint-disable-next-line no-control-regex
    .replace(/[/\\:*?"<>|\u0000-\u001f]+/g, "-")
    .replace(/\s+/g, " ")
    .replace(/-{2,}/g, "-")
    .trim()
    .replace(/^[.\s-]+|[.\s]+$/g, "");
  return cleaned.slice(0, maxLength).trim();
}

/** "frame", "clip-4s", or "clip-4s-3x" for sped-up clips. */
function typeLabel(kind, duration, speed = 1) {
  if (kind !== "clip") return "frame";
  return `clip-${formatSeconds(duration)}${speed && speed !== 1 ? `-${speed}x` : ""}`;
}

function formatDate(date) {
  const d = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
}

/** Keeps only known tokens in braces; falls back to the default when the pattern is empty. */
function normalizePattern(pattern) {
  const value = typeof pattern === "string" ? pattern.trim() : "";
  return value ? value.slice(0, 200) : DEFAULT_PATTERN;
}

/**
 * Builds the item name (without extension) for a grab.
 * @param {{pattern?: string, video: string, sec: number, fps: number, kind: "frame"|"clip", duration?: number, speed?: number, n?: number, date?: Date}} input
 */
function buildName({ pattern, video, sec, fps, kind, duration = 0, speed = 1, n = 1, date }) {
  const values = {
    video: sanitize(video, 80) || "video",
    tc: toFileTimecode(sec, fps),
    type: typeLabel(kind, duration, speed),
    n: String(Math.max(1, Math.floor(n) || 1)).padStart(3, "0"),
    date: formatDate(date),
  };
  const filled = normalizePattern(pattern).replace(/\{(\w+)\}/g, (match, token) =>
    TOKENS.includes(token) ? values[token] : match
  );
  return sanitize(filled) || `${values.video}_${values.tc}_${values.type}`;
}

/**
 * Appends _2, _3… until the name is not in `existing` (case-insensitive).
 * @param {string} name
 * @param {Set<string>} existing lowercased names already taken
 */
function uniqueName(name, existing) {
  const taken = existing || new Set();
  if (!taken.has(name.toLowerCase())) return name;
  for (let i = 2; i < 10000; i++) {
    const suffix = `_${i}`;
    const candidate = name.slice(0, MAX_NAME_LENGTH - suffix.length) + suffix;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  return `${name}_${Date.now()}`;
}

module.exports = { DEFAULT_PATTERN, TOKENS, sanitize, typeLabel, formatDate, normalizePattern, buildName, uniqueName };
