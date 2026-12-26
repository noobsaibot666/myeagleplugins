"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createIncomingFiles } = require("../js/incoming-files");

function setup(options = {}) {
  const files = [];
  const errors = [];
  return { files, errors, incoming: createIncomingFiles({ onFile: (file) => files.push(file), onError: (error) => errors.push(error), ...options }) };
}
const begin = (id, size, fileName = "Shot_HD.mp4") => ["begin", { id, size, fileName, kind: "video", meta: {} }];

test("interleaved downloads are reassembled separately", () => {
  const { files, errors, incoming } = setup();
  incoming.receive(...begin("a", 4));
  incoming.receive(...begin("b", 1));
  incoming.receive("chunk", { id: "a" }, new Uint8Array([1, 2]));
  incoming.receive("chunk", { id: "b" }, new Uint8Array([9]));
  incoming.receive("chunk", { id: "a" }, new Uint8Array([3, 4]));
  incoming.receive("end", { id: "b" });
  incoming.receive("end", { id: "a" });
  assert.deepEqual(files.map((file) => [file.id, [...file.bytes]]), [["b", [9]], ["a", [1, 2, 3, 4]]]);
  assert.deepEqual(errors, []);
});

test("truncated, oversized, unsupported and abandoned downloads fail once", () => {
  const { files, errors, incoming } = setup({ maxBytes: 10 });
  incoming.receive(...begin("short", 3));
  incoming.receive("chunk", { id: "short" }, new Uint8Array(2));
  incoming.receive("end", { id: "short" });
  incoming.receive(...begin("long", 1));
  incoming.receive("chunk", { id: "long" }, new Uint8Array(2));
  incoming.receive("end", { id: "long" });
  incoming.receive(...begin("huge", 11));
  incoming.receive(...begin("script", 1, "x.sh"));
  incoming.receive(...begin("left", 5));
  incoming.abortAll();
  assert.deepEqual(errors.map(({ id }) => id), ["short", "long", "huge", "script", "left"]);
  assert.deepEqual(files, []);
});
