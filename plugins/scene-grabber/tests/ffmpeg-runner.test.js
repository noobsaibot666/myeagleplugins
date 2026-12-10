/* global setImmediate, setTimeout */
const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { createProgressParser, runFfmpeg, summarizeStderr } = require("../js/ffmpeg-runner");

function fakeSpawn(script) {
  return () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.killed = false;
    child.kill = () => {
      child.killed = true;
      setImmediate(() => child.emit("close", null));
    };
    setImmediate(() => script(child));
    return child;
  };
}

test("progress parser reads out_time_us across chunk boundaries", () => {
  const seen = [];
  const feed = createProgressParser(4, (f) => seen.push(f));
  feed("frame=10\nout_time_us=10000");
  feed("00\nout_time_ms=2000000\n");
  feed("progress=end\n");
  assert.deepEqual(seen, [0.25, 0.5, 1]);
});

test("runFfmpeg resolves on exit 0 and collects stdout", async () => {
  const run = runFfmpeg("ffprobe", [], {
    collectStdout: true,
    spawnImpl: fakeSpawn((c) => {
      c.stdout.emit("data", "{}");
      c.emit("close", 0);
    }),
  });
  const result = await run.promise;
  assert.equal(result.stdout, "{}");
});

test("runFfmpeg rejects with exit code and stderr tail", async () => {
  const run = runFfmpeg("ffmpeg", [], {
    spawnImpl: fakeSpawn((c) => {
      c.stderr.emit("data", "line1\nInvalid data found\n");
      c.emit("close", 1);
    }),
  });
  await assert.rejects(run.promise, (e) => e.kind === "exit" && e.code === 1 && /Invalid data/.test(e.stderr));
});

test("runFfmpeg times out and cancels", async () => {
  const hang = fakeSpawn(() => {});
  await assert.rejects(runFfmpeg("ffmpeg", [], { timeout: 20, spawnImpl: hang }).promise, (e) => e.kind === "timeout");
  const run = runFfmpeg("ffmpeg", [], { spawnImpl: hang });
  setTimeout(run.cancel, 5);
  await assert.rejects(run.promise, (e) => e.kind === "cancelled");
});

test("spawn errors become FfmpegError", async () => {
  const run = runFfmpeg("nope", [], { spawnImpl: fakeSpawn((c) => c.emit("error", new Error("ENOENT"))) });
  await assert.rejects(run.promise, (e) => e.kind === "spawn");
});

test("summarizeStderr keeps the last lines", () => {
  const text = Array.from({ length: 30 }, (_, i) => `l${i}`).join("\n");
  assert.equal(summarizeStderr(text).split("\n").length, 12);
});
