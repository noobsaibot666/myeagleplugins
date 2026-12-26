/* global Buffer */
"use strict";

const MAX_FILE_BYTES = 500 * 1024 * 1024;
const { normalizeMeta, parseFileName } = require("./genery-bridge");

/**
 * Reassembles files that the Genery page hands over in chunks.
 * @param {{onFile: (file: any) => void, onError: (failure: {id: string, message: string}) => void, maxBytes?: number}} options
 */
function createIncomingFiles({ onFile, onError, maxBytes = MAX_FILE_BYTES }) {
  const open = new Map();

  function fail(id, message) {
    open.delete(id);
    onError({ id, message });
  }

  function receive(type, payload, data) {
    const id = payload && typeof payload.id === "string" ? payload.id : "";
    if (!id) return;
    if (type === "begin") {
      const file = parseFileName(payload.fileName);
      const size = Number(payload.size);
      if (!file) return fail(id, "Genery sent a file type Eagle import does not support.");
      if (!Number.isSafeInteger(size) || size < 1) return fail(id, "Genery sent an empty file.");
      if (size > maxBytes) return fail(id, "The file is too large to import.");
      open.set(id, { ...file, size, kind: payload.kind, meta: normalizeMeta(payload.meta), chunks: [], received: 0 });
      return;
    }
    const entry = open.get(id);
    if (!entry) return;
    if (type === "chunk") {
      if (!data || !data.byteLength) return fail(id, "The download arrived incomplete.");
      entry.received += data.byteLength;
      if (entry.received > entry.size) return fail(id, "The download did not match its size.");
      entry.chunks.push(Buffer.from(data));
    } else if (type === "abort") {
      fail(id, "The download was interrupted.");
    } else if (type === "end") {
      if (entry.received !== entry.size) return fail(id, "The download arrived incomplete.");
      open.delete(id);
      const { name, extension, size, kind, meta, chunks } = entry;
      onFile({ id, name, extension, size, kind, meta, bytes: Buffer.concat(chunks) });
    }
  }

  return {
    receive,
    /** The page went away, so nothing in flight can finish. */
    abortAll() { for (const id of [...open.keys()]) fail(id, "The page changed before the download finished."); },
  };
}

module.exports = { createIncomingFiles };
