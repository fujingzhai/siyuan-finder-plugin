/** 插件自身保存状态不应反过来触发文档列表全量刷新。 */
export function shouldRefreshForWs(cmd?: string): boolean {
  return cmd !== "savePetalData";
}

export interface ItemClickStamp {
  id: string;
  at: number;
}

/**
 * 首击立即选择；同一文档在系统 click 计数递增，或 500ms 内再次点击时打开。
 * 记录挂在 FinderApp 而非列表节点上，因此首击重绘 DOM 后仍能识别第二击。
 */
export function itemClickAction(
  detail: number,
  now: number,
  clickedId: string,
  previous: ItemClickStamp | null
): "select" | "open" {
  if (!previous || previous.id !== clickedId) return "select";
  const elapsed = now - previous.at;
  return detail >= 2 || (elapsed >= 0 && elapsed <= 500) ? "open" : "select";
}

/** 新文档只保留很短的防抖，内容更新沿用原有温和延迟。 */
export function previewLoadDelay(isNewDoc: boolean): number {
  return isNewDoc ? 40 : 60;
}

/** 只有不存在可复用页签、且当前没有创建请求在途时才允许新建。 */
export function shouldCreatePanel(openedCount: number, opening: boolean): boolean {
  return openedCount === 0 && !opening;
}

export interface CustomTabLayoutState {
  count: number;
  pinnedCount: number;
}

/** 从思源已加载的 uiLayout 中统计尚未初始化的自定义页签及其固定状态。 */
export function customTabLayoutState(layout: unknown, customModelType: string): CustomTabLayoutState {
  if (!layout || typeof layout !== "object") return { count: 0, pinnedCount: 0 };
  if (Array.isArray(layout)) {
    return layout.reduce<CustomTabLayoutState>((state, child) => {
      const childState = customTabLayoutState(child, customModelType);
      return {
        count: state.count + childState.count,
        pinnedCount: state.pinnedCount + childState.pinnedCount
      };
    }, { count: 0, pinnedCount: 0 });
  }
  const node = layout as Record<string, unknown>;
  const children = node.children;
  if (
    children
    && typeof children === "object"
    && !Array.isArray(children)
    && (children as Record<string, unknown>).customModelType === customModelType
  ) {
    return { count: 1, pinnedCount: node.pin === true ? 1 : 0 };
  }
  return customTabLayoutState(children, customModelType);
}

export function layoutContainsCustomTab(layout: unknown, customModelType: string): boolean {
  return customTabLayoutState(layout, customModelType).count > 0;
}

/** 去重时后恢复的固定页签必须取代先挂载的普通页签。 */
export function shouldReplaceExistingPanel(existingPinned: boolean, incomingPinned: boolean): boolean {
  return incomingPinned && !existingPinned;
}

/**
 * 只有显式请求（首次打开、方向键导航）才返回需要追随的元素。
 * 后台刷新传 false，避免 scrollIntoView 覆盖刚恢复的长列表滚动位置。
 */
export function selectionRevealSelector(
  requested: boolean,
  selectedId?: string,
  notebookId?: string
): string | null {
  if (!requested) return null;
  if (selectedId) return `.zj-item[data-id="${selectedId}"]`;
  if (notebookId) return `.zj-nbcell[data-nb-id="${notebookId}"]`;
  return null;
}

/** 返回文档标题错误；null 表示可安全用于思源的人类可读路径。 */
export function validateDocTitle(title: string): string | null {
  if (!title.trim()) return "文档标题不能为空";
  if (title === "." || title === "..") return "文档标题不能是 . 或 ..";
  if (/[\\/]/.test(title)) return "文档标题不能包含 / 或 \\";
  if (title.includes("\0")) return "文档标题不能包含空字符";
  return null;
}

/**
 * 只解析文档根块 IAL 的原生 tags 属性。
 * 正文里的行级 #标签# 不在文档根块 IAL 中，因此不会被误收进访达标签栏。
 */
export function nativeDocumentTagsFromIAL(ial = ""): string[] {
  const value = ial.match(/\btags="([^"]*)"/)?.[1] || "";
  return [...new Set(value.split(",").map((tag) => tag.trim()).filter(Boolean))];
}

/** 将一个 id 移到当前显示顺序末尾。 */
export function moveIdToEnd(ids: string[], id: string): string[] {
  return [...ids.filter((value) => value !== id), id];
}

export type ColumnMode = "all" | "tree" | "slide";

