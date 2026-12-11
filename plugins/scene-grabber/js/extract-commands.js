"use strict";

const { safeFps } = require("./timecode");

const VIDEO_EXTENSIONS = ["mp4", "mov", "m4v", "webm", "mkv", "avi", "mts", "m2ts", "mxf", "mpg", "mpeg", "wmv", "flv", "3gp"];
const COPY_SAFE_EXTENSIONS = new Set(["mp4", "mov", "m4v", "mkv", "webm", "avi", "mts", "m2ts", "mxf"]);
const BAD_COLOR_VALUES = new Set(["", "unknown", "reserved", "unspecified"]);
const COMMON = ["-hide_banner", "-nostdin", "-y"];
const PROGRESS = ["-progress", "pipe:1", "-nostats"];

function isVideoExtension(ext) {
  return VIDEO_EXTENSIONS.includes(String(ext || "").toLowerCase().replace(/^\./, ""));
}

/** Seconds formatted for ffmpeg; never negative. */
function ts(sec) {
  return Math.max(0, sec).toFixed(6);
}

/**
 * Keeps the grab inside the video. `start` must be a frame start time.
 * @returns {{start: number, duration: number}}
 */
function clampRange(start, duration, total, fps) {
  const frame = 1 / safeFps(fps);
  let s = Math.max(0, Number(start) || 0);
  let d = Math.max(frame, Number(duration) || 0);
  if (Number.isFinite(total) && total > 0) {
    s = Math.min(s, Math.max(0, total - frame));
    d = Math.max(frame, Math.min(d, total - s));
  }
  return { start: s, duration: d };
}

/**
 * ffmpeg drops frames whose pts < -ss. Seeking a quarter frame early guarantees the
 * frame starting at `start` is the first one kept, despite float rounding.
 */
function seekPoint(start, fps) {
  return Math.max(0, start - 0.25 / safeFps(fps));
}

/** Picks the H.264 encoder from `ffmpeg -encoders` output. */
function pickEncoder(encodersOutput, platform = process.platform) {
  const out = String(encodersOutput || "");
  if (platform === "darwin" && /\bh264_videotoolbox\b/.test(out)) return "h264_videotoolbox";
  if (/\blibx264\b/.test(out)) return "libx264";
  if (/\bh264_videotoolbox\b/.test(out)) return "h264_videotoolbox";
  return "mpeg4";
}

/** Bitrate for hardware encoders, which do not support CRF. */
function bitrateFor(height) {
  if (height >= 2000) return "45M";
  if (height >= 1400) return "30M";
  if (height >= 1000) return "20M";
  if (height >= 700) return "12M";
  return "8M";
}

function encoderArgs(encoder, { height = 1080, quality = "high" } = {}) {
  if (encoder === "h264_videotoolbox") {
    const rate = quality === "proxy" ? "3M" : bitrateFor(height);
    return ["-c:v", "h264_videotoolbox", "-b:v", rate, "-allow_sw", "1"];
  }
  if (encoder === "libx264") {
    return quality === "proxy"
      ? ["-c:v", "libx264", "-preset", "ultrafast", "-crf", "28"]
      : ["-c:v", "libx264", "-preset", "veryfast", "-crf", "16"];
  }
  return ["-c:v", "mpeg4", "-q:v", quality === "proxy" ? "8" : "2"];
}

/** Carries the source's colour tags over so re-encoded clips do not shift colour. */
function colorArgs(color) {
  if (!color) return [];
  const args = [];
  const pairs = [
    ["-color_primaries", color.primaries],
    ["-color_trc", color.transfer],
    ["-colorspace", color.space],
    ["-color_range", color.range],
  ];
  for (const [flag, value] of pairs) {
    if (typeof value === "string" && !BAD_COLOR_VALUES.has(value)) args.push(flag, value);
  }
  return args;
}

/**
 * @param {{src: string, out: string, start: number, fps: number, format?: "png"|"jpg"}} o
 */
function frameArgs({ src, out, start, fps, format = "png" }) {
  return [
    ...COMMON,
    "-ss", ts(seekPoint(start, fps)),
    "-i", src,
    "-map", "0:v:0",
    "-frames:v", "1",
    ...(format === "jpg" ? ["-q:v", "2"] : []),
    "-update", "1",
    ...PROGRESS,
    out,
  ];
}

const SPEEDS = [1, 1.5, 3];

/** Stream copy can't retime, so any speed other than 1× forces a re-encode. */
function effectiveClipMode(mode, speed = 1) {
  return mode === "fast" && speed === 1 ? "fast" : "accurate";
}

/** atempo is only guaranteed for 0.5–2.0 on older ffmpeg, so chain it: 3× → 2 × 1.5. */
function atempoChain(speed) {
  const steps = [];
  let rest = speed;
  while (rest > 2) {
    steps.push(2);
    rest /= 2;
  }
  steps.push(rest);
  return steps.map((s) => `atempo=${Number(s.toFixed(4))}`).join(",");
}

/** File extension for a clip: MP4 when re-encoding, the source container when stream-copying. */
function clipExtension(mode, sourceExt, speed = 1) {
  if (effectiveClipMode(mode, speed) !== "fast") return "mp4";
  const ext = String(sourceExt || "").toLowerCase();
  return COPY_SAFE_EXTENSIONS.has(ext) ? ext : "mov";
}

/**
 * `duration` is the span of source video captured; at `speed` > 1 the output is duration / speed long.
 * @param {{src: string, out: string, start: number, duration: number, fps: number,
 *   mode?: "accurate"|"fast", encoder?: string, audio?: boolean, height?: number, color?: object, speed?: number}} o
 */
function clipArgs({ src, out, start, duration, fps, mode = "accurate", encoder = "libx264", audio = true, height, color, speed = 1 }) {
  const rate = SPEEDS.includes(speed) ? speed : 1;
  const audioMap = audio ? ["-map", "0:a:0?"] : [];
  const head = [...COMMON, "-ss", ts(seekPoint(start, fps)), "-i", src, "-t", ts(duration / rate), "-map", "0:v:0", ...audioMap];
  const retime = rate === 1 ? [] : ["-vf", `setpts=PTS/${rate}`, ...(audio ? ["-af", atempoChain(rate)] : [])];
  if (effectiveClipMode(mode, rate) === "fast") {
    return [...head, "-c", "copy", ...(audio ? [] : ["-an"]), "-avoid_negative_ts", "make_zero", ...PROGRESS, out];
  }
  return [
    ...head,
    ...retime,
    ...encoderArgs(encoder, { height }),
    "-pix_fmt", "yuv420p",
    ...colorArgs(color),
    ...(audio ? ["-c:a", "aac", "-b:a", "192k"] : ["-an"]),
    "-movflags", "+faststart",
    ...PROGRESS,
    out,
  ];
}

/** Low-res H.264 preview for files Chromium cannot play. Timestamps match the source. */
function proxyArgs({ src, out, encoder = "libx264" }) {
  return [
    ...COMMON,
    "-i", src,
    "-map", "0:v:0",
    "-map", "0:a:0?",
    "-vf", "scale=-2:min(540\\,ih)",
    ...encoderArgs(encoder, { quality: "proxy" }),
    "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "96k",
    "-movflags", "+faststart",
    ...PROGRESS,
    out,
  ];
}

module.exports = {
  VIDEO_EXTENSIONS,
  isVideoExtension,
  clampRange,
  seekPoint,
  pickEncoder,
  bitrateFor,
  encoderArgs,
  colorArgs,
  frameArgs,
  SPEEDS,
  effectiveClipMode,
  atempoChain,
  clipExtension,
  clipArgs,
  proxyArgs,
};
