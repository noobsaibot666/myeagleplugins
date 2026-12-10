/* global setTimeout, clearTimeout */
"use strict";

const { spawn } = require("child_process");

const STDERR_TAIL = 4000;

class FfmpegError extends Error {
  /**
   * @param {string} message
   * @param {{kind: "exit"|"timeout"|"cancelled"|"spawn", code?: number|null, stderr?: string}} info
   */
  constructor(message, { kind, code = null, stderr = "" }) {
    super(message);
    this.name = "FfmpegError";
    this.kind = kind;
    this.code = code;
    this.stderr = stderr;
  }
}

/**
 * Turns ffmpeg `-progress pipe:1` output into 0..1 fractions.
 * @param {number} expectedDuration seconds of output expected (0 = unknown)
 * @param {(fraction: number) => void} onProgress
 */
function createProgressParser(expectedDuration, onProgress) {
  let pending = "";
  let last = -1;
  const emit = (value) => {
    const fraction = Math.max(0, Math.min(1, value));
    if (fraction !== last) {
      last = fraction;
      onProgress(fraction);
    }
  };
  return (chunk) => {
    const lines = (pending + chunk).split(/\r?\n/);
    pending = lines.pop() || "";
    for (const line of lines) {
      const eq = line.indexOf("=");
      if (eq < 0) continue;
      const key = line.slice(0, eq).trim();
      const value = line.slice(eq + 1).trim();
      // out_time_ms is (despite its name) microseconds, same as out_time_us.
      if ((key === "out_time_us" || key === "out_time_ms") && expectedDuration > 0) {
        const micros = Number(value);
        if (Number.isFinite(micros) && micros >= 0) emit(micros / 1e6 / expectedDuration);
      } else if (key === "progress" && value === "end") {
        emit(1);
      }
    }
  };
}

/** Last meaningful stderr lines, for the "Details" view. */
function summarizeStderr(stderr) {
  const lines = String(stderr || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  return lines.slice(-12).join("\n");
}

/**
 * Runs ffmpeg/ffprobe asynchronously.
 * @param {string} binary
 * @param {string[]} args
 * @param {{expectedDuration?: number, timeout?: number, onProgress?: (f: number) => void,
 *   collectStdout?: boolean, spawnImpl?: typeof spawn}} [options]
 * @returns {{promise: Promise<{code: number, stdout: string, stderr: string}>, cancel: () => void}}
 */
function runFfmpeg(binary, args, { expectedDuration = 0, timeout = 0, onProgress, collectStdout = false, spawnImpl = spawn } = {}) {
  let child = null;
  let finished = false;
  let stopReason = null;
  let timer = null;

  const promise = new Promise((resolve, reject) => {
    try {
      child = spawnImpl(binary, args, { windowsHide: true });
    } catch (error) {
      reject(new FfmpegError(`Could not start ${binary}: ${error.message}`, { kind: "spawn" }));
      return;
    }
    let stdout = "";
    let stderr = "";
    const parse = onProgress ? createProgressParser(expectedDuration, onProgress) : null;

    child.stdout?.setEncoding?.("utf8");
    child.stderr?.setEncoding?.("utf8");
    child.stdout?.on("data", (chunk) => {
      if (collectStdout) stdout += chunk;
      if (parse) parse(String(chunk));
    });
    child.stderr?.on("data", (chunk) => {
      stderr = (stderr + chunk).slice(-STDERR_TAIL);
    });

    const finish = (fn) => {
      if (finished) return;
      finished = true;
      if (timer) clearTimeout(timer);
      fn();
    };

    child.once("error", (error) =>
      finish(() => reject(new FfmpegError(`Could not start ${binary}: ${error.message}`, { kind: "spawn", stderr })))
    );
    child.once("close", (code) =>
      finish(() => {
        if (stopReason === "timeout") reject(new FfmpegError("Extraction timed out.", { kind: "timeout", code, stderr }));
        else if (stopReason === "cancelled") reject(new FfmpegError("Cancelled.", { kind: "cancelled", code, stderr }));
        else if (code !== 0) reject(new FfmpegError(`ffmpeg exited with code ${code}.`, { kind: "exit", code, stderr }));
        else resolve({ code, stdout, stderr });
      })
    );

    if (timeout > 0) {
      timer = setTimeout(() => {
        stopReason = "timeout";
        child?.kill("SIGKILL");
      }, timeout);
    }
  });

  const cancel = () => {
    if (finished || !child) return;
    stopReason = "cancelled";
    child.kill("SIGKILL");
  };

  return { promise, cancel };
}

module.exports = { FfmpegError, createProgressParser, summarizeStderr, runFfmpeg };