/** 兼容旧设置：已经移除的聚焦模式迁入树形模式，其余未知值回落为展开模式。 */
export function normalizeColumnMode(value: unknown, _legacyLimit?: unknown): ColumnMode {
  if (value === "tree" || value === "single") return "tree";
  if (value === "slide") return "slide";
  return "all";
}

/**
 * Yazi 模式的三栏各显示哪一层：当前项所在层居中，左右各一层。
 * 文档链为空时当前项是笔记本（或标签），记作 -1 层；更浅的 -2 层是工作空间（或标签根）。
 */
export function slideColumnLevels(chainLength: number): [number, number, number] {
  const current = chainLength - 1;
  return [current - 1, current, current + 1];
}

/** 进入下一层时落在上次停留的子项；记忆失效（已删除、移走）时回到第一项。 */
export function slideEntryIndex(ids: string[], remembered?: string): number {
  if (!ids.length) return -1;
  const index = remembered ? ids.indexOf(remembered) : -1;
  return index >= 0 ? index : 0;
}

/**
 * Yazi 模式上一级、当前级、下一级与预览的默认宽度比：预览占一半；
 * 当前级与下一级等宽，平移时标题截断不变；上一级只提示来处，最窄。
 */
export const DEFAULT_SLIDE_RATIO = [2, 3, 3, 8];

const roundTenth = (value: number): number => Math.round(value * 10) / 10;

/** 四个 0.5–20 之间的数（保留一位小数）；任何一项无效时整体回到默认比例。 */
export function normalizeSlideRatio(value: unknown): number[] {
  if (!Array.isArray(value) || value.length !== 4) return [...DEFAULT_SLIDE_RATIO];
  const parts = value.map((part) => typeof part === "number" ? part : Number.parseFloat(String(part)));
  if (parts.some((part) => !Number.isFinite(part) || part <= 0)) return [...DEFAULT_SLIDE_RATIO];
  return parts.map((part) => roundTenth(Math.min(20, Math.max(0.5, part))));
}

/** 拖动分界线后按实际宽度换算比例，并保持原来的总份数，数字不至于变成百分比那样的长串。 */
export function slideRatioFromWidths(widths: number[], previous: number[]): number[] {
  const total = widths.reduce((sum, width) => sum + Math.max(0, width), 0);
  const units = previous.reduce((sum, part) => sum + part, 0);
  if (widths.length !== 4 || total <= 0 || units <= 0) return normalizeSlideRatio(previous);
  return normalizeSlideRatio(widths.map((width) => (Math.max(0, width) / total) * units));
}

/** 双击的第二下若因栏位平移落到别的条目上，仍应算作对第一下条目的双击。 */
export function isSlideDoubleClick(
  previous: { at: number; x: number; y: number } | null,
  now: number,
  x: number,
  y: number
): boolean {
  if (!previous) return false;
  const elapsed = now - previous.at;
  return elapsed >= 0 && elapsed <= 500 && Math.hypot(x - previous.x, y - previous.y) <= 8;
}

/** 展开模式在已知文档链上应打开到哪一层主列表：父文档开出新栏，叶子留在上一栏。 */
export function expandedLevelForChain(chainLength: number, tailHasChildren: boolean, minimumLevel = 0): number {
  return Math.max(minimumLevel, chainLength - (tailHasChildren ? 1 : 2));
}

/** 树形行以从根列表起的 id 路径为键，同一文档出现在不同分支时互不干扰。 */
export function treeRowKey(ids: string[]): string {
  return ids.join("/");
}

/** 某一行及其全部祖先行的键；末行没有子文档时不必展开。 */
export function treePathKeys(ids: string[], tailExpandable: boolean): string[] {
  const count = tailExpandable ? ids.length : ids.length - 1;
  return Array.from({ length: Math.max(0, count) }, (_, index) => treeRowKey(ids.slice(0, index + 1)));
}

function withoutBranch(open: Iterable<string>, key: string): Set<string> {
  return new Set([...open].filter((item) => item !== key && !item.startsWith(`${key}/`)));
}

/**
 * 选中树形中的一行：祖先保持展开，有子文档时就地展开本行。
 * 自动收起同级分支时只保留这条路径，与访达分栏只显示当前路径一致。
 */
export function nextTreeOpenKeys(
  open: Iterable<string>,
  ids: string[],
  expandable: boolean,
  autoCollapse: boolean
): Set<string> {
  const path = treePathKeys(ids, expandable);
  if (autoCollapse) return new Set(path);
  return new Set([...open, ...path]);
}

