"use strict";

const DEDUPE_WINDOW_MS = 300;
const ACTIVE = new Set(["running", "importing"]);

/**
 * @typedef {"queued"|"running"|"importing"|"done"|"failed"|"cancelled"} JobStatus
 * @typedef {{id: string, kind: "frame"|"clip", spec: any, status: JobStatus, progress: number|null,
 *   error: string, detail: string, result: any, data: Record<string, any>, seq: number,
 *   createdAt: number, attempts: number, dedupeKey: string}} Job
 * @typedef {{setStatus: (s: JobStatus) => void, progress: (f: number|null) => void,
 *   onCancel: (fn: () => void) => void, isCancelled: () => boolean}} JobContext
 */

/**
 * Background job queue: frame grabs jump ahead of clips, N jobs run at once.
 * @param {{runJob: (job: Job, ctx: JobContext) => Promise<any>, concurrency?: number,
 *   onUpdate?: (job: Job) => void, now?: () => number}} options
 */
function createJobQueue({ runJob, concurrency = 2, onUpdate = () => {}, now = Date.now }) {
  /** @type {Job[]} */
  const jobs = [];
  const cancelers = new Map();
  let limit = clampConcurrency(concurrency);
  let seq = 0;

  function clampConcurrency(n) {
    return Math.max(1, Math.min(4, Math.floor(Number(n)) || 1));
  }

  function emit(job) {
    try {
      onUpdate(job);
    } catch (_error) {
      /* UI errors must not break the queue */
    }
  }

  function activeCount() {
    return jobs.filter((j) => ACTIVE.has(j.status)).length;
  }

  function nextJob() {
    let best = null;
    for (const job of jobs) {
      if (job.status !== "queued") continue;
      if (!best) best = job;
      else if (job.kind === "frame" && best.kind !== "frame") best = job;
      else if (job.kind === best.kind && job.seq < best.seq) best = job;
    }
    return best;
  }

  function pump() {
    while (activeCount() < limit) {
      const job = nextJob();
      if (!job) return;
      start(job);
    }
  }

  function start(job) {
    job.status = "running";
    job.progress = null;
    job.error = "";
    job.detail = "";
    job.attempts++;
    let cancelled = false;
    const hooks = [];
    cancelers.set(job.id, () => {
      cancelled = true;
      for (const fn of hooks) {
        try {
          fn();
        } catch (_error) {
          /* ignore */
        }
      }
    });
    /** @type {JobContext} */
    const ctx = {
      setStatus(status) {
        if (cancelled || !ACTIVE.has(job.status)) return;
        job.status = status;
        emit(job);
      },
      progress(fraction) {
        if (cancelled || !ACTIVE.has(job.status)) return;
        job.progress = fraction == null ? null : Math.max(0, Math.min(1, fraction));
        emit(job);
      },
      onCancel(fn) {
        hooks.push(fn);
      },
      isCancelled: () => cancelled,
    };
    emit(job);
    Promise.resolve()
      .then(() => runJob(job, ctx))
      .then(
        (result) => {
          if (cancelled) job.status = "cancelled";
          else {
            job.status = "done";
            job.progress = 1;
            job.result = result;
          }
        },
        (error) => {
          if (cancelled || (error && error.kind === "cancelled")) {
            job.status = "cancelled";
            return;
          }
          job.status = "failed";
          job.error = (error && error.userMessage) || (error && error.message) || String(error);
          job.detail = (error && (error.detail || error.stderr)) || "";
        }
      )
      .finally(() => {
        cancelers.delete(job.id);
        emit(job);
        pump();
      });
  }

  /**
   * Adds a job. Two adds with the same dedupeKey within 300 ms return the first job.
   * @param {{kind: "frame"|"clip", spec: any, dedupeKey?: string}} input
   */
  function add({ kind, spec, dedupeKey = "" }) {
    const t = now();
    if (dedupeKey) {
      const dup = jobs.find((j) => j.dedupeKey === dedupeKey && t - j.createdAt < DEDUPE_WINDOW_MS);
      if (dup) return dup;
    }
    /** @type {Job} */
    const job = {
      id: `job-${t.toString(36)}-${(++seq).toString(36)}`,
      kind,
      spec,
      status: "queued",
      progress: null,
      error: "",
      detail: "",
      result: null,
      data: {},
      seq,
      createdAt: t,
      attempts: 0,
      dedupeKey,
    };
    jobs.push(job);
    emit(job);
    pump();
    return job;
  }

  function get(id) {
    return jobs.find((j) => j.id === id) || null;
  }

  function cancel(id) {
    const job = get(id);
    if (!job) return false;
    if (job.status === "queued") {
      job.status = "cancelled";
      emit(job);
      return true;
    }
    const stop = cancelers.get(id);
    if (stop) {
      stop();
      return true;
    }
    return false;
  }

  /** Re-queues a failed or cancelled job. `job.data` survives, so a runner can resume. */
  function retry(id) {
    const job = get(id);
    if (!job || (job.status !== "failed" && job.status !== "cancelled")) return false;
    job.status = "queued";
    job.progress = null;
    job.error = "";
    job.detail = "";
    emit(job);
    pump();
    return true;
  }

  function clearFinished() {
    for (let i = jobs.length - 1; i >= 0; i--) {
      if (jobs[i].status === "done" || jobs[i].status === "cancelled") jobs.splice(i, 1);
    }
  }

  function setConcurrency(n) {
    limit = clampConcurrency(n);
    pump();
  }

  function counts() {
    const c = { queued: 0, running: 0, done: 0, failed: 0, cancelled: 0 };
    for (const job of jobs) {
      if (ACTIVE.has(job.status)) c.running++;
      else c[job.status]++;
    }
    return c;
  }

  return { add, get, cancel, retry, clearFinished, setConcurrency, counts, list: () => jobs.slice() };
}

module.exports = { createJobQueue, DEDUPE_WINDOW_MS };
