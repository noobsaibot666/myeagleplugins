"use strict";

/** @typedef {"image"|"image-hd"|"video"|"gif"} SaveFormat */
/** @typedef {{format: SaveFormat, addGeneryTag: boolean, addTechniqueTags: boolean, addSearchTag: boolean}} ImportSettings */
const SETTINGS_KEY = "genery-search-importer:settings";
const FORMATS = Object.freeze(["image", "image-hd", "video", "gif"]);
/** @type {Readonly<ImportSettings>} */
const DEFAULT_SETTINGS = Object.freeze({ format: "image", addGeneryTag: true, addTechniqueTags: true, addSearchTag: false });

/** @returns {ImportSettings} */
function normalizeSettings(value) {
  const input = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  const flag = (key) => (typeof input[key] === "boolean" ? input[key] : DEFAULT_SETTINGS[key]);
  return {
    format: FORMATS.includes(input.format) ? input.format : DEFAULT_SETTINGS.format,
    addGeneryTag: flag("addGeneryTag"),
    addTechniqueTags: flag("addTechniqueTags"),
    addSearchTag: flag("addSearchTag"),
  };
}

function loadSettings(storage) {
  try { return normalizeSettings(JSON.parse(storage.getItem(SETTINGS_KEY))); } catch (_error) { return { ...DEFAULT_SETTINGS }; }
}

function saveSettings(storage, settings) {
  try { storage.setItem(SETTINGS_KEY, JSON.stringify(normalizeSettings(settings))); return true; } catch (_error) { return false; }
}

module.exports = { SETTINGS_KEY, FORMATS, DEFAULT_SETTINGS, normalizeSettings, loadSettings, saveSettings };
