/** 插件自身保存状态不应反过来触发文档列表全量刷新。 */
export function shouldRefreshForWs(cmd?: string): boolean {
  return cmd !== "savePetalData";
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

/** 将一个 id 移到当前显示顺序末尾。 */
export function moveIdToEnd(ids: string[], id: string): string[] {
  return [...ids.filter((value) => value !== id), id];
}

/** 设置只允许 0（不限制）或 1–4，兼容旧数据和手工修改后的异常值。 */
export function normalizeColumnLimit(value: unknown): 0 | 1 | 2 | 3 | 4 {
  const number = typeof value === "number" ? Math.trunc(value) : Number(value);
  return number >= 1 && number <= 4 ? number as 1 | 2 | 3 | 4 : 0;
}

/** 返回栏位滑动窗口的起点；0 表示保留当前完整分栏行为。 */
export function visibleColumnStart(total: number, limit: number): number {
  const normalized = normalizeColumnLimit(limit);
  return normalized === 0 ? 0 : Math.max(0, total - normalized);
}

/**
 * 聚焦浏览时，父文档的子级已经替换了当前可见栏，键盘也应在这栏中移动；
 * 其余模式仍以当前选中文档所在层为准。
 */
export function keyboardDocumentLevel(
  chainLength: number,
  childListCount: number,
  limit: number
): number {
  if (normalizeColumnLimit(limit) === 1 && chainLength > 0 && childListCount === chainLength) {
    return chainLength;
  }
  return chainLength - 1;
}

type ArrowShortcutEvent = Pick<
  KeyboardEvent,
  "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey"
>;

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
