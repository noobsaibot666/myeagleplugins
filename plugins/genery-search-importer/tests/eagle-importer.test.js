/* global Buffer */
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { getTargetFolders, importFile } = require("../js/eagle-importer");

const file = {
  name: "Heat (1995)", extension: "mp4", bytes: Buffer.from("clip"),
  meta: { itemId: "0b5a3aca-c75a-4eda", description: "Movie still", techniques: ["tracking-shot"], searchTerm: "night" },
};

test("imports into the captured folder with source, tags and cleanup", async () => {
  let seen;
  const eagle = { item: { async addFromPath(location, options) { seen = { location, options, body: fs.readFileSync(location, "utf8") }; return "ID"; } } };
  assert.equal(await importFile(eagle, file, { folderIds: ["F"], settings: { addSearchTag: true } }), "ID");
  assert.equal(seen.body, "clip");
  assert.equal(path.extname(seen.location), ".mp4");
  assert.deepEqual(seen.options, {
    name: "Heat (1995)", website: "https://genery.io/item/0b5a3aca-c75a-4eda", annotation: "Movie still",
    tags: ["Genery", "Tracking", "night"], folders: ["F"],
  });
  assert.equal(fs.existsSync(path.dirname(seen.location)), false);
});

test("a failed import reports the error and still cleans up", async () => {
  let location;
  const eagle = { item: { async addFromPath(value) { location = value; throw new Error("disk full"); } } };
  await assert.rejects(importFile(eagle, file, { folderIds: [], settings: {} }), /disk full/);
  assert.equal(fs.existsSync(path.dirname(location)), false);
  await assert.rejects(importFile({ item: { addFromPath: async () => "" } }, file, { folderIds: [], settings: {} }), /item ID/);
});

test("target folders fall back to the library", async () => {
  assert.deepEqual(await getTargetFolders({ folder: { getSelected: async () => [{ id: "A", name: "Refs" }, { id: "B", name: "Cam" }] } }), { ids: ["A", "B"], label: "Refs, Cam" });
  assert.deepEqual(await getTargetFolders({ folder: { getSelected: async () => { throw new Error("switching"); } } }), { ids: [], label: "Library" });
});
