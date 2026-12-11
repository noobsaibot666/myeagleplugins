const test = require("node:test");
const assert = require("node:assert/strict");
const n = require("../js/naming");

test("default pattern names frames and clips", () => {
  assert.equal(n.buildName({ video: "Interstellar", sec: 83.48, fps: 25, kind: "frame" }), "Interstellar_00-01-23-12_frame");
  assert.equal(n.buildName({ video: "Interstellar", sec: 83.48, fps: 25, kind: "clip", duration: 4 }), "Interstellar_00-01-23-12_clip-4s");
  assert.equal(n.buildName({ video: "A", sec: 0, fps: 25, kind: "clip", duration: 2.4 }), "A_00-00-00-00_clip-2.4s");
});

test("custom patterns support n and date, unknown tokens stay literal", () => {
  const date = new Date(2026, 11, 10);
  assert.equal(n.buildName({ pattern: "{date} {video} #{n} {foo}", video: "Clip", sec: 1, fps: 25, kind: "frame", n: 7, date }), "20261210 Clip #007 {foo}");
});

test("sanitize removes characters that break file names", () => {
  assert.equal(n.sanitize('a/b\\c:d*e?"f<g>h|i'), "a-b-c-d-e-f-g-h-i");
  assert.equal(n.sanitize("  ..hidden. "), "hidden");
  assert.equal(n.sanitize("x".repeat(300)).length, 120);
  assert.equal(n.buildName({ video: "My: Film/Cut", sec: 0, fps: 25, kind: "frame" }), "My- Film-Cut_00-00-00-00_frame");
});

test("empty pattern falls back to default", () => {
  assert.equal(n.normalizePattern("   "), n.DEFAULT_PATTERN);
});

test("uniqueName appends numeric suffixes case-insensitively", () => {
  const taken = new Set(["shot", "shot_2"]);
  assert.equal(n.uniqueName("Shot", taken), "Shot_3");
  assert.equal(n.uniqueName("Other", taken), "Other");
});

test("sped-up clips carry the speed in the name", () => {
  assert.equal(n.buildName({ video: "A", sec: 0, fps: 25, kind: "clip", duration: 4, speed: 3 }), "A_00-00-00-00_clip-4s-3x");
  assert.equal(n.buildName({ video: "A", sec: 0, fps: 25, kind: "clip", duration: 4, speed: 1.5 }), "A_00-00-00-00_clip-4s-1.5x");
  assert.equal(n.typeLabel("frame", 0, 3), "frame");
});
