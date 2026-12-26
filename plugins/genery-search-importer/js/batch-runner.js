"use strict";

// These affect every remaining shot, so continuing would only repeat the error.
const STOPS_BATCH = new Set(["signin", "plan", "cancelled"]);

/**
 * Saves shots one after another, because Genery has a single download menu.
 * @param {{saveOne: (job: any) => Promise<{ok: boolean, code?: string, message?: string}>, onUpdate?: (status: any) => void}} options
 */
function createBatchRunner({ saveOne, onUpdate = () => {} }) {
  const queue = [];
  let running = false;
  let progress = { done: 0, failed: 0, total: 0 };

  const notify = (change) => onUpdate({ ...progress, running, ...change });

  function skipRest(reason) {
    for (const job of queue.splice(0)) {
      progress.failed += 1;
      notify({ job, state: "idle", message: reason });
    }
  }

  async function pump() {
    if (running) return;
    running = true;
    while (queue.length) {
      const job = queue.shift();
      notify({ job, state: "saving" });
      let result;
      try { result = await saveOne(job); } catch (error) {
        result = { ok: false, code: "failed", message: error instanceof Error ? error.message : String(error) };
      }
      if (result.ok) progress.done += 1; else progress.failed += 1;
      notify({ job, state: result.ok ? "saved" : "error", message: result.message, code: result.code });
      if (!result.ok && STOPS_BATCH.has(result.code)) skipRest(result.message);
    }
    running = false;
    notify({ finished: true });
    progress = { done: 0, failed: 0, total: 0 };
  }

  return {
    /** Jobs already waiting for the same shot and format are not added twice. */
    add(jobs) {
      const fresh = jobs.filter((job) => !queue.some((other) => other.itemId === job.itemId && other.format === job.format));
      queue.push(...fresh);
      progress.total += fresh.length;
      void pump();
    },
    cancel() { skipRest("Cancelled."); },
    isRunning: () => running,
  };
}

module.exports = { createBatchRunner };
