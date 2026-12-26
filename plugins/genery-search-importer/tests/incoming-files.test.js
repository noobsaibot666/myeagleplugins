/* global Buffer */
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
  incoming.receive(...begin("a", 12));
  incoming.receive(...begin("b", 4, "b.gif"));
  incoming.receive("chunk", { id: "a" }, Buffer.from("\0\0\0\x18ft"));
  incoming.receive("chunk", { id: "b" }, Buffer.from("GIF8"));
  incoming.receive("chunk", { id: "a" }, Buffer.from("ypisom"));
  incoming.receive("end", { id: "b" });
  incoming.receive("end", { id: "a" });
  assert.deepEqual(files.map((file) => [file.id, file.bytes.toString("latin1")]), [["b", "GIF8"], ["a", "\0\0\0\x18ftypisom"]]);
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

test("a file whose content does not match its name is never imported", () => {
  const { files, errors, incoming } = setup();
  for (const [id, fileName, content] of [["playlist", "a_HD.mp4", "#EXTM3U\n#EXT-X-VERSION:7"], ["page", "a.gif", "<!doctype html>"], ["error", "a_SD.jpg", "{\"error\":1}"]]) {
    incoming.receive(...begin(id, content.length, fileName));
    incoming.receive("chunk", { id }, Buffer.from(content));
    incoming.receive("end", { id });
  }
  assert.deepEqual(files, []);
  assert.match(errors[0].message, /streaming list/);
  assert.deepEqual(errors.map(({ id }) => id), ["playlist", "page", "error"]);
});
