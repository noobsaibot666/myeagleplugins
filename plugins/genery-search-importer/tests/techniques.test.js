"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { GROUPS, TECHNIQUES, listTechniques, techniqueName } = require("../js/techniques");

test("groups match the counts Genery shows", () => {
  const counts = Object.fromEntries(GROUPS.map(({ id }) => [id, listTechniques(id).length]));
  assert.deepEqual(counts, { all: 91, popular: 18, camera: 23, angle: 11, frame: 13, staging: 15, time: 15, cuts: 16, look: 24 });
  assert.equal(new Set(TECHNIQUES.map(({ slug }) => slug)).size, 91);
});

test("filter matches every word in any order", () => {
  assert.deepEqual(listTechniques("all", "ZOOM dolly").map(({ slug }) => slug), ["dolly-zoom"]);
  assert.deepEqual(listTechniques("time", "whip"), []);
  assert.equal(listTechniques("popular")[0].slug, "slow-motion");
  assert.equal(techniqueName("tracking-shot"), "Tracking");
  assert.equal(techniqueName("nope"), "");
});
