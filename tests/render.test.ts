import assert from "node:assert/strict";
import test from "node:test";
import { docIconHTML, nativeIconHTML, notebookIconHTML, sortItems } from "../src/render.ts";
import type { DocItem } from "../src/types.ts";

test("custom emoji filenames resolve through SiYuan's /emojis route", () => {
  const html = notebookIconHTML({
    id: "inbox",
    name: "微信收集箱",
    icon: "wechat.png",
    sort: 0,
    closed: false
  });
  assert.match(html, /src="\/emojis\/wechat\.png"/);
  assert.match(html, /aria-hidden="true"/);
});

test("image icons preserve absolute URLs and root relative resource routes", () => {
  assert.match(docIconHTML("assets/icon.svg"), /src="\/assets\/icon\.svg"/);
  assert.match(
    docIconHTML("api/icon/getDynamicIcon?type=5&color=%23d23f31"),
    /src="\/api\/icon\/getDynamicIcon\?type=5&amp;color=%23d23f31"/
  );
  assert.match(
    docIconHTML("https://example.com/icon.webp"),
    /src="https:\/\/example\.com\/icon\.webp"[^>]*referrerpolicy="no-referrer"/
  );
});

test("emoji code points and literal icons keep their existing rendering", () => {
  assert.equal(docIconHTML("1f5f3-fe0f"), '<span class="zj-icon">🗳️</span>');
  assert.equal(docIconHTML("✒"), '<span class="zj-icon">✒</span>');
});

test("native tree icon markup has no Finder wrapper", () => {
  assert.equal(nativeIconHTML("1f9ea"), "🧪");
  assert.equal(
    nativeIconHTML("api/icon/getDynamicIcon?type=5&color=%23d23f31"),
    '<img class="" src="/api/icon/getDynamicIcon?type=5&amp;color=%23d23f31"/>'
  );
  assert.equal(nativeIconHTML("wechat.png"), '<img class="" src="/emojis/wechat.png"/>');
});

test("doctree sorting preserves the exact order returned by SiYuan for child documents", () => {
  const names = ["W1", "W2", "W3", "W9", "W10"];
  const docs = names.map((title, nativeIndex): DocItem => ({
    id: title,
    title,
    icon: "",
    path: `/${title}.sy`,
    box: "box",
    ctime: 0,
    mtime: 0,
    subFileCount: 0,
    nativeIndex,
    tags: []
  }));
  assert.deepEqual(sortItems(docs, { by: "doctree" }).map((doc) => doc.title), names);
  assert.deepEqual(
    sortItems(docs, { by: "custom", manual: ["W1", "W2", "W10", "W3", "W9"] }).map((doc) => doc.title),
    ["W1", "W2", "W10", "W3", "W9"]
  );
});
