const test = require("node:test");
const assert = require("node:assert/strict");
const { normalizeSettings, buildTags, nextCounter, DEFAULT_SETTINGS } = require("../js/settings");
const { createEagleImporter, flattenFolders } = require("../js/eagle-import");

function memoryStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) };
}

test("normalizeSettings rejects bad values", () => {
  const s = normalizeSettings({ destination: "nowhere", frameFormat: "gif", clipDuration: 999, concurrency: 9, pattern: "" });
  assert.equal(s.destination, DEFAULT_SETTINGS.destination);
  assert.equal(s.frameFormat, "png");
  assert.equal(s.clipDuration, 4);
  assert.equal(s.concurrency, 2);
  assert.equal(s.pattern, DEFAULT_SETTINGS.pattern);
  assert.equal(normalizeSettings({ clipDuration: 2.44 }).clipDuration, 2.4);
});

test("buildTags merges user tags and kind", () => {
  assert.deepEqual(buildTags({ tags: "scene-grab, ref ,", addKindTag: true }, "clip"), ["scene-grab", "ref", "clip"]);
  assert.deepEqual(buildTags({ tags: "", addKindTag: false }, "frame"), []);
});

test("counters persist per item", () => {
  const st = memoryStorage();
  assert.equal(nextCounter(st, "a"), 1);
  assert.equal(nextCounter(st, "a"), 2);
  assert.equal(nextCounter(st, "b"), 1);
});

test("flattenFolders walks children once", () => {
  const tree = [{ id: "1", name: "A", children: [{ id: "2", name: "B", children: [] }] }, { id: "2", name: "B" }];
  assert.deepEqual(flattenFolders(tree), [
    { id: "1", name: "A", depth: 0 },
    { id: "2", name: "B", depth: 1 },
  ]);
});

function fakeEagle({ folders = { F1: { id: "F1", name: "Src", children: [] } }, selected = [] } = {}) {
  const created = [];
  return {
    created,
    folder: {
      getById: async (id) => folders[id] || null,
      getSelected: async () => selected,
      getAll: async () => Object.values(folders),
      createSubfolder: async (parentId, { name }) => {
        const f = { id: `N${created.length}`, name, parent: parentId, children: [] };
        created.push(f);
        folders[f.id] = f;
        folders[parentId].children.push(f);
        return f;
      },
      create: async ({ name }) => {
        const f = { id: `R${created.length}`, name, children: [] };
        created.push(f);
        folders[f.id] = f;
        return f;
      },
    },
    item: { get: async () => [{ name: "Taken" }], addFromPath: async () => "ID" },
  };
}

test("resolveTargetFolder falls back with a note", async () => {
  const api = fakeEagle();
  const imp = createEagleImporter(/** @type {any} */ (api));
  assert.deepEqual(await imp.resolveTargetFolder({ destination: "source" }, { folders: ["F1"] }), { folderId: "F1", note: "" });
  const sel = await imp.resolveTargetFolder({ destination: "selected" }, { folders: ["F1"] });
  assert.equal(sel.folderId, "F1");
  assert.match(sel.note, /No folder selected/);
  const chosen = await imp.resolveTargetFolder({ destination: "chosen", chosenFolderId: "gone" }, { folders: [] });
  assert.equal(chosen.folderId, null);
  assert.match(chosen.note, /no longer exists/);
});

test("ensureSubfolder creates once and reuses", async () => {
  const api = fakeEagle();
  const imp = createEagleImporter(/** @type {any} */ (api));
  const [a, b] = await Promise.all([imp.ensureSubfolder("F1", "Film"), imp.ensureSubfolder("F1", "Film")]);
  assert.equal(a, b);
  assert.equal(api.created.length, 1);
  assert.equal(api.created[0].name, "Film – Scenes");
  const fresh = createEagleImporter(/** @type {any} */ (api));
  assert.equal(await fresh.ensureSubfolder("F1", "Film"), a);
  assert.equal(api.created.length, 1);
});

test("takenNames and reserveName", async () => {
  const imp = createEagleImporter(/** @type {any} */ (fakeEagle()));
  await imp.reserveName("F1", "New");
  const names = await imp.takenNames("F1");
  assert.ok(names.has("taken") && names.has("new"));
});

test("preview speed and mute are validated; old clipSpeed setting migrates", () => {
  assert.equal(normalizeSettings({ playbackSpeed: 3 }).playbackSpeed, 3);
  assert.equal(normalizeSettings({ playbackSpeed: "1.5" }).playbackSpeed, 1.5);
  assert.equal(normalizeSettings({ playbackSpeed: 2 }).playbackSpeed, 1);
  assert.equal(normalizeSettings({ clipSpeed: 3 }).playbackSpeed, 3);
  assert.ok(!("clipSpeed" in normalizeSettings({ clipSpeed: 3 })));
  assert.equal(normalizeSettings({ muted: true }).muted, true);
  assert.equal(normalizeSettings({ muted: "yes" }).muted, false);
});
