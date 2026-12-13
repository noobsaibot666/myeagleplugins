const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createGrabRunner } = require("../js/grab-runner");
const { normalizeSettings } = require("../js/settings");

function setup({ importFails = 0, ffmpegFails = false } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sg-test-"));
  const src = path.join(tmp, "video.mov");
  fs.writeFileSync(src, "x");
  const imports = [];
  let importCalls = 0;
  let ffmpegCalls = 0;
  const importer = {
    resolveTargetFolder: async () => ({ folderId: "F1", note: "" }),
    ensureSubfolder: async () => "SUB",
    takenNames: async () => new Set(["clip_00-00-03-05_frame"]),
    reserveName: async () => {},
    importFile: async (o) => {
      importCalls++;
      if (importCalls <= importFails) throw new Error("eagle busy");
      imports.push({ ...o, exists: fs.existsSync(o.path) });
      return "ITEM1";
    },
  };
  const run = (_bin, args) => {
    ffmpegCalls++;
    if (ffmpegFails) {
      const e = Object.assign(new Error("x"), { kind: "exit", code: 1, stderr: "moov atom not found" });
      return { promise: Promise.reject(e), cancel() {} };
    }
    fs.writeFileSync(args.at(-1), "data");
    return { promise: Promise.resolve({ code: 0 }), cancel() {} };
  };
  const runner = createGrabRunner({ importer, run, tempRoot: path.join(tmp, "out") });
  const ctx = { setStatus() {}, progress() {}, onCancel() {}, isCancelled: () => false };
  const job = (over = {}) => ({
    id: "job1",
    data: {},
    spec: {
      kind: "frame",
      source: { id: "SRC", name: "Clip", filePath: src, ext: "mov", folders: ["F1"] },
      start: 3.2,
      duration: 0,
      media: { fps: 25, height: 1080, duration: 10 },
      settings: normalizeSettings({}),
      n: 1,
      tags: ["scene-grab", "frame"],
      ffmpeg: "ffmpeg",
      encoder: "libx264",
      ...over,
    },
  });
  return { runner, ctx, job, imports, tmp, counts: () => ({ ffmpegCalls, importCalls }) };
}

test("extracts, imports with unique name and annotation, then removes temp", async () => {
  const s = setup();
  const job = s.job();
  const result = await s.runner(job, s.ctx);
  assert.equal(result.name, "Clip_00-00-03-05_frame_2");
  assert.equal(s.imports[0].folderId, "F1");
  assert.ok(s.imports[0].exists);
  assert.match(s.imports[0].annotation, /Timecode: 00:00:03:05/);
  assert.ok(!fs.existsSync(path.join(s.tmp, "out", "job1")));
});

test("retry after failed import re-imports without re-extracting", async () => {
  const s = setup({ importFails: 1 });
  const job = s.job();
  await assert.rejects(s.runner(job, s.ctx), (e) => /Eagle import failed/.test(e.userMessage) && /File kept at/.test(e.detail));
  assert.ok(fs.existsSync(job.data.outputPath));
  await s.runner(job, s.ctx);
  assert.deepEqual(s.counts(), { ffmpegCalls: 1, importCalls: 2 });
});

test("missing source and ffmpeg errors give clear messages", async () => {
  const s = setup();
  const job = s.job();
  job.spec.source.filePath = "/does/not/exist.mov";
  await assert.rejects(s.runner(job, s.ctx), (e) => e.userMessage === "Source file not found on disk.");
  const f = setup({ ffmpegFails: true });
  await assert.rejects(f.runner(f.job(), f.ctx), (e) => e.userMessage === "Extraction failed (ffmpeg exit 1)." && /moov atom/.test(e.detail));
});

test("a stray speed on the spec never reaches ffmpeg or the name", async () => {
  const seen = [];
  const s = setup();
  const runner = require("../js/grab-runner").createGrabRunner({
    importer: { resolveTargetFolder: async () => ({ folderId: "F1", note: "" }), takenNames: async () => new Set(), reserveName: async () => {}, importFile: async (o) => (seen.push(o.name), "X") },
    run: (_bin, args) => {
      seen.push(args.join(" "));
      require("node:fs").writeFileSync(args.at(-1), "x");
      return { promise: Promise.resolve({ code: 0 }), cancel() {} };
    },
    tempRoot: require("node:path").join(s.tmp, "out2"),
  });
  const job = s.job({ kind: "clip", duration: 4, speed: 3 });
  await runner(job, s.ctx);
  assert.ok(!/setpts|atempo/.test(seen[0]));
  assert.ok(/-t 4\.000000/.test(seen[0]));
  assert.equal(seen[1], "Clip_00-00-03-05_clip-4s");
});

test("subfolder setting routes into the per-video folder", async () => {
  const s = setup();
  const job = s.job({ settings: normalizeSettings({ subfolderPerVideo: true }) });
  await s.runner(job, s.ctx);
  assert.equal(s.imports[0].folderId, "SUB");
});
