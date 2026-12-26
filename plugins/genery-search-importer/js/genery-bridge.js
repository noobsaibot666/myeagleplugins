/* global URL */
"use strict";

const ORIGIN = "https://genery.io";
const ITEM_ID = /^[\w-]{8,64}$/;
const SLUG = /^[a-z0-9-]{1,64}$/;
const FILE_NAME = /^(.*?)(?:_(?:SD|HD))?\.(jpe?g|png|webp|avif|gif|mp4|mov|webm)$/i;

/** @typedef {{itemId: string, description: string, techniques: string[], searchTerm: string}} ItemMeta */

function parseGeneryUrl(value) {
  try {
    const url = new URL(value);
    return url.origin === ORIGIN && !url.username && !url.password ? url : null;
  } catch (_error) {
    return null;
  }
}

const isGeneryUrl = (value) => Boolean(parseGeneryUrl(value));

function techniqueUrl(slug) {
  if (!SLUG.test(slug)) throw new Error("Unknown Genery technique");
  return `${ORIGIN}/effects/${slug}`;
}

/** Which section of Genery a URL shows, for the toolbar and the technique list. */
function describeLocation(value) {
  const url = parseGeneryUrl(value);
  const technique = /^\/effects\/([a-z0-9-]+)\/?$/.exec(url?.pathname || "")?.[1] || "";
  return {
    onGenery: Boolean(url),
    technique,
    onTechniques: /^\/effects(\/|$)/.test(url?.pathname || ""),
    searchTerm: (url?.searchParams.get("query") || "").trim(),
    // Selected cards only exist on the page they were picked on.
    pageKey: url ? url.pathname + url.search : "",
  };
}

const text = (value, limit) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, limit) : "");

/** Everything the page sends is untrusted. @returns {ItemMeta} */
function normalizeMeta(value) {
  const input = value && typeof value === "object" ? value : {};
  return {
    itemId: typeof input.itemId === "string" && ITEM_ID.test(input.itemId) ? input.itemId : "",
    description: text(input.description, 500),
    techniques: Array.isArray(input.techniques)
      ? [...new Set(input.techniques.filter((slug) => typeof slug === "string" && SLUG.test(slug)))].slice(0, 20)
      : [],
    searchTerm: text(input.searchTerm, 200),
  };
}

/** @returns {{name: string, extension: string}|null} */
function parseFileName(value) {
  const base = typeof value === "string" ? value.split(/[\\/]/).pop() : "";
  const match = FILE_NAME.exec(base);
  if (!match) return null;
  return { name: text(match[1], 180) || "Genery shot", extension: match[2].toLowerCase() };
}

module.exports = { ORIGIN, isGeneryUrl, techniqueUrl, describeLocation, normalizeMeta, parseFileName };
