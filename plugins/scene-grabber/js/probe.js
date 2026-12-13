"use strict";

const { parseFps } = require("./timecode");
const { runFfmpeg } = require("./ffmpeg-runner");

// What Eagle's Chromium (Electron 22, HEVC enabled) decodes; checked against real library files.
const NATIVE_CODECS = new Set(["h264", "hevc", "av1", "vp8", "vp9", "theora"]);
const NATIVE_CONTAINERS = new Set(["mp4", "m4v", "mov", "webm", "mkv"]);

/**
 * Normalizes `ffprobe -print_format json -show_streams -show_format` output.
 * @returns {{duration: number, fps: number, width: number, height: number, codec: string,
 *   pixFmt: string, hasAudio: boolean, color: {primaries?: string, transfer?: string, space?: string, range?: string}}}
 */
function parseProbe(json) {
  const data = typeof json === "string" ? JSON.parse(json) : json || {};
  const streams = Array.isArray(data.streams) ? data.streams : [];
  const video = streams.find((s) => s.codec_type === "video" && !(s.disposition && s.disposition.attached_pic)) || {};
  const audio = streams.some((s) => s.codec_type === "audio");
  const durations = [data.format && data.format.duration, video.duration].map(Number).filter((n) => Number.isFinite(n) && n > 0);
  const fps = parseFps(video.avg_frame_rate) || parseFps(video.r_frame_rate);
  return {
    duration: durations.length ? durations[0] : 0,
    fps,
    width: Number(video.width) || 0,
    height: Number(video.height) || 0,
    codec: String(video.codec_name || ""),
    pixFmt: String(video.pix_fmt || ""),
    hasAudio: audio,
    color: {
      primaries: video.color_primaries,
      transfer: video.color_transfer,
      space: video.color_space,
      range: video.color_range,
    },
  };
}

/** Probes a file with ffprobe. */
async function probeFile(ffprobePath, src, { timeout = 20000 } = {}) {
  const args = ["-v", "error", "-print_format", "json", "-show_streams", "-show_format", src];
  const { stdout } = await runFfmpeg(ffprobePath, args, { timeout, collectStdout: true }).promise;
  return parseProbe(stdout);
}

/**
 * Whether the preview can play the file directly. Anything else (ProRes, DNxHD, MPEG-2,
 * 4:2:2/4:4:4 or 10-bit H.264, AVI/MTS/MXF containers…) gets a preview copy straight away.
 * @param {{codec: string, pixFmt?: string}} media
 * @param {string} ext
 */
function canPlayNatively(media, ext) {
  if (!media || !NATIVE_CONTAINERS.has(String(ext || "").toLowerCase())) return false;
  if (!NATIVE_CODECS.has(media.codec)) return false;
  const pix = media.pixFmt || "";
  if (pix && !/420/.test(pix)) return false;
  // Chromium's software H.264 decoder is 8-bit only.
  if (media.codec === "h264" && /10|12/.test(pix)) return false;
  return true;
}

module.exports = { parseProbe, probeFile, canPlayNatively };
