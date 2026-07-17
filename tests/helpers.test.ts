import assert from "node:assert/strict";
import test from "node:test";
import {
  calculateScrollTarget,
  moveIdToEnd,
  shouldRefreshForWs,
  validateDocTitle
} from "../src/helpers.ts";

test("scroll target is clamped to the scrollable range", () => {
  assert.equal(calculateScrollTarget({
    sectionTop: 560,
    scrollerTop: 0,
    currentScrollTop: 0,
    scrollHeight: 821,
    clientHeight: 625
  }), 196);
  assert.equal(calculateScrollTarget({
    sectionTop: -20,
    scrollerTop: 0,
    currentScrollTop: 0,
    scrollHeight: 821,
    clientHeight: 625
  }), 0);
});

test("plugin state saves do not trigger a document refresh", () => {
  assert.equal(shouldRefreshForWs("savePetalData"), false);
  assert.equal(shouldRefreshForWs("transactions"), true);
  assert.equal(shouldRefreshForWs(undefined), true);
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
