"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { DEFAULT_SETTINGS, SETTINGS_KEY, loadSettings, saveSettings } = require("../js/settings");

test("settings survive a round trip and reject bad values", () => {
  const data = {};
  const storage = { getItem: (key) => data[key] ?? null, setItem: (key, value) => { data[key] = value; } };
  assert.deepEqual(loadSettings(storage), DEFAULT_SETTINGS);
  assert.equal(saveSettings(storage, { ...DEFAULT_SETTINGS, format: "gif", addSearchTag: true }), true);
  assert.deepEqual(loadSettings(storage), { ...DEFAULT_SETTINGS, format: "gif", addSearchTag: true });
  data[SETTINGS_KEY] = '{"format":"8k","addGeneryTag":"yes"}';
  assert.deepEqual(loadSettings(storage), DEFAULT_SETTINGS);
});
