import assert from "node:assert/strict";
import test from "node:test";
import { docIconHTML, nativeIconHTML, notebookIconHTML } from "../src/render.ts";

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
