import assert from "node:assert/strict";
import test from "node:test";
import {
  clampScrollablePreviewWidth,
  customTabLayoutState,
  defaultHeadingPaneWidth,
  headingSectionBounds,
  headingAncestorIds,
  headingTreeDepths,
  itemClickAction,
  isEdgeJumpShortcut,
  isInfoShortcut,
  isSettingsShortcut,
  isSlideDoubleClick,
  isSearchShortcut,
  isTagShortcut,
  layoutContainsCustomTab,
  nativeDocumentTagsFromIAL,
  moveIdToEnd,
  expandedLevelForChain,
  nextExpandedColumnLevel,
  nextTreeOpenKeys,
  normalizeColumnMode,
  normalizeSlideRatio,
  slideRatioFromWidths,
  vimArrowKey,
  visibleHeadingIndices,
  isOpenShortcut,
  previewLoadDelay,
  previewFontScale,
  resizePair,
  selectionRevealSelector,
  shouldShowInlineChildren,
  shouldCreatePanel,
  shouldReplaceExistingPanel,
  shouldRefreshForWs,
  slideColumnLevels,
  slideEntryIndex,
  toggleTreeOpenKeys,
  treePathKeys,
  validateDocTitle
} from "../src/helpers.ts";

test("nativeDocumentTagsFromIAL only reads and deduplicates document-root tags", () => {
  assert.deepEqual(
    nativeDocumentTagsFromIAL('{: id="doc" tags="经学, 汉学,经学" custom-x="#正文标签#"}'),
    ["经学", "汉学"]
  );
  assert.deepEqual(nativeDocumentTagsFromIAL('{: id="doc" custom-x="#正文标签#"}'), []);
});

test("plugin state saves do not trigger a document refresh", () => {
  assert.equal(shouldRefreshForWs("savePetalData"), false);
  assert.equal(shouldRefreshForWs("transactions"), true);
  assert.equal(shouldRefreshForWs(undefined), true);
});

test("single click reacts immediately and double click survives a list redraw", () => {
  assert.equal(itemClickAction(1, 1000, "doc-a", null), "select");
  assert.equal(itemClickAction(2, 1100, "doc-a", { id: "doc-a", at: 1000 }), "open");
  assert.equal(itemClickAction(1, 1300, "doc-a", { id: "doc-a", at: 1000 }), "open");
  assert.equal(itemClickAction(2, 1100, "doc-b", { id: "doc-a", at: 1000 }), "select");
  assert.equal(itemClickAction(1, 1600, "doc-a", { id: "doc-a", at: 1000 }), "select");
  assert.equal(itemClickAction(1, 900, "doc-a", { id: "doc-a", at: 1000 }), "select");
});

test("new previews keep only a short anti-churn delay", () => {
  assert.equal(previewLoadDelay(true), 40);
  assert.equal(previewLoadDelay(false), 60);
});

test("panel creation is single-instance even while the first tab is mounting", () => {
  assert.equal(shouldCreatePanel(0, false), true);
  assert.equal(shouldCreatePanel(1, false), false);
  assert.equal(shouldCreatePanel(0, true), false);
  assert.equal(shouldCreatePanel(2, false), false);
});

test("startup recognizes a persisted custom tab before its model mounts", () => {
  const layout = {
    children: [
      { children: { instance: "Editor" } },
      {
        pin: true,
        children: { instance: "Custom", customModelType: "siyuan-finder-pluginfinder_tab" }
      },
      {
        pin: false,
        active: true,
        children: { instance: "Custom", customModelType: "siyuan-finder-pluginfinder_tab" }
      }
    ]
  };
  assert.equal(layoutContainsCustomTab(layout, "siyuan-finder-pluginfinder_tab"), true);
  assert.equal(layoutContainsCustomTab(layout, "another-plugin-tab"), false);
  assert.equal(layoutContainsCustomTab(undefined, "siyuan-finder-pluginfinder_tab"), false);
  assert.deepEqual(customTabLayoutState(layout, "siyuan-finder-pluginfinder_tab"), {
    count: 2,
    pinnedCount: 1
  });
});