/** 点击展开箭头：收起时连同其下层一并收起；展开时按设置决定是否收起同级分支。 */
export function toggleTreeOpenKeys(open: Iterable<string>, ids: string[], autoCollapse: boolean): Set<string> {
  const key = treeRowKey(ids);
  const current = new Set(open);
  if (current.has(key)) return withoutBranch(current, key);
  if (autoCollapse) return new Set(treePathKeys(ids, true));
  current.add(key);
  return current;
}

/** 展开模式按“缩进子项是否还有后代”决定是否真的新增右栏。 */
export function nextExpandedColumnLevel(
  currentLevel: number,
  selectedLevel: number,
  fromInlineTree: boolean,
  hasChildren: boolean,
  minimumLevel = 0
): number {
  if (fromInlineTree) return hasChildren ? selectedLevel : Math.max(minimumLevel, selectedLevel - 1);
  return Math.min(currentLevel, selectedLevel);
}

/** 已经在右栏成为主项的子文档，不再在父栏重复展开。 */
export function shouldShowInlineChildren(columnLevel: number, expandedColumnLevel: number): boolean {
  return columnLevel >= expandedColumnLevel;
}

/** 拖动分栏线时维持两侧总宽，并同时尊重各自最小宽度。 */
export function resizePair(
  left: number,
  right: number,
  delta: number,
  leftMin: number,
  rightMin: number
): [number, number] {
  const total = left + right;
  const nextLeft = Math.min(total - rightMin, Math.max(leftMin, left + delta));
  return [nextLeft, total - nextLeft];
}

/**
 * 横向导航模式的预览宽度：既保留可用的导航区，也不允许导航区宽过实际栏位而产生空白。
 */
export function clampScrollablePreviewWidth(
  totalWidth: number,
  navigationContentWidth: number,
  requestedWidth: number,
  previewMin = 420,
  navigationMin = 280
): number {
  const total = Math.max(0, totalWidth);
  const safeNavigationMin = Math.min(navigationMin, Math.max(0, total - 320));
  const maxPreview = Math.max(320, total - safeNavigationMin);
  const baseMin = Math.min(previewMin, maxPreview);
  const noBlankMin = Math.min(maxPreview, Math.max(0, total - Math.max(0, navigationContentWidth)));
  const minPreview = Math.max(baseMin, noBlankMin);
  return Math.min(maxPreview, Math.max(minPreview, requestedWidth));
}

/**
 * 标题树默认占预览上部约四分之一；预览越窄时越克制，始终给正文保留至少 340px。
 */
export function defaultHeadingPaneWidth(previewWidth: number): number {
  const width = Math.max(0, previewWidth);
  const ratio = width < 680 ? 0.29 : width < 960 ? 0.25 : 0.22;
  const ideal = Math.floor(width * ratio);
  const max = Math.max(150, Math.min(360, width - 340));
  return Math.min(max, Math.max(150, Math.min(270, ideal)));
}

/**
 * 预览正文字号比例：自动模式随实际正文宽度在 72%–85% 间平滑变化，
 * 窄栏优先保留每行可读字数，宽栏则更接近用户的编辑器字号。
 */
export function previewFontScale(previewWidth: number, preference: unknown): number {
  if (typeof preference === "number" && Number.isFinite(preference)) {
    return Math.min(100, Math.max(70, Math.round(preference)));
  }
  const progress = Math.min(1, Math.max(0, (Math.max(0, previewWidth) - 320) / 400));
  return Math.round((72 + progress * 13) * 10) / 10;
}

/** 标题控制范围：从自身开始，到下一个同级或更高层级标题之前结束。 */
export function headingSectionBounds(levels: number[], selectedIndex: number): [number, number] {
  if (selectedIndex < 0 || selectedIndex >= levels.length) return [-1, -1];
  const selectedLevel = levels[selectedIndex];
  let end = levels.length;
  for (let index = selectedIndex + 1; index < levels.length; index++) {
    if (levels[index] <= selectedLevel) {
      end = index;
      break;
    }
  }
  return [selectedIndex, end];
}

type HeadingNode = { id: string; level: number };

/** 以实际出现的标题为根计算视觉深度；文档从 H2/H3 开始时仍从零缩进。 */
export function headingTreeDepths(headings: HeadingNode[]): number[] {
  const stack: number[] = [];
  return headings.map((heading) => {
    while (stack.length && stack[stack.length - 1] >= heading.level) stack.pop();
    const depth = stack.length;
    stack.push(heading.level);
    return depth;
  });
}

