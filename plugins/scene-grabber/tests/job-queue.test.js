/* global setImmediate */
const test = require("node:test");
const assert = require("node:assert/strict");
const { createJobQueue } = require("../js/job-queue");

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => ((resolve = res), (reject = rej)));
  return { promise, resolve, reject };
}
const tick = () => new Promise((r) => setImmediate(r));

test("caps concurrency and prioritises frames over clips", async () => {
  const started = [];
  const pending = new Map();
  const q = createJobQueue({
    concurrency: 1,
    runJob: (job) => {
      started.push(job.spec);
      const d = deferred();
      pending.set(job.spec, d);
      return d.promise;
    },
  });
  q.add({ kind: "clip", spec: "c1" });
  q.add({ kind: "clip", spec: "c2" });
  q.add({ kind: "frame", spec: "f1" });
  await tick();
  assert.deepEqual(started, ["c1"]);
  pending.get("c1").resolve();
  await tick();
  await tick();
  assert.deepEqual(started, ["c1", "f1"]);
  pending.get("f1").resolve();
  await tick();
  await tick();
  assert.deepEqual(started, ["c1", "f1", "c2"]);
});

test("failures carry user message and detail; retry keeps job.data", async () => {
  let calls = 0;
  const q = createJobQueue({
    runJob: async (job) => {
      calls++;
      if (calls === 1) {
        job.data.outputPath = "/tmp/x.png";
        const e = new Error("raw");
        e.userMessage = "Extraction failed.";
        e.detail = "stderr";
        throw e;
      }
      return job.data.outputPath;
    },
  });
  const job = q.add({ kind: "frame", spec: {} });
  await tick();
  await tick();
  assert.equal(job.status, "failed");
  assert.equal(job.error, "Extraction failed.");
  assert.equal(job.detail, "stderr");
  assert.deepEqual(q.counts(), { queued: 0, running: 0, done: 0, failed: 1, cancelled: 0 });
  assert.ok(q.retry(job.id));
  await tick();
  await tick();
  assert.equal(job.status, "done");
  assert.equal(job.result, "/tmp/x.png");
  assert.equal(job.attempts, 2);
});

test("dedupes identical grabs within 300 ms", () => {
  let now = 1000;
  const q = createJobQueue({ runJob: () => new Promise(() => {}), now: () => now });
  const a = q.add({ kind: "frame", spec: 1, dedupeKey: "v:80" });
  const b = q.add({ kind: "frame", spec: 2, dedupeKey: "v:80" });
  assert.equal(a, b);
  now += 400;
  assert.notEqual(q.add({ kind: "frame", spec: 3, dedupeKey: "v:80" }), a);
});

test("cancel stops queued and running jobs", async () => {
  let stopped = false;
  const q = createJobQueue({
    concurrency: 1,
    runJob: (_job, ctx) =>
      new Promise((_res, rej) => {
        ctx.onCancel(() => {
          stopped = true;
          const e = new Error("Cancelled");
          e.kind = "cancelled";
          rej(e);
        });
      }),
  });
  const a = q.add({ kind: "clip", spec: 1 });
  const b = q.add({ kind: "clip", spec: 2 });
  await tick();
  assert.ok(q.cancel(b.id));
  assert.equal(b.status, "cancelled");
  assert.ok(q.cancel(a.id));
  await tick();
  await tick();
  assert.ok(stopped);
  assert.equal(a.status, "cancelled");
});

test("progress and status updates reach onUpdate", async () => {
  const seen = [];
  const q = createJobQueue({
    onUpdate: (j) => seen.push(`${j.status}:${j.progress}`),
    runJob: async (_job, ctx) => {
      ctx.progress(0.5);
      ctx.setStatus("importing");
    },
  });
  q.add({ kind: "clip", spec: 1 });
  await tick();
  await tick();
  assert.deepEqual(seen, ["queued:null", "running:null", "running:0.5", "importing:0.5", "done:1"]);
});
