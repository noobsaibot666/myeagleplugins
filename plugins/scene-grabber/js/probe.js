"use strict";

const { parseFps } = require("./timecode");
const { runFfmpeg } = require("./ffmpeg-runner");

/**
 * Normalizes `ffprobe -print_format json -show_streams -show_format` output.
 * @returns {{duration: number, fps: number, width: number, height: number, codec: string,
 *   hasAudio: boolean, color: {primaries?: string, transfer?: string, space?: string, range?: string}}}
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

module.exports = { parseProbe, probeFile };
