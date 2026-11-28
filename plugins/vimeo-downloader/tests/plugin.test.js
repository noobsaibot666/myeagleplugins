"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { URL } = require("node:url");
const { EventEmitter } = require("node:events");

function loadPlugin(spawn = () => {}, processMock = { platform: "win32", env: {} }) {
  const element = { addEventListener() {} };
  const context = {
    require: (name) => name === "child_process" ? { spawn } : require(name),
    URL,
    process: processMock,
    document: { getElementById: () => element },
    eagle: { onPluginCreate() {}, onPluginShow() {}, onThemeChanged() {} },
  };
  return vm.runInNewContext(
    fs.readFileSync(require.resolve("../js/plugin"), "utf8") + "\n({ isLikelyVimeoUrl, execYtDlp, which });",
    context,
  );
}

test("accepts Vimeo video hosts and rejects URLs that only contain Vimeo text", () => {
  const { isLikelyVimeoUrl } = loadPlugin();
  assert.equal(isLikelyVimeoUrl("https://vimeo.com/12345?share=copy"), true);
  assert.equal(isLikelyVimeoUrl("https://player.vimeo.com/video/12345?h=privateLink"), true);
  assert.equal(isLikelyVimeoUrl("https://example.com/vimeo.com/123"), false);
  assert.equal(isLikelyVimeoUrl("https://vimeo.com.evil.example/vimeo.com/123"), false);
  assert.equal(isLikelyVimeoUrl("https://user:pass@vimeo.com/123"), false);
});

test("yt-dlp output is framed independently per stream and flushed on close", async () => {
  const child = new EventEmitter();
  for (const stream of ["stdout", "stderr"]) {
    child[stream] = new EventEmitter();
    child[stream].setEncoding = () => {};
  }
  const { execYtDlp } = loadPlugin(() => child);
  const lines = [];
  const done = execYtDlp([], { onLine: (line, isErr) => lines.push([line, isErr]) });
  child.stderr.emit("data", "password pro");
  child.stdout.emit("data", "/tmp/out");
  child.stderr.emit("data", "tected\r\n");
  child.stdout.emit("data", ".mp4");
  child.emit("close", 0);
  await done;
  assert.deepEqual(lines, [["password protected", true], ["/tmp/out.mp4", false]]);
});

test("which trims CRLF and takes the first matching binary path", async () => {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  const { which } = loadPlugin(() => child);
  const pending = which("yt-dlp");
  child.stdout.emit("data", "C:\\Tools\\yt-dlp.exe\r\nC:\\Other\\yt-dlp.exe\r\n");
  child.emit("close", 0);
  assert.equal(await pending, "C:\\Tools\\yt-dlp.exe");
});
