const test = require("node:test");
const assert = require("node:assert/strict");
const { parseProbe, canPlayNatively } = require("../js/probe");

test("parseProbe reads codec, pixel format, fps and audio", () => {
  const m = parseProbe({
    streams: [
      { codec_type: "video", codec_name: "prores", pix_fmt: "yuv422p10le", width: 1920, height: 1080, avg_frame_rate: "25/1" },
      { codec_type: "audio" },
    ],
    format: { duration: "45.2" },
  });
  assert.equal(m.codec, "prores");
  assert.equal(m.pixFmt, "yuv422p10le");
  assert.equal(m.fps, 25);
  assert.equal(m.duration, 45.2);
  assert.ok(m.hasAudio);
});

test("canPlayNatively matches what Eagle's Chromium decodes", () => {
  // Formats found in the library and verified in Electron 22.
  assert.ok(canPlayNatively({ codec: "h264", pixFmt: "yuv420p" }, "mp4"));
  assert.ok(canPlayNatively({ codec: "hevc", pixFmt: "yuv420p10le" }, "mp4"));
  assert.ok(canPlayNatively({ codec: "av1", pixFmt: "yuv420p" }, "MP4"));
  assert.ok(!canPlayNatively({ codec: "prores", pixFmt: "yuv422p10le" }, "mp4"));
  // Other cases that need a preview copy.
  assert.ok(!canPlayNatively({ codec: "h264", pixFmt: "yuv422p" }, "mov"));
  assert.ok(!canPlayNatively({ codec: "h264", pixFmt: "yuv420p10le" }, "mp4"));
  assert.ok(!canPlayNatively({ codec: "h264", pixFmt: "yuv420p" }, "avi"));
  assert.ok(!canPlayNatively({ codec: "mpeg2video", pixFmt: "yuv420p" }, "mp4"));
  assert.ok(!canPlayNatively(null, "mp4"));
});
