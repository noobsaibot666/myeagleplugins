"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const bridge = require("../js/genery-bridge");

test("only the Genery origin is trusted", () => {
  assert.equal(bridge.isGeneryUrl("https://genery.io/effects"), true);
  for (const url of ["http://genery.io/", "https://genery.io.evil.test/", "https://user@genery.io/", "https://accounts.google.com/", "", null]) {
    assert.equal(bridge.isGeneryUrl(url), false, String(url));
  }
});

test("locations describe techniques and searches", () => {
  assert.equal(bridge.describeLocation("https://genery.io/effects/bullet-time").technique, "bullet-time");
  assert.equal(bridge.describeLocation("https://genery.io/effects").technique, "");
  assert.equal(bridge.describeLocation("https://genery.io/search?query=neon+rain").searchTerm, "neon rain");
  assert.equal(bridge.describeLocation("https://evil.test/effects/zoom").onGenery, false);
  assert.throws(() => bridge.techniqueUrl("../settings"));
});

test("file names lose the quality suffix and paths", () => {
  assert.deepEqual(bridge.parseFileName("Heat (1995)_HD.mp4"), { name: "Heat (1995)", extension: "mp4" });
  assert.deepEqual(bridge.parseFileName("Heat (1995)_SD.JPG"), { name: "Heat (1995)", extension: "jpg" });
  assert.deepEqual(bridge.parseFileName("../../etc/Shot.gif"), { name: "Shot", extension: "gif" });
  for (const name of ["run.sh", "board.zip", "", null]) assert.equal(bridge.parseFileName(name), null);
});

test("metadata from the page is cleaned", () => {
  assert.deepEqual(bridge.normalizeMeta({ itemId: "../x", description: " a \n b ", techniques: ["zoom", "zoom", "<b>", 4], searchTerm: 3 }),
    { itemId: "", description: "a b", techniques: ["zoom"], searchTerm: "" });
  assert.deepEqual(bridge.normalizeMeta(null), { itemId: "", description: "", techniques: [], searchTerm: "" });
});
