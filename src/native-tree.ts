import type { DocItem, NotebookInfo } from "./types";
import { nativeIconHTML } from "./render";

type NativeTreeItemKind = "doc" | "notebook";

interface NativeImageDefaults {
  file?: string;
  folder?: string;
  note?: string;
}

interface SiyuanRuntime {
  notebooks?: Array<{ id: string; icon: string }>;
  storage?: Record<string, NativeImageDefaults>;
}

function runtime(): SiyuanRuntime | undefined {
  return (window as Window & { siyuan?: SiyuanRuntime }).siyuan;
}

function escapeAttribute(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

/**
 * 找到一个原生文档树条目自己的图标，避免把其后代文档的图标一起改掉。
 */
function ownTreeIcon(item: Element): HTMLElement | null {
  return item.querySelector<HTMLElement>(":scope > .b3-list-item__icon")
    || item.querySelector<HTMLElement>(":scope > * > .b3-list-item__icon")
    || item.querySelector<HTMLElement>(".b3-list-item__icon");
}

function defaultIcon(kind: NativeTreeItemKind, iconElement: HTMLElement): string {
  const images = runtime()?.storage?.["local-images"];
  if (kind === "notebook") return images?.note || "1f5c3-fe0f";
  const arrowHidden = iconElement.previousElementSibling?.classList.contains("fn__hidden") ?? true;
  return arrowHidden ? (images?.file || "1f4c4") : (images?.folder || "1f4c1");
}

/**
 * 同步访达刚写入的图标到思源原生文档树。
 * 内核接口负责持久化；这里补齐思源前端本来由 updateFileTreeEmoji 完成的运行时更新。
 */
export function syncNativeTreeIcon(kind: NativeTreeItemKind, id: string, icon: string): void {
  if (kind === "notebook") {
    const notebook = runtime()?.notebooks?.find((item) => item.id === id);
    if (notebook) notebook.icon = icon;
  }

  const escapedID = escapeAttribute(id);
  const selectors = kind === "notebook"
    ? [`[data-node-id="${escapedID}"]`, `[data-url="${escapedID}"]`]
    : [`[data-node-id="${escapedID}"]`];
  const icons = new Set<HTMLElement>();
  for (const selector of selectors) {
    document.querySelectorAll(selector).forEach((item) => {
      const iconElement = ownTreeIcon(item);
      if (iconElement) icons.add(iconElement);
    });
  }
  icons.forEach((iconElement) => {
    iconElement.innerHTML = nativeIconHTML(icon || defaultIcon(kind, iconElement));
  });
}

/** 插件加载或全量刷新时，校正当前已经取到的笔记本及文档图标。 */
export function reconcileNativeTreeIcons(notebooks: NotebookInfo[], docs: DocItem[]): void {
  notebooks.forEach((notebook) => syncNativeTreeIcon("notebook", notebook.id, notebook.icon));
  const seen = new Set<string>();
  docs.forEach((doc) => {
    if (!doc.icon || seen.has(doc.id)) return;
    seen.add(doc.id);
    syncNativeTreeIcon("doc", doc.id, doc.icon);
  });
}
