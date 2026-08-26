import type { DocItem, NotebookInfo, SortPref } from "./types";

export function escapeHTML(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const EMOJI_CODE = /^[0-9a-fA-F]{2,8}(-[0-9a-fA-F]{2,8})*$/;
const IMAGE_FILE = /\.(?:apng|avif|gif|jpe?g|png|svg|webp)$/i;

function emojiFromCode(code: string): string {
  try {
    return code.split("-").map((c) => String.fromCodePoint(parseInt(c, 16))).join("");
  } catch {
    return "";
  }
}

/**
 * 思源把 data/emojis 下的自定义表情只保存为文件名（如 "wechat.png"），
 * 但浏览器端实际从 /emojis/ 提供文件。带目录的资源路径与动态图标接口
 * 已经是相对思源根目录的 URL；完整 URL 则保持原样。
 */
function iconImageSrc(icon: string): string | null {
  if (/^(?:https?:|data:|blob:)/i.test(icon)) return icon;
  if (!icon.includes("/") && IMAGE_FILE.test(icon)) return `/emojis/${icon}`;
  if (icon.includes("/")) return icon.startsWith("/") ? icon : `/${icon}`;
  return null;
}

/**
 * 思源图标字段的三种形态都要认：
 * 1. emoji 码位（"1f4da"、"1f5f3-fe0f"）
 * 2. 路径（自定义图片 "assets/xx.png"、动态图标 "api/icon/getDynamicIcon?..."）
 * 3. 直接存的字符
 */
function iconRender(icon: string, fallback: string, cls: string): string {
  if (icon) {
    if (EMOJI_CODE.test(icon)) {
      const emoji = emojiFromCode(icon);
      if (emoji) return `<span class="${cls}">${emoji}</span>`;
    }
    const src = iconImageSrc(icon);
    if (src) {
      const privacy = /^https?:/i.test(src) ? ' referrerpolicy="no-referrer"' : "";
      return `<img class="${cls} zj-icon--img" src="${escapeHTML(src)}" alt="" aria-hidden="true" draggable="false"${privacy}>`;
    }
    return `<span class="${cls}">${escapeHTML(icon)}</span>`;
  }
  return `<span class="${cls}">${fallback}</span>`;
}

/**
 * 生成思源原生文档树图标容器所需的 innerHTML。
 * 原生树已经提供尺寸与布局容器，因此这里不再包裹访达自己的 zj-icon 节点。
 */
export function nativeIconHTML(icon: string): string {
  if (!icon) return "";
  if (EMOJI_CODE.test(icon)) {
    const emoji = emojiFromCode(icon);
    if (emoji) return emoji;
  }
  const src = iconImageSrc(icon);
  if (src) {
    const privacy = /^https?:/i.test(src) ? ' referrerpolicy="no-referrer"' : "";
    return `<img class="" src="${escapeHTML(src)}"${privacy}/>`;
  }
  return escapeHTML(icon);
}

export function iconHTML(item: DocItem, cls = "zj-icon"): string {
  return iconRender(item.icon, item.subFileCount > 0 ? "📁" : "📄", cls);
}

/** 已知是文档、但没有完整 DocItem 时渲染其自身图标（反链列表等）。 */
export function docIconHTML(icon: string, cls = "zj-icon"): string {
  return iconRender(icon, "📄", cls);
}

export function notebookIconHTML(nb: NotebookInfo, cls = "zj-icon"): string {
  return iconRender(nb.icon, "🗃️", cls);
}

/** 秒级时间戳 → "2026/07/17 18:52"；无值给空串。 */
export function fmtTime(sec: number): string {
  if (!sec) return "";
  const d = new Date(sec * 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** 笔记本排序：默认顺序 / 名称 / 自定义拖拽。 */
export function sortNotebooks(list: NotebookInfo[], pref: SortPref): NotebookInfo[] {
  const copy = [...list];
  switch (pref.by) {
    case "nameAsc":
      return copy.sort((a, b) => a.name.localeCompare(b.name, "zh", { numeric: true }));
    case "nameDesc":
      return copy.sort((a, b) => b.name.localeCompare(a.name, "zh", { numeric: true }));
    case "custom": {
      const rank = new Map((pref.manual || []).map((id, i) => [id, i]));
      const base = new Map(copy.map((nb, i) => [nb.id, i]));
      return copy.sort((a, b) => {
        const ra = rank.has(a.id) ? rank.get(a.id)! : 1e9 + base.get(a.id)!;
        const rb = rank.has(b.id) ? rank.get(b.id)! : 1e9 + base.get(b.id)!;
        return ra - rb;
      });
    }
    default:
      return copy;
  }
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