test("a restored pinned panel replaces an earlier unpinned duplicate", () => {
  assert.equal(shouldReplaceExistingPanel(false, true), true);
  assert.equal(shouldReplaceExistingPanel(true, false), false);
  assert.equal(shouldReplaceExistingPanel(true, true), false);
  assert.equal(shouldReplaceExistingPanel(false, false), false);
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

test("column modes migrate the removed focus mode into the tree mode", () => {
  assert.equal(normalizeColumnMode(undefined, 0), "all");
  assert.equal(normalizeColumnMode(undefined, 2), "all");
  assert.equal(normalizeColumnMode("all"), "all");
  assert.equal(normalizeColumnMode("single"), "tree");
  assert.equal(normalizeColumnMode("tree"), "tree");
  assert.equal(normalizeColumnMode("slide"), "slide");
  assert.equal(normalizeColumnMode("double"), "all");
  assert.equal(normalizeColumnMode("invalid"), "all");
});

test("switching into expand mode opens columns down to the current document", () => {
  assert.equal(expandedLevelForChain(0, false), 0);
  assert.equal(expandedLevelForChain(3, true), 2);
  assert.equal(expandedLevelForChain(3, false), 1);
  assert.equal(expandedLevelForChain(1, false, -1), -1);
  assert.equal(expandedLevelForChain(0, false, -1), -1);
});

test("tree rows keep only the current path open when siblings auto-collapse", () => {
  assert.deepEqual(treePathKeys(["a", "b", "c"], true), ["a", "a/b", "a/b/c"]);
  assert.deepEqual(treePathKeys(["a", "b", "c"], false), ["a", "a/b"]);
  assert.deepEqual(treePathKeys(["a"], false), []);
  const open = new Set(["a", "a/b", "a/b/x", "c"]);
  assert.deepEqual([...nextTreeOpenKeys(open, ["a", "d"], true, true)], ["a", "a/d"]);
  assert.deepEqual([...nextTreeOpenKeys(open, ["a"], true, true)], ["a"]);
  assert.deepEqual([...nextTreeOpenKeys(open, ["a", "d"], false, false)].sort(), ["a", "a/b", "a/b/x", "c"]);
  assert.deepEqual([...nextTreeOpenKeys(open, ["a", "d"], true, false)].sort(), ["a", "a/b", "a/b/x", "a/d", "c"]);
});

test("tree toggles collapse a whole branch and respect sibling auto-collapse", () => {
  const open = new Set(["a", "a/b", "a/b/x", "c"]);
  assert.deepEqual([...toggleTreeOpenKeys(open, ["a", "b"], true)].sort(), ["a", "c"]);
  assert.deepEqual([...toggleTreeOpenKeys(open, ["a", "e"], true)], ["a", "a/e"]);
  assert.deepEqual([...toggleTreeOpenKeys(open, ["a", "e"], false)].sort(), ["a", "a/b", "a/b/x", "a/e", "c"]);
  assert.deepEqual([...toggleTreeOpenKeys(["ab", "a"], ["a"], false)], ["ab"]);
});

test("splitter preserves the pair width and clamps both sides", () => {
  assert.deepEqual(resizePair(280, 720, 80, 140, 320), [360, 640]);
  assert.deepEqual(resizePair(280, 720, 999, 140, 320), [680, 320]);
  assert.deepEqual(resizePair(280, 720, -999, 140, 320), [140, 860]);
});

test("expand mode opens a new column only for an inline branch", () => {
  assert.equal(nextExpandedColumnLevel(0, 1, true, true), 1);
  assert.equal(nextExpandedColumnLevel(0, 1, true, false), 0);
  assert.equal(nextExpandedColumnLevel(2, 2, false, false), 2);
  assert.equal(nextExpandedColumnLevel(3, 1, false, true), 1);
  assert.equal(shouldShowInlineChildren(0, 0), true);
  assert.equal(shouldShowInlineChildren(0, 1), false);
  assert.equal(shouldShowInlineChildren(2, 2), true);
});

test("notebook documents keep leaf roots inline and open a column for parent roots", () => {
  assert.equal(nextExpandedColumnLevel(-1, 0, true, false, -1), -1);
  assert.equal(nextExpandedColumnLevel(-1, 0, true, true, -1), 0);
  assert.equal(nextExpandedColumnLevel(0, 0, true, false, -1), -1);
  assert.equal(nextExpandedColumnLevel(1, 1, true, false, -1), 0);
  assert.equal(nextExpandedColumnLevel(0, 0, true, false), 0);
});

test("scrolling layout preserves the preview and never creates blank navigation space", () => {
  assert.equal(clampScrollablePreviewWidth(1600, 600, 500), 1000);
  assert.equal(clampScrollablePreviewWidth(1600, 1200, 500), 500);
  assert.equal(clampScrollablePreviewWidth(1600, 2200, 100), 420);
  assert.equal(clampScrollablePreviewWidth(1600, 2200, 1500), 1320);
});

test("heading pane keeps a restrained ratio and protects document width", () => {
  assert.equal(defaultHeadingPaneWidth(520), 150);
  assert.equal(defaultHeadingPaneWidth(800), 200);
  assert.equal(defaultHeadingPaneWidth(1200), 264);
  assert.equal(defaultHeadingPaneWidth(2000), 270);
});

test("preview font follows width in auto mode and honors a fixed preference", () => {
  assert.equal(previewFontScale(320, "auto"), 72);
  assert.equal(previewFontScale(520, "auto"), 78.5);
  assert.equal(previewFontScale(720, "auto"), 85);
  assert.equal(previewFontScale(1200, undefined), 85);
  assert.equal(previewFontScale(360, 80), 80);
  assert.equal(previewFontScale(360, 120), 100);
  assert.equal(previewFontScale(360, 50), 70);
});

test("heading preview ends at the next peer or ancestor heading", () => {
  assert.deepEqual(headingSectionBounds([1, 7, 2, 7, 3, 7, 2, 7, 1], 2), [2, 6]);
  assert.deepEqual(headingSectionBounds([1, 7, 2, 7, 3, 7, 2, 7, 1], 4), [4, 6]);
  assert.deepEqual(headingSectionBounds([1, 7, 2], 0), [0, 3]);
});

test("heading tree derives structure without assuming an H1 root", () => {
  const headings = [
    { id: "a", level: 2 },
    { id: "b", level: 3 },
    { id: "c", level: 5 },
    { id: "d", level: 3 },
    { id: "e", level: 2 }
  ];
  assert.deepEqual(headingTreeDepths(headings), [0, 1, 2, 1, 0]);
  assert.deepEqual(headingAncestorIds(headings, "c"), ["a", "b", "c"]);
  assert.deepEqual(headingAncestorIds(headings, "d"), ["a", "d"]);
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

test("settings shortcut accepts plain S only", () => {
  const plain = {
    key: "s",
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    repeat: false,
    isComposing: false
  };
  assert.equal(isSettingsShortcut(plain), true);
  assert.equal(isSettingsShortcut({ ...plain, key: "S" }), true);
  assert.equal(isSettingsShortcut({ ...plain, shiftKey: true }), false);
  assert.equal(isSettingsShortcut({ ...plain, metaKey: true }), false);
  assert.equal(isSettingsShortcut({ ...plain, repeat: true }), false);
  assert.equal(isSettingsShortcut({ ...plain, isComposing: true }), false);
});

test("search shortcut accepts plain F only", () => {
  const plain = {
    key: "f",
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    repeat: false,
    isComposing: false
  };
  assert.equal(isSearchShortcut(plain), true);
  assert.equal(isSearchShortcut({ ...plain, key: "F" }), true);
  assert.equal(isSearchShortcut({ ...plain, ctrlKey: true }), false);
  assert.equal(isSearchShortcut({ ...plain, shiftKey: true }), false);
  assert.equal(isSearchShortcut({ ...plain, isComposing: true }), false);
});

test("tag shortcut accepts plain T only", () => {
  const plain = {
    key: "t",
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    repeat: false,
    isComposing: false
  };
  assert.equal(isTagShortcut(plain), true);
  assert.equal(isTagShortcut({ ...plain, key: "T" }), true);
  assert.equal(isTagShortcut({ ...plain, metaKey: true }), false);
  assert.equal(isTagShortcut({ ...plain, shiftKey: true }), false);
  assert.equal(isTagShortcut({ ...plain, repeat: true }), false);
});

test("info shortcut accepts plain I only", () => {
  const plain = {
    key: "i",
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    repeat: false,
    isComposing: false
  };
  assert.equal(isInfoShortcut(plain), true);
  assert.equal(isInfoShortcut({ ...plain, key: "I" }), true);
  assert.equal(isInfoShortcut({ ...plain, altKey: true }), false);
  assert.equal(isInfoShortcut({ ...plain, shiftKey: true }), false);
  assert.equal(isInfoShortcut({ ...plain, repeat: true }), false);
  assert.equal(isInfoShortcut({ ...plain, isComposing: true }), false);
});

test("slide mode keeps the current level centered with one level on each side", () => {
  assert.deepEqual(slideColumnLevels(0), [-2, -1, 0]);
  assert.deepEqual(slideColumnLevels(1), [-1, 0, 1]);
  assert.deepEqual(slideColumnLevels(4), [2, 3, 4]);
});

test("slide mode re-enters a level at the remembered child, else the first", () => {
  assert.equal(slideEntryIndex([], "a"), -1);
  assert.equal(slideEntryIndex(["a", "b", "c"]), 0);
  assert.equal(slideEntryIndex(["a", "b", "c"], "c"), 2);
  assert.equal(slideEntryIndex(["a", "b", "c"], "gone"), 0);
});

test("slide mode treats a second click on the same spot as a double click", () => {
  const first = { at: 1000, x: 100, y: 200 };
  assert.equal(isSlideDoubleClick(null, 1100, 100, 200), false);
  assert.equal(isSlideDoubleClick(first, 1300, 103, 204), true);
  assert.equal(isSlideDoubleClick(first, 1600, 100, 200), false);
  assert.equal(isSlideDoubleClick(first, 1200, 140, 200), false);
});

test("slide ratios keep four positive parts and fall back to the default", () => {
  assert.deepEqual(normalizeSlideRatio(undefined), [2, 3, 3, 8]);
  assert.deepEqual(normalizeSlideRatio([1, 2, 3]), [2, 3, 3, 8]);
  assert.deepEqual(normalizeSlideRatio([1, 0, 3, 4]), [2, 3, 3, 8]);
  assert.deepEqual(normalizeSlideRatio([1.26, "3", 40, 0.1]), [1.3, 3, 20, 0.5]);
});

test("dragged widths become a ratio on the previous number of units", () => {
  assert.deepEqual(slideRatioFromWidths([200, 300, 300, 600], [2, 3, 3, 6]), [2, 3, 3, 6]);
  assert.deepEqual(slideRatioFromWidths([200, 340, 260, 600], [2, 3, 3, 6]), [2, 3.4, 2.6, 6]);
  assert.deepEqual(slideRatioFromWidths([0, 0, 0, 0], [1, 2, 2, 4]), [1, 2, 2, 4]);
});

test("h/j/k/l map to arrows only without modifiers; Enter opens", () => {
  const key = (k: string, extra: Record<string, boolean> = {}) => ({
    key: k, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, repeat: false, isComposing: false, ...extra
  });
  assert.equal(vimArrowKey(key("h")), "ArrowLeft");
  assert.equal(vimArrowKey(key("j")), "ArrowDown");
  assert.equal(vimArrowKey(key("k")), "ArrowUp");
  assert.equal(vimArrowKey(key("l")), "ArrowRight");
  assert.equal(vimArrowKey(key("j", { metaKey: true })), null);
  assert.equal(vimArrowKey(key("J", { shiftKey: true })), null);
  assert.equal(vimArrowKey(key("s")), null);
  assert.equal(isOpenShortcut(key("Enter")), true);
  assert.equal(isOpenShortcut(key("Enter", { shiftKey: true })), false);
  assert.equal(isOpenShortcut(key("Enter", { isComposing: true })), false);
});

test("collapsed headings hide only their own subtree", () => {
  const headings = [
    { id: "a", level: 1 }, { id: "a1", level: 2 }, { id: "a1x", level: 3 }, { id: "a2", level: 2 },
    { id: "b", level: 1 }, { id: "b1", level: 2 }
  ];
  assert.deepEqual(visibleHeadingIndices(headings, new Set()), [0, 1, 2, 3, 4, 5]);
  assert.deepEqual(visibleHeadingIndices(headings, new Set(["a1"])), [0, 1, 3, 4, 5]);
  assert.deepEqual(visibleHeadingIndices(headings, new Set(["a"])), [0, 4, 5]);
  assert.deepEqual(visibleHeadingIndices(headings, new Set(["a1x", "b1"])), [0, 1, 2, 3, 4, 5]);
});
