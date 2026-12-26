"use strict";

// Electron is provided by Eagle; it is not bundled with this plugin.
// @ts-expect-error Electron's types are not part of the workspace dependencies.
const { contextBridge, ipcRenderer } = require("electron");

const TYPES = ["begin", "chunk", "end", "abort", "intent", "selection", "quick-save", "account", "progress", "still"];

contextBridge.exposeInMainWorld("eagleGeneryHost", {
  /** @param {unknown} type @param {unknown} payload @param {unknown} [data] */
  send(type, payload, data) {
    if (typeof type !== "string" || !TYPES.includes(type)) return;
    ipcRenderer.sendToHost("eagle-genery", type, payload, data instanceof Uint8Array ? data : null);
  },
});
