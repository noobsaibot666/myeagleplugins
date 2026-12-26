"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { ORIGIN } = require("./genery-bridge");
const { normalizeSettings } = require("./settings");
const { techniqueName } = require("./techniques");

const unique = (values) => [...new Set(values.filter((value) => typeof value === "string" && value.trim()))];

/** @returns {Promise<{ids: string[], label: string}>} */
async function getTargetFolders(eagleApi) {
  try {
    const folders = (await eagleApi?.folder?.getSelected?.()) || [];
    const ids = unique(folders.map((folder) => folder?.id));
    return { ids, label: ids.length ? folders.map((folder) => folder.name).filter(Boolean).join(", ") : "Library" };
  } catch (_error) {
    // Eagle can briefly have no active library while switching libraries.
    return { ids: [], label: "Library" };
  }
}

function buildTags(meta, settings) {
  const options = normalizeSettings(settings);
  return unique([
    ...(options.addGeneryTag ? ["Genery"] : []),
    ...(options.addTechniqueTags ? meta.techniques.map(techniqueName) : []),
    ...(options.addSearchTag ? [meta.searchTerm] : []),
  ]);
}

/** Write the bytes to a private temporary file, then let Eagle copy it into the library. */
async function importFile(eagleApi, file, { folderIds, settings, tempFs = fs.promises }) {
  if (typeof eagleApi?.item?.addFromPath !== "function") throw new Error("Eagle file import is unavailable.");
  const directory = await tempFs.mkdtemp(path.join(os.tmpdir(), "eagle-genery-"));
  try {
    const temporaryFile = path.join(directory, `genery.${file.extension}`);
    await tempFs.writeFile(temporaryFile, file.bytes, { mode: 0o600 });
    const itemId = await eagleApi.item.addFromPath(temporaryFile, {
      name: file.name,
      website: file.meta.itemId ? `${ORIGIN}/item/${file.meta.itemId}` : ORIGIN,
      annotation: file.meta.description,
      tags: buildTags(file.meta, settings),
      folders: [...folderIds],
    });
    if (typeof itemId !== "string" || !itemId.trim()) throw new Error("Eagle did not return an imported item ID.");
    return itemId;
  } finally {
    // A failed cleanup must not turn a finished import into an error.
    await tempFs.rm(directory, { recursive: true, force: true }).catch(() => {});
  }
}

module.exports = { getTargetFolders, buildTags, importFile };
