"use strict";

const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");
const { pickEncoder } = require("./extract-commands");

const isWindows = process.platform === "win32";
const exe = (name) => (isWindows ? `${name}.exe` : name);
// Eagle launched from the Dock does not inherit the shell PATH, so check the usual spots too.
const FALLBACK_DIRS = isWindows ? [] : ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"];

/** Resolves a binary with the user's login-shell PATH (or where.exe on Windows). */
function which(bin) {
  return new Promise((resolve) => {
    const options = { env: process.env, timeout: 5000, windowsHide: true };
    let child;
    try {
      child = isWindows
        ? spawn("where.exe", [bin], options)
        : spawn(process.env.SHELL || "/bin/zsh", ["-lc", `command -v ${bin}`], options);
    } catch (_error) {
      resolve("");
      return;
    }
    let out = "";
    child.stdout.on("data", (d) => (out += d.toString()));
    child.on("close", (code) => {
      const found = out.trim().split(/\r?\n/)[0].trim();
      resolve(code === 0 && found ? found : "");
    });
    child.on("error", () => resolve(""));
  });
}

/** Runs `<bin> -version` (ffmpeg/ffprobe only accept the single-dash form). */
function verifyBinary(binPath) {
  return new Promise((resolve) => {
    if (!binPath) return resolve(false);
    let child;
    try {
      child = spawn(binPath, ["-version"], { timeout: 5000, windowsHide: true });
    } catch (_error) {
      resolve(false);
      return;
    }
    child.on("close", (code) => resolve(code === 0));
    child.on("error", () => resolve(false));
  });
}

function readOutput(binPath, args) {
  return new Promise((resolve) => {
    let out = "";
    let child;
    try {
      child = spawn(binPath, args, { timeout: 8000, windowsHide: true });
    } catch (_error) {
      resolve("");
      return;
    }
    child.stdout.on("data", (d) => (out += d.toString()));
    child.on("close", () => resolve(out));
    child.on("error", () => resolve(""));
  });
}

async function findBinary(name, configured, preferredDir) {
  const candidates = [configured];
  if (preferredDir) candidates.push(path.join(preferredDir, exe(name)));
  for (const candidate of candidates) {
    if (candidate && (await verifyBinary(candidate))) return { path: candidate, ok: true };
  }
  const discovered = await which(name);
  if (discovered && (await verifyBinary(discovered))) return { path: discovered, ok: true };
  for (const dir of FALLBACK_DIRS) {
    const candidate = path.join(dir, exe(name));
    if (fs.existsSync(candidate) && (await verifyBinary(candidate))) return { path: candidate, ok: true };
  }
  return { path: configured || discovered || "", ok: false };
}

/**
 * Finds ffmpeg, then ffprobe (next to ffmpeg first), and the best H.264 encoder.
 * @param {{ffmpeg?: string, ffprobe?: string}} configured
 */
async function detectBinaries(configured = {}) {
  const ffmpeg = await findBinary("ffmpeg", configured.ffmpeg || "", "");
  const ffprobe = await findBinary("ffprobe", configured.ffprobe || "", ffmpeg.ok ? path.dirname(ffmpeg.path) : "");
  const encoder = ffmpeg.ok ? pickEncoder(await readOutput(ffmpeg.path, ["-hide_banner", "-encoders"])) : "libx264";
  return { ffmpeg, ffprobe, encoder };
}

module.exports = { which, verifyBinary, detectBinaries };