/** 标题树中未被折叠隐藏的标题下标，顺序与正文一致；折叠的标题自身仍可见。 */
export function visibleHeadingIndices(headings: HeadingNode[], collapsed: ReadonlySet<string>): number[] {
  const visible: number[] = [];
  let hiddenBelowLevel: number | null = null;
  headings.forEach((heading, index) => {
    if (hiddenBelowLevel !== null) {
      if (heading.level > hiddenBelowLevel) return;
      hiddenBelowLevel = null;
    }
    visible.push(index);
    const hasChildren = (headings[index + 1]?.level ?? 0) > heading.level;
    if (hasChildren && collapsed.has(heading.id)) hiddenBelowLevel = heading.level;
  });
  return visible;
}

/** 返回所选标题的完整父标题链（包含自身），用于面包屑补全上下文。 */
export function headingAncestorIds(headings: HeadingNode[], selectedId: string): string[] {
  const stack: HeadingNode[] = [];
  for (const heading of headings) {
    while (stack.length && stack[stack.length - 1].level >= heading.level) stack.pop();
    if (heading.id === selectedId) return [...stack.map((item) => item.id), heading.id];
    stack.push(heading);
  }
  return [];
}

type ArrowShortcutEvent = Pick<
  KeyboardEvent,
  "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey"
>;

type SettingsShortcutEvent = Pick<
  KeyboardEvent,
  "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "repeat" | "isComposing"
>;

export type PlainPanelShortcutEvent = SettingsShortcutEvent;

/** 面板内的单键设置入口；编辑状态由调用方依据事件目标排除。 */
export function isSettingsShortcut(event: SettingsShortcutEvent): boolean {
  return event.key.toLowerCase() === "s"
    && !event.metaKey
    && !event.ctrlKey
    && !event.altKey
    && !event.shiftKey
    && !event.repeat
    && !event.isComposing;
}

/** 面板内的单键搜索入口；与 S 一样由调用方排除编辑器和弹窗。 */
export function isSearchShortcut(event: PlainPanelShortcutEvent): boolean {
  return event.key.toLowerCase() === "f"
    && !event.metaKey
    && !event.ctrlKey
    && !event.altKey
    && !event.shiftKey
    && !event.repeat
    && !event.isComposing;
}

/** 面板内的单键标签入口；与 S/F 一样由调用方排除编辑器和弹窗。 */
export function isTagShortcut(event: PlainPanelShortcutEvent): boolean {
  return event.key.toLowerCase() === "t"
    && !event.metaKey
    && !event.ctrlKey
    && !event.altKey
    && !event.shiftKey
    && !event.repeat
    && !event.isComposing;
}

/** 面板内的信息区开合入口；I 取 Information，编辑状态仍由调用方排除。 */
export function isInfoShortcut(event: PlainPanelShortcutEvent): boolean {
  return event.key.toLowerCase() === "i"
    && !event.metaKey
    && !event.ctrlKey
    && !event.altKey
    && !event.shiftKey
    && !event.repeat
    && !event.isComposing;
}

const VIM_ARROWS: Record<string, string> = { h: "ArrowLeft", j: "ArrowDown", k: "ArrowUp", l: "ArrowRight" };

/** h/j/k/l 等同于左下上右；带任何修饰键时不接管，留给思源与系统。 */
export function vimArrowKey(event: PlainPanelShortcutEvent): string | null {
  if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.isComposing) return null;
  return VIM_ARROWS[event.key] || null;
}

/** 回车在编辑器中打开当前文档，相当于双击。 */
export function isOpenShortcut(event: PlainPanelShortcutEvent): boolean {
  return event.key === "Enter"
    && !event.metaKey
    && !event.ctrlKey
    && !event.altKey
    && !event.shiftKey
    && !event.repeat
    && !event.isComposing;
}

/**
 * 当前栏首尾跳转：macOS 使用 Command，Windows/Linux 使用 Ctrl。
 * 排除其他修饰键，避免吞掉思源或系统已有的组合快捷键。
 */
export function isEdgeJumpShortcut(event: ArrowShortcutEvent, platform: string): boolean {
  if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return false;
  if (event.altKey || event.shiftKey) return false;
  const isMac = /^(Mac|iPhone|iPad|iPod)/i.test(platform);
  return isMac
    ? event.metaKey && !event.ctrlKey
    : event.ctrlKey && !event.metaKey;
}
