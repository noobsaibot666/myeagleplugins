const test = require("node:test");
const assert = require("node:assert/strict");
const t = require("../js/timecode");

test("parseFps handles ffprobe rationals and junk", () => {
  assert.equal(t.parseFps("25/1"), 25);
  assert.ok(Math.abs(t.parseFps("24000/1001") - 23.976) < 0.001);
  assert.equal(t.parseFps("29.97"), 29.97);
  assert.equal(t.parseFps("0/0"), 0);
  assert.equal(t.parseFps(""), 0);
  assert.equal(t.parseFps(undefined), 0);
});

test("snapToFrame lands on the displayed frame, tolerating float error", () => {
  assert.equal(t.frameIndex(3.2, 25), 80);
  assert.equal(t.frameIndex(80 / 25 - 1e-6, 25), 80);
  assert.equal(t.frameIndex(3.239, 25), 80);
  assert.equal(t.snapToFrame(1.03, 25), 1.0);
  assert.equal(t.frameIndex(-1, 25), 0);
});

test("timecode is wall-clock and zero padded", () => {
  assert.equal(t.toTimecode(83.48, 25), "00:01:23:12");
  assert.equal(t.toFileTimecode(3723.5, 24), "01-02-03-12");
  assert.equal(t.toTimecode(0, 25), "00:00:00:00");
});

test("fractional rates never produce FF >= the rounded rate", () => {
  const fps = 30000 / 1001;
  for (let i = 0; i < 2000; i++) {
    const { ff } = t.timecodeParts(i / fps, fps);
    assert.ok(ff >= 0 && ff <= 29, `frame ${i} gave ff ${ff}`);
  }
});

test("file timecodes sort in timeline order", () => {
  const fps = 24000 / 1001;
  const names = [5, 59.9, 60, 600.2, 3599.99, 3600].map((s) => t.toFileTimecode(s, fps));
  assert.deepEqual([...names].sort(), names);
});

test("formatSeconds and formatClock", () => {
  assert.equal(t.formatSeconds(4), "4s");
  assert.equal(t.formatSeconds(2.44), "2.4s");
  assert.equal(t.formatClock(65), "1:05");
  assert.equal(t.formatClock(3723), "1:02:03");
  assert.equal(t.formatClock(NaN), "--:--");
});
