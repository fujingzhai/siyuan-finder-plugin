import type { DocItem, NotebookInfo, SortPref } from "./types";

export function escapeHTML(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const EMOJI_CODE = /^[0-9a-fA-F]{2,8}(-[0-9a-fA-F]{2,8})*$/;

function emojiFromCode(code: string): string {
  try {
    return code.split("-").map((c) => String.fromCodePoint(parseInt(c, 16))).join("");
  } catch {
    return "";
  }
}

/**
 * 思源图标字段的三种形态都要认：
 * 1. emoji 码位（"1f4da"、"1f5f3-fe0f"）
 * 2. 路径（自定义图片 "assets/xx.png"、动态图标 "api/icon/getDynamicIcon?..."）
 * 3. 直接存的字符
 */
function iconRender(icon: string, fallback: string): string {
  if (icon) {
    if (EMOJI_CODE.test(icon)) {
      const emoji = emojiFromCode(icon);
      if (emoji) return `<span class="cnav-icon">${emoji}</span>`;
    }
    if (icon.includes("/") || icon.includes(".")) {
      return `<img class="cnav-icon cnav-icon--img" src="/${escapeHTML(icon.replace(/^\//, ""))}">`;
    }
    return `<span class="cnav-icon">${escapeHTML(icon)}</span>`;
  }
  return `<span class="cnav-icon">${fallback}</span>`;
}

export function iconHTML(item: DocItem): string {
  return iconRender(item.icon, item.subFileCount > 0 ? "📁" : "📄");
}

export function notebookIconHTML(nb: NotebookInfo): string {
  return iconRender(nb.icon, "🗃️");
}

/** 笔记本排序：默认跟随思源顺序，或按名称升降序。 */
export function sortNotebooks(list: NotebookInfo[], by: string): NotebookInfo[] {
  const copy = [...list];
  if (by === "nameAsc") return copy.sort((a, b) => a.name.localeCompare(b.name, "zh", { numeric: true }));
  if (by === "nameDesc") return copy.sort((a, b) => b.name.localeCompare(a.name, "zh", { numeric: true }));
  return copy;
}

/** 按排序偏好排出显示顺序；不修改原数组。 */
export function sortItems(items: DocItem[], pref: SortPref): DocItem[] {
  const list = [...items];
  switch (pref.by) {
    case "nameAsc":
      return list.sort((a, b) => a.title.localeCompare(b.title, "zh", { numeric: true }));
    case "nameDesc":
      return list.sort((a, b) => b.title.localeCompare(a.title, "zh", { numeric: true }));
    case "updatedDesc":
      return list.sort((a, b) => b.mtime - a.mtime);
    case "updatedAsc":
      return list.sort((a, b) => a.mtime - b.mtime);
    case "createdDesc":
      return list.sort((a, b) => b.ctime - a.ctime);
    case "createdAsc":
      return list.sort((a, b) => a.ctime - b.ctime);
    case "custom": {
      const rank = new Map((pref.manual || []).map((id, i) => [id, i]));
      return list.sort((a, b) => {
        const ra = rank.has(a.id) ? rank.get(a.id)! : 1e9 + a.nativeIndex;
        const rb = rank.has(b.id) ? rank.get(b.id)! : 1e9 + b.nativeIndex;
        return ra === rb ? a.nativeIndex - b.nativeIndex : ra - rb;
      });
    }
    case "doctree":
    default:
      return list.sort((a, b) => a.nativeIndex - b.nativeIndex);
  }
}
