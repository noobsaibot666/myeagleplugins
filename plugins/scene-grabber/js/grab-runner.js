"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { buildName, uniqueName } = require("./naming");
const { toTimecode, formatSeconds } = require("./timecode");
const { frameArgs, clipArgs, clipExtension } = require("./extract-commands");
const { runFfmpeg, summarizeStderr } = require("./ffmpeg-runner");

const FRAME_TIMEOUT = 30 * 1000;
const CLIP_TIMEOUT = 10 * 60 * 1000;
const TEMP_ROOT = path.join(os.tmpdir(), "scene-grabber", "out");

/** Error with a short message for the user and technical detail behind "Details". */
class GrabError extends Error {
  constructor(userMessage, detail = "") {
    super(userMessage);
    this.userMessage = userMessage;
    this.detail = detail;
  }
}

/**
 * @typedef {{
 *   kind: "frame"|"clip",
 *   source: {id: string, name: string, filePath: string, ext: string, folders: string[]},
 *   start: number, duration: number, speed?: number,
 *   media: {fps: number, height: number, color?: object, duration: number},
 *   settings: ReturnType<typeof import("./settings").normalizeSettings>,
 *   n: number, tags: string[], ffmpeg: string, encoder: string
 * }} GrabSpec
 */

/**
 * Builds the queue's runJob: resolve folder + name → ffmpeg to temp → import → clean up.
 * A failed import keeps the temp file in job.data so Retry only re-imports.
 * @param {{importer: ReturnType<typeof import("./eagle-import").createEagleImporter>,
 *   run?: typeof runFfmpeg, fsImpl?: typeof fs, tempRoot?: string, onNote?: (msg: string) => void}} deps
 */
function createGrabRunner({ importer, run = runFfmpeg, fsImpl = fs, tempRoot = TEMP_ROOT, onNote = () => {} }) {
  async function extract(job, ctx, spec) {
    const { kind, source, media, settings } = spec;
    if (!source.filePath || !fsImpl.existsSync(source.filePath)) {
      throw new GrabError("Source file not found on disk.", source.filePath || "");
    }
    const speed = spec.speed || 1;
    const ext = kind === "frame" ? settings.frameFormat : clipExtension(settings.clipMode, source.ext, speed);
    const dir = path.join(tempRoot, job.id);
    fsImpl.mkdirSync(dir, { recursive: true });
    const out = path.join(dir, `${job.data.name}.${ext}`);
    const args =
      kind === "frame"
        ? frameArgs({ src: source.filePath, out, start: spec.start, fps: media.fps, format: settings.frameFormat })
        : clipArgs({
            src: source.filePath,
            out,
            start: spec.start,
            duration: spec.duration,
            fps: media.fps,
            mode: settings.clipMode,
            encoder: spec.encoder,
            audio: settings.clipAudio,
            height: media.height,
            color: media.color,
            speed,
          });
    const task = run(spec.ffmpeg, args, {
      expectedDuration: kind === "clip" ? spec.duration / speed : 0,
      timeout: kind === "clip" ? CLIP_TIMEOUT : FRAME_TIMEOUT,
      onProgress: kind === "clip" ? (f) => ctx.progress(f) : undefined,
    });
    ctx.onCancel(task.cancel);
    try {
      await task.promise;
    } catch (error) {
      if (error && error.kind === "cancelled") throw error;
      const message = error && error.kind === "timeout" ? "Extraction timed out." : `Extraction failed${error && error.code != null ? ` (ffmpeg exit ${error.code})` : ""}.`;
      throw new GrabError(message, summarizeStderr(error && error.stderr) || String((error && error.message) || error));
    }
    let size = 0;
    try {
      size = fsImpl.statSync(out).size;
    } catch (_error) {
      size = 0;
    }
    if (!size) throw new GrabError(kind === "frame" ? "No frame at this position." : "ffmpeg produced an empty clip.", out);
    job.data.outputPath = out;
  }

  /** @param {any} job @param {import("./job-queue").JobContext} ctx */
  return async function runGrab(job, ctx) {
    /** @type {GrabSpec} */
    const spec = job.spec;
    const { kind, source, media, settings } = spec;

    if (!job.data.name) {
      const target = await importer.resolveTargetFolder(settings, source);
      if (target.note) onNote(target.note);
      let folderId = target.folderId;
      if (settings.subfolderPerVideo) {
        try {
          folderId = await importer.ensureSubfolder(folderId, source.name);
        } catch (error) {
          throw new GrabError("Could not create the subfolder in Eagle.", String((error && error.message) || error));
        }
      }
      const base = buildName({
        pattern: settings.pattern,
        video: source.name,
        sec: spec.start,
        fps: media.fps,
        kind,
        duration: spec.duration,
        speed: spec.speed || 1,
        n: spec.n,
      });
      const name = uniqueName(base, await importer.takenNames(folderId));
      await importer.reserveName(folderId, name);
      job.data.folderId = folderId;
      job.data.name = name;
    }

    const haveOutput = job.data.outputPath && fsImpl.existsSync(job.data.outputPath);
    if (!haveOutput) await extract(job, ctx, spec);
    if (ctx.isCancelled()) return null;

    ctx.setStatus("importing");
    ctx.progress(null);
    const annotation = [
      `Source: ${source.name}.${source.ext}`,
      `Timecode: ${toTimecode(spec.start, media.fps)}`,
      kind === "clip" ? `Length: ${formatSeconds(spec.duration)} of source` : "",
      kind === "clip" && spec.speed && spec.speed !== 1 ? `Speed: ${spec.speed}×` : "",
      `Eagle item: ${source.id}`,
    ]
      .filter(Boolean)
      .join("\n");
    let itemId;
    try {
      itemId = await importer.importFile({
        path: job.data.outputPath,
        name: job.data.name,
        folderId: job.data.folderId,
        tags: spec.tags,
        annotation,
      });
    } catch (error) {
      throw new GrabError("Saved the file, but Eagle import failed. Retry to import again.", `${String((error && error.message) || error)}\nFile kept at: ${job.data.outputPath}`);
    }
    try {
      fsImpl.rmSync(path.dirname(job.data.outputPath), { recursive: true, force: true });
    } catch (_error) {
      /* temp cleanup is best effort */
    }
    job.data.outputPath = "";
    return { itemId, name: job.data.name, folderId: job.data.folderId };
  };
}

module.exports = { createGrabRunner, GrabError, TEMP_ROOT };
