"use strict";

const { sanitize } = require("./naming");

/** Flattens Eagle's folder tree into [{id, name, depth}] for a picker. */
function flattenFolders(folders, depth = 0, out = [], seen = new Set()) {
  for (const folder of Array.isArray(folders) ? folders : []) {
    if (!folder || !folder.id || seen.has(folder.id)) continue;
    seen.add(folder.id);
    out.push({ id: folder.id, name: folder.name || "Untitled", depth });
    flattenFolders(folder.children, depth + 1, out, seen);
  }
  return out;
}

/**
 * Creates the Eagle-side helpers. State (subfolder ids, names per folder) is cached
 * for the session; call `reset()` when the selection is reloaded.
 * @param {EagleGlobal} eagleApi
 */
function createEagleImporter(eagleApi) {
  const subfolders = new Map();
  const namesByFolder = new Map();

  async function folderExists(id) {
    if (!id) return false;
    try {
      const folder = await eagleApi.folder.getById(id);
      return Boolean(folder && folder.id);
    } catch (_error) {
      return false;
    }
  }

  /**
   * Picks where a grab goes. Returns null folderId for the library root.
   * @param {{destination: string, chosenFolderId: string}} settings
   * @param {{folders?: string[]}} sourceItem
   * @returns {Promise<{folderId: string|null, note: string}>}
   */
  async function resolveTargetFolder(settings, sourceItem) {
    const sourceFolder = (sourceItem && Array.isArray(sourceItem.folders) && sourceItem.folders[0]) || null;
    if (settings.destination === "selected") {
      try {
        const selected = await eagleApi.folder.getSelected();
        if (selected && selected[0] && selected[0].id) return { folderId: selected[0].id, note: "" };
      } catch (_error) {
        /* fall through */
      }
      return { folderId: sourceFolder, note: "No folder selected in Eagle; saved next to the source video." };
    }
    if (settings.destination === "chosen") {
      if (await folderExists(settings.chosenFolderId)) return { folderId: settings.chosenFolderId, note: "" };
      return { folderId: sourceFolder, note: "Chosen folder no longer exists; saved next to the source video." };
    }
    if (sourceFolder && !(await folderExists(sourceFolder))) return { folderId: null, note: "" };
    return { folderId: sourceFolder, note: "" };
  }

  /** Finds or creates "<video> – Scenes" under parentId (or at the root). */
  async function ensureSubfolder(parentId, videoName) {
    const name = `${sanitize(videoName, 80) || "Video"} – Scenes`;
    const key = `${parentId || "root"}|${name.toLowerCase()}`;
    if (subfolders.has(key)) {
      const cached = await subfolders.get(key);
      if (await folderExists(cached)) return cached;
      subfolders.delete(key);
    }
    const pending = (async () => {
      let siblings = [];
      if (parentId) {
        const parent = await eagleApi.folder.getById(parentId);
        siblings = (parent && parent.children) || [];
      } else {
        siblings = ((await eagleApi.folder.getAll()) || []).filter((f) => !f.parent);
      }
      const existing = siblings.find((f) => f && String(f.name).toLowerCase() === name.toLowerCase());
      if (existing) return existing.id;
      const created = parentId
        ? await eagleApi.folder.createSubfolder(parentId, { name })
        : await eagleApi.folder.create({ name });
      return created.id;
    })();
    subfolders.set(key, pending);
    try {
      return await pending;
    } catch (error) {
      subfolders.delete(key);
      throw error;
    }
  }

  /** Lowercased item names already in a folder, cached; new imports are added to it. */
  async function takenNames(folderId) {
    const key = folderId || "root";
    if (!namesByFolder.has(key)) {
      namesByFolder.set(
        key,
        (async () => {
          try {
            const items = folderId ? await eagleApi.item.get({ folders: [folderId] }) : [];
            return new Set((items || []).map((i) => String(i.name || "").toLowerCase()));
          } catch (_error) {
            return new Set();
          }
        })()
      );
    }
    return namesByFolder.get(key);
  }

  /** Reserves a name so two queued jobs never pick the same one. */
  async function reserveName(folderId, name) {
    (await takenNames(folderId)).add(name.toLowerCase());
  }

  /**
   * @param {{path: string, name: string, folderId: string|null, tags: string[], annotation: string}} o
   * @returns {Promise<string>} new item id
   */
  async function importFile({ path, name, folderId, tags, annotation }) {
    const options = { name, tags, annotation };
    if (folderId) options.folders = [folderId];
    const id = await eagleApi.item.addFromPath(path, options);
    if (!id) throw new Error("Eagle did not return an item id.");
    return id;
  }

  async function listFolders() {
    try {
      return flattenFolders(await eagleApi.folder.getAll());
    } catch (_error) {
      return [];
    }
  }

  function reset() {
    subfolders.clear();
    namesByFolder.clear();
  }

  return { resolveTargetFolder, ensureSubfolder, takenNames, reserveName, importFile, listFolders, reset };
}

module.exports = { createEagleImporter, flattenFolders };
