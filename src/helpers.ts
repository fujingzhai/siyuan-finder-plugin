/** 插件自身保存状态不应反过来触发文档列表全量刷新。 */
export function shouldRefreshForWs(cmd?: string): boolean {
  return cmd !== "savePetalData";
}

/** 只有不存在可复用页签、且当前没有创建请求在途时才允许新建。 */
export function shouldCreatePanel(openedCount: number, opening: boolean): boolean {
  return openedCount === 0 && !opening;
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

export type ColumnMode = "all" | "single" | "double";

/** 兼容 0.5.0 的栏数设置：旧 1 栏实际等于今天的“双栏聚焦”。 */
export function normalizeColumnMode(value: unknown, legacyLimit?: unknown): ColumnMode {
  if (value === "single" || value === "double") return value;
  if (value === "all") return "all";
  return Number(legacyLimit) === 1 ? "double" : "all";
}

/**
 * 聚焦浏览时，父文档的子级已经替换了当前可见栏，键盘也应在这栏中移动；
 * 其余模式仍以当前选中文档所在层为准。
 */
export function visibleDocumentLevel(
  chainLength: number,
  childListCount: number,
  mode: ColumnMode
): number {
  if (mode !== "all" && childListCount === chainLength) {
    return chainLength;
  }
  return chainLength - 1;
}

type ArrowShortcutEvent = Pick<
  KeyboardEvent,
  "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey"
>;

type SettingsShortcutEvent = Pick<
  KeyboardEvent,
  "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "repeat" | "isComposing"
>;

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
