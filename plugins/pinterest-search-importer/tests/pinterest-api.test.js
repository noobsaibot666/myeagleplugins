/* global AbortSignal */
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { URL } = require("node:url");
const { getSearchApiScript, getSimilarApiScript, parseSearchApiResult } = require("../js/pinterest-api");

test("visual search requests the seed Pin's full image and uses the response cursor", async () => {
  const script = getSimilarApiScript("1104085664920412828", "previous");
  const payload = await vm.runInNewContext(script, {
    encodeURIComponent,
    document: { cookie: "_auth=1" },
    AbortSignal,
    fetch: async (url, init) => {
      const request = new URL(url, "https://www.pinterest.com");
      assert.equal(request.pathname, "/resource/VisualSearchFlashlightUnifiedResource/get/");
      assert.equal(request.searchParams.get("source_url"), "/pin/1104085664920412828/visual-search/");
      const { options } = JSON.parse(request.searchParams.get("data"));
      assert.deepEqual(options.crop, { x: 0, y: 0, w: 1, h: 1 });
      assert.deepEqual(options.bookmarks, ["previous"]);
      assert.equal(init.credentials, "include");
      return { ok: true, status: 200, json: async () => ({
        resource: { options: { bookmarks: ["next"] } },
        resource_response: { status: "success", data: { results: [
          { id: "1104085664920412828", type: "pin", images: { orig: { url: "https://i.pinimg.com/originals/seed.jpg" } } },
          { id: "42", type: "pin", images: { orig: { url: "https://i.pinimg.com/originals/match.jpg" } } },
        ] } },
      }) };
    },
  });
  const page = parseSearchApiResult(payload);
  assert.equal(page.ok, true);
  assert.equal(page.bookmark, "next");
  assert.deepEqual(Array.from(page.results, (pin) => pin.pinId), ["42"]);
});

test("unexpected Pinterest responses fail so the renderer can retry or fall back", async () => {
  const payload = await vm.runInNewContext(getSearchApiScript("chairs"), {
    document: { cookie: "" },
    AbortSignal,
    fetch: async () => ({ ok: true, status: 200, json: async () => ({ unexpected: true }) }),
  });
  assert.equal(parseSearchApiResult(payload).ok, false);
});
