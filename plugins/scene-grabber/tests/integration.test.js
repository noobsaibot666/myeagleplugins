// Runs real ffmpeg/ffprobe against a generated clip. Skipped when ffmpeg is not installed.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { detectBinaries } = require("../js/binaries");
const { probeFile } = require("../js/probe");
const { runFfmpeg } = require("../js/ffmpeg-runner");
const { frameArgs, clipArgs, clampRange, proxyArgs } = require("../js/extract-commands");
const { snapToFrame } = require("../js/timecode");

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
const opts = { skip: hasFfmpeg ? false : "ffmpeg not installed", timeout: 120000 };

let tmp, src, bins, media;
test.before(async () => {
  if (!hasFfmpeg) return;
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sg-int-"));
  src = path.join(tmp, "source.mp4");
  // 10 s, 25 fps, a keyframe every 50 frames (so seeks must decode past keyframes), with audio.
  const r = spawnSync("ffmpeg", ["-hide_banner", "-y", "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=25", "-f", "lavfi", "-i", "sine=frequency=440", "-t", "10", "-c:v", "libx264", "-g", "50", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", src]);
  assert.equal(r.status, 0, String(r.stderr));
  bins = await detectBinaries();
  media = await probeFile(bins.ffprobe.path, src);
});

test.after(() => tmp && fs.rmSync(tmp, { recursive: true, force: true }));

test("detects binaries and probes the source", opts, () => {
  assert.ok(bins.ffmpeg.ok && bins.ffprobe.ok);
  assert.equal(media.fps, 25);
  assert.equal(media.width, 640);
  assert.ok(Math.abs(media.duration - 10) < 0.1);
  assert.ok(media.hasAudio);
});

test("frame grab is exactly the frame on screen", opts, async () => {
  const start = snapToFrame(3.217, media.fps); // frame 80
  const out = path.join(tmp, "grab.png");
  await runFfmpeg(bins.ffmpeg.path, frameArgs({ src, out, start, fps: media.fps }), { timeout: 30000 }).promise;
  const ref = path.join(tmp, "ref.png");
  const r = spawnSync("ffmpeg", ["-hide_banner", "-y", "-i", src, "-vf", "select=eq(n\\,80)", "-frames:v", "1", ref]);
  assert.equal(r.status, 0, String(r.stderr));
  assert.ok(fs.readFileSync(out).equals(fs.readFileSync(ref)), "grabbed frame differs from frame 80");
  const info = await probeFile(bins.ffprobe.path, out);
  assert.equal(info.width, 640);
  assert.equal(info.height, 360);
});

test("accurate 4 s clip with progress", opts, async () => {
  const out = path.join(tmp, "clip.mp4");
  const progress = [];
  const range = clampRange(snapToFrame(3.2, 25), 4, media.duration, 25);
  await runFfmpeg(bins.ffmpeg.path, clipArgs({ src, out, ...range, fps: 25, encoder: bins.encoder, height: 360 }), { expectedDuration: range.duration, onProgress: (f) => progress.push(f), timeout: 60000 }).promise;
  const info = await probeFile(bins.ffprobe.path, out);
  assert.ok(Math.abs(info.duration - 4) < 0.1, `duration ${info.duration}`);
  assert.ok(info.hasAudio);
  assert.equal(progress.at(-1), 1);
});

test("clip near the end is clamped", opts, async () => {
  const range = clampRange(8, 6, media.duration, 25);
  const out = path.join(tmp, "end.mp4");
  await runFfmpeg(bins.ffmpeg.path, clipArgs({ src, out, ...range, fps: 25, encoder: bins.encoder, audio: false }), { timeout: 60000 }).promise;
  const info = await probeFile(bins.ffprobe.path, out);
  assert.ok(Math.abs(info.duration - 2) < 0.1, `duration ${info.duration}`);
  assert.ok(!info.hasAudio);
});

test("3x clip of 6 s source lasts 2 s and keeps audio", opts, async () => {
  const out = path.join(tmp, "fast3x.mp4");
  const progress = [];
  await runFfmpeg(bins.ffmpeg.path, clipArgs({ src, out, start: 2, duration: 6, fps: 25, encoder: bins.encoder, speed: 3 }), { expectedDuration: 2, onProgress: (f) => progress.push(f), timeout: 60000 }).promise;
  const info = await probeFile(bins.ffprobe.path, out);
  assert.ok(Math.abs(info.duration - 2) < 0.1, `duration ${info.duration}`);
  assert.ok(info.hasAudio);
  assert.equal(info.fps, 25);
  assert.equal(progress.at(-1), 1);
});

test("1.5x clip of 3 s source lasts 2 s", opts, async () => {
  const out = path.join(tmp, "fast15.mp4");
  await runFfmpeg(bins.ffmpeg.path, clipArgs({ src, out, start: 1, duration: 3, fps: 25, encoder: bins.encoder, speed: 1.5 }), { timeout: 60000 }).promise;
  const info = await probeFile(bins.ffprobe.path, out);
  assert.ok(Math.abs(info.duration - 2) < 0.1, `duration ${info.duration}`);
});

test("fast clip stream-copies", opts, async () => {
  const out = path.join(tmp, "fast.mp4");
  await runFfmpeg(bins.ffmpeg.path, clipArgs({ src, out, start: 2, duration: 2, fps: 25, mode: "fast" }), { timeout: 60000 }).promise;
  assert.ok(fs.statSync(out).size > 0);
});

test("proxy keeps the timeline length", opts, async () => {
  const out = path.join(tmp, "proxy.mp4");
  await runFfmpeg(bins.ffmpeg.path, proxyArgs({ src, out, encoder: bins.encoder }), { timeout: 60000 }).promise;
  const info = await probeFile(bins.ffprobe.path, out);
  assert.ok(Math.abs(info.duration - media.duration) < 0.1);
  assert.equal(info.height, 360);
});
