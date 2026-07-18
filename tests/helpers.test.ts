import assert from "node:assert/strict";
import test from "node:test";
import {
  isEdgeJumpShortcut,
  keyboardDocumentLevel,
  moveIdToEnd,
  normalizeColumnLimit,
  selectionRevealSelector,
  shouldRefreshForWs,
  visibleColumnStart,
  validateDocTitle
} from "../src/helpers.ts";

test("plugin state saves do not trigger a document refresh", () => {
  assert.equal(shouldRefreshForWs("savePetalData"), false);
  assert.equal(shouldRefreshForWs("transactions"), true);
  assert.equal(shouldRefreshForWs(undefined), true);
});

test("background refresh never reveals the selected row", () => {
  assert.equal(selectionRevealSelector(false, "selected-doc", "notebook"), null);
  assert.equal(selectionRevealSelector(true, "selected-doc", "notebook"), '.zj-item[data-id="selected-doc"]');
  assert.equal(selectionRevealSelector(true, undefined, "notebook"), '.zj-nbcell[data-nb-id="notebook"]');
});

test("document titles cannot become accidental paths", () => {
  assert.equal(validateDocTitle("經學史"), null);
  assert.match(validateDocTitle("經學/史")!, /不能包含/);
  assert.match(validateDocTitle("..")!, /不能是/);
});

test("dropping on a parent background moves the item to the end", () => {
  assert.deepEqual(moveIdToEnd(["a", "b", "c"], "b"), ["a", "c", "b"]);
  assert.deepEqual(moveIdToEnd(["a", "b"], "c"), ["a", "b", "c"]);
});

test("column limits keep the newest document columns and preserve unlimited mode", () => {
  assert.equal(normalizeColumnLimit(undefined), 0);
  assert.equal(normalizeColumnLimit(0), 0);
  assert.equal(normalizeColumnLimit(1), 1);
  assert.equal(normalizeColumnLimit(4), 4);
  assert.equal(normalizeColumnLimit(5), 0);
  assert.equal(visibleColumnStart(8, 0), 0);
  assert.equal(visibleColumnStart(8, 1), 7);
  assert.equal(visibleColumnStart(8, 4), 4);
  assert.equal(visibleColumnStart(2, 4), 0);
  assert.equal(keyboardDocumentLevel(2, 2, 1), 2);
  assert.equal(keyboardDocumentLevel(2, 1, 1), 1);
  assert.equal(keyboardDocumentLevel(2, 2, 2), 1);
});

test("edge jump shortcut follows the current desktop platform", () => {
  const key = "ArrowDown";
  const plain = { key, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false };
  assert.equal(isEdgeJumpShortcut({ ...plain, metaKey: true }, "MacIntel"), true);
  assert.equal(isEdgeJumpShortcut({ ...plain, ctrlKey: true }, "MacIntel"), false);
  assert.equal(isEdgeJumpShortcut({ ...plain, ctrlKey: true }, "Win32"), true);
  assert.equal(isEdgeJumpShortcut({ ...plain, metaKey: true }, "Win32"), false);
  assert.equal(isEdgeJumpShortcut({ ...plain, ctrlKey: true, shiftKey: true }, "Win32"), false);
  assert.equal(isEdgeJumpShortcut({ ...plain, key: "ArrowLeft", metaKey: true }, "MacIntel"), false);
});
