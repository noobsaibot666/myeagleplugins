/* global setImmediate */
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createBatchRunner } = require("../js/batch-runner");

function run(results, act = (_batch) => {}) {
  return new Promise((resolve) => {
    const calls = [];
    const states = {};
    const batch = createBatchRunner({
      saveOne: async ({ itemId }) => {
        calls.push(itemId);
        await new Promise((done) => setImmediate(done));
        const result = results[itemId];
        if (result instanceof Error) throw result;
        return result || { ok: true };
      },
      onUpdate: (status) => {
        if (status.finished) resolve({ calls, states, done: status.done, failed: status.failed });
        else states[status.job.itemId] = status.state;
      },
    });
    batch.add(["a", "b", "c"].map((itemId) => ({ itemId, format: "image" })));
    act(batch);
  });
}

test("one failing shot does not stop the others", async () => {
  assert.deepEqual(await run({ a: new Error("boom"), b: { ok: false, code: "failed" } }),
    { calls: ["a", "b", "c"], states: { a: "error", b: "error", c: "saved" }, done: 1, failed: 2 });
});

test("sign-in and plan limits stop the batch", async () => {
  for (const code of ["signin", "plan"]) {
    assert.deepEqual(await run({ a: { ok: false, code } }), { calls: ["a"], states: { a: "error", b: "idle", c: "idle" }, done: 0, failed: 3 });
  }
});

test("cancel drops what has not started, duplicates are ignored", async () => {
  assert.deepEqual((await run({}, (batch) => batch.cancel())).calls, ["a"]);
  assert.deepEqual((await run({}, (batch) => batch.add([{ itemId: "b", format: "image" }]))).calls, ["a", "b", "c"]);
});
