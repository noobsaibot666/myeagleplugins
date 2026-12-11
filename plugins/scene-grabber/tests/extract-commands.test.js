const test = require("node:test");
const assert = require("node:assert/strict");
const c = require("../js/extract-commands");

const after = (args, flag) => args[args.indexOf(flag) + 1];

test("clampRange keeps grabs inside the video", () => {
  assert.deepEqual(c.clampRange(3, 4, 10, 25), { start: 3, duration: 4 });
  const end = c.clampRange(8, 6, 10, 25);
  assert.equal(end.start, 8);
  assert.ok(Math.abs(end.duration - 2) < 1e-9);
  const past = c.clampRange(20, 4, 10, 25);
  assert.equal(past.start, 10 - 1 / 25);
  assert.ok(past.duration >= 1 / 25);
  assert.equal(c.clampRange(-5, 4, 0, 25).start, 0);
});

test("frame args seek before input, slightly early, one frame", () => {
  const args = c.frameArgs({ src: "/v.mov", out: "/o.png", start: 3.2, fps: 25 });
  assert.ok(args.indexOf("-ss") < args.indexOf("-i"));
  assert.equal(after(args, "-ss"), (3.2 - 0.01).toFixed(6));
  assert.equal(after(args, "-frames:v"), "1");
  assert.equal(args.at(-1), "/o.png");
  assert.ok(!args.includes("-q:v"));
  assert.equal(after(c.frameArgs({ src: "a", out: "b.jpg", start: 0, fps: 25, format: "jpg" }), "-q:v"), "2");
  assert.equal(after(c.frameArgs({ src: "a", out: "b", start: 0, fps: 25 }), "-ss"), "0.000000");
});

test("accurate clip re-encodes with colour tags and optional audio", () => {
  const args = c.clipArgs({ src: "s", out: "o.mp4", start: 1, duration: 4, fps: 25, encoder: "h264_videotoolbox", height: 2160, color: { primaries: "bt709", transfer: "unknown", space: "bt709" } });
  assert.equal(after(args, "-t"), "4.000000");
  assert.equal(after(args, "-c:v"), "h264_videotoolbox");
  assert.equal(after(args, "-b:v"), "45M");
  assert.equal(after(args, "-color_primaries"), "bt709");
  assert.ok(!args.includes("-color_trc"));
  assert.ok(args.includes("0:a:0?"));
  assert.equal(after(args, "-c:a"), "aac");
  const silent = c.clipArgs({ src: "s", out: "o.mp4", start: 1, duration: 4, fps: 25, audio: false });
  assert.ok(silent.includes("-an") && !silent.includes("0:a:0?"));
  assert.equal(after(silent, "-crf"), "16");
});

test("fast clip stream-copies and keeps the source container", () => {
  const args = c.clipArgs({ src: "s", out: "o.mov", start: 1, duration: 2, fps: 25, mode: "fast" });
  assert.equal(after(args, "-c"), "copy");
  assert.ok(!args.includes("-c:v"));
  assert.equal(c.clipExtension("fast", "MOV"), "mov");
  assert.equal(c.clipExtension("fast", "wmv"), "mov");
  assert.equal(c.clipExtension("accurate", "mov"), "mp4");
});

test("pickEncoder prefers VideoToolbox on macOS", () => {
  const out = " V....D libx264  x\n V....D h264_videotoolbox  y";
  assert.equal(c.pickEncoder(out, "darwin"), "h264_videotoolbox");
  assert.equal(c.pickEncoder(out, "win32"), "libx264");
  assert.equal(c.pickEncoder("", "darwin"), "mpeg4");
});

test("isVideoExtension", () => {
  assert.ok(c.isVideoExtension("MP4"));
  assert.ok(c.isVideoExtension(".mov"));
  assert.ok(!c.isVideoExtension("png"));
});

test("speed retimes video and audio and forces a re-encode", () => {
  const args = c.clipArgs({ src: "s", out: "o.mp4", start: 1, duration: 6, fps: 25, speed: 3 });
  assert.equal(after(args, "-t"), "2.000000");
  assert.equal(after(args, "-vf"), "setpts=PTS/3");
  assert.equal(after(args, "-af"), "atempo=2,atempo=1.5");
  const fast = c.clipArgs({ src: "s", out: "o.mp4", start: 1, duration: 3, fps: 25, mode: "fast", speed: 1.5, audio: false });
  assert.ok(!fast.includes("copy") && fast.includes("-c:v"));
  assert.equal(after(fast, "-vf"), "setpts=PTS/1.5");
  assert.ok(!fast.includes("-af"));
  assert.equal(c.clipExtension("fast", "mov", 1.5), "mp4");
  assert.equal(c.clipExtension("fast", "mov", 1), "mov");
  const normal = c.clipArgs({ src: "s", out: "o.mp4", start: 1, duration: 4, fps: 25 });
  assert.ok(!normal.includes("-vf") && !normal.includes("-af"));
});

test("atempoChain stays within 0.5–2 per step", () => {
  assert.equal(c.atempoChain(1.5), "atempo=1.5");
  assert.equal(c.atempoChain(3), "atempo=2,atempo=1.5");
  assert.equal(c.atempoChain(4), "atempo=2,atempo=2");
});
