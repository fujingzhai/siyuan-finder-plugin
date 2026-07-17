/** 计算滚动容器应到达的位置，并限制在合法范围内。 */
export function calculateScrollTarget(input: {
  sectionTop: number;
  scrollerTop: number;
  currentScrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}): number {
  const raw = input.sectionTop - input.scrollerTop + input.currentScrollTop;
  const max = Math.max(0, input.scrollHeight - input.clientHeight);
  return Math.max(0, Math.min(raw, max));
}

/** 插件自身保存状态不应反过来触发文档列表全量刷新。 */
export function shouldRefreshForWs(cmd?: string): boolean {
  return cmd !== "savePetalData";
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
