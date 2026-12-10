"use strict";

/** Tolerance so a currentTime sitting a hair before a frame boundary still lands on it. */
const EPSILON = 1e-4;
const DEFAULT_FPS = 25;

/** Parses ffprobe rates like "24000/1001", "25/1" or "29.97". Returns 0 when unknown. */
function parseFps(value) {
  if (typeof value === "number") return Number.isFinite(value) && value > 0 ? value : 0;
  if (typeof value !== "string" || !value.trim()) return 0;
  const [num, den] = value.split("/").map(Number);
  const fps = den === undefined ? num : den ? num / den : 0;
  return Number.isFinite(fps) && fps > 0 && fps < 1000 ? fps : 0;
}

function safeFps(fps) {
  return Number.isFinite(fps) && fps > 0 ? fps : DEFAULT_FPS;
}

/** Index of the frame on screen at `sec` (the last frame whose start is <= sec). */
function frameIndex(sec, fps) {
  return Math.max(0, Math.floor(Math.max(0, sec) * safeFps(fps) + EPSILON));
}

/** Start time of the frame on screen at `sec`. */
function snapToFrame(sec, fps) {
  return frameIndex(sec, fps) / safeFps(fps);
}

/**
 * Wall-clock timecode parts. HH:MM:SS follow real seconds (so they match the
 * player and stay monotonic for fractional rates); FF is the frame within that second.
 */
function timecodeParts(sec, fps) {
  const rate = safeFps(fps);
  const t = snapToFrame(sec, rate);
  const whole = Math.floor(t + EPSILON);
  const maxFrame = Math.max(0, Math.ceil(rate) - 1);
  const ff = Math.min(maxFrame, Math.max(0, Math.floor((t - whole) * rate + EPSILON)));
  return { hh: Math.floor(whole / 3600), mm: Math.floor((whole % 3600) / 60), ss: whole % 60, ff };
}

const pad2 = (n) => String(n).padStart(2, "0");

/** "HH:MM:SS:FF" for display. */
function toTimecode(sec, fps) {
  const { hh, mm, ss, ff } = timecodeParts(sec, fps);
  return `${pad2(hh)}:${pad2(mm)}:${pad2(ss)}:${pad2(ff)}`;
}

/** "HH-MM-SS-FF" for file names (zero-padded so name order = timeline order). */
function toFileTimecode(sec, fps) {
  return toTimecode(sec, fps).replace(/:/g, "-");
}

/** "4s", "2.4s" — clip lengths rounded to a tenth of a second. */
function formatSeconds(sec) {
  const rounded = Math.round(Math.max(0, sec) * 10) / 10;
  return `${Number.isInteger(rounded) ? rounded : rounded.toFixed(1)}s`;
}

/** "1:05" / "1:02:03" short duration for the rail. */
function formatClock(sec) {
  if (!Number.isFinite(sec) || sec < 0) return "--:--";
  const whole = Math.floor(sec);
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = whole % 60;
  return h ? `${h}:${pad2(m)}:${pad2(s)}` : `${m}:${pad2(s)}`;
}

module.exports = {
  DEFAULT_FPS,
  parseFps,
  safeFps,
  frameIndex,
  snapToFrame,
  timecodeParts,
  toTimecode,
  toFileTimecode,
  formatSeconds,
  formatClock,
};
