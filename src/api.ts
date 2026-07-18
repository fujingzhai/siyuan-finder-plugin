import { App, fetchPost, openTab } from "siyuan";
import type { DocItem, HeadingItem, NotebookInfo } from "./types";

function kernel<T>(url: string, data: Record<string, unknown>): Promise<T> {
  return new Promise((resolve, reject) => {
    fetchPost(url, data, (res) => {
      if (res.code === 0) {
        resolve(res.data as T);
      } else {
        reject(new Error(res.msg || `${url} 调用失败`));
      }
    });
  });
}

export async function lsNotebooks(): Promise<NotebookInfo[]> {
  const data = await kernel<{ notebooks: NotebookInfo[] }>("/api/notebook/lsNotebooks", {});
  return (data.notebooks || []).filter((n) => !n.closed);
}

interface RawFile {
  id: string;
  name: string;
  icon: string;
  path: string;
  ctime: number;
  mtime: number;
  subFileCount: number;
}

/** 列出笔记本根（path="/"）或某文档（path=其 .sy 路径）下的直接子文档，顺序为思源文档树原生顺序。 */
export async function listDocs(notebook: string, path: string): Promise<DocItem[]> {
  const data = await kernel<{ files: RawFile[]; box: string }>("/api/filetree/listDocsByPath", {
    notebook,
    path
  });
  return (data.files || []).map((f, i) => ({
    id: f.id,
    title: f.name.replace(/\.sy$/, ""),
    icon: f.icon || "",
    path: f.path,
    box: notebook,
    ctime: f.ctime,
    mtime: f.mtime,
    subFileCount: f.subFileCount,
    nativeIndex: i
  }));
}

/** 一次查询全部笔记本的一级文档数量，避免访达模式为了显示计数而加载每个根列表。 */
export async function countRootDocsByNotebook(): Promise<Map<string, number>> {
  const rows = await kernel<Array<{ box: string; count: number | string }>>("/api/query/sql", {
    stmt: "SELECT box, COUNT(*) AS count FROM blocks WHERE type = 'd' AND path NOT LIKE '/%/%' GROUP BY box"
  });
  return new Map((rows || []).map((row) => [row.box, Number(row.count) || 0]));
}

/** 当前文档的标题大纲；标题层级在界面中只做一栏树状缩进，不继续拆栏。 */
export async function listHeadings(rootId: string): Promise<HeadingItem[]> {
  if (!/^[0-9]{14}-[a-z0-9]{7}$/.test(rootId)) return [];
  // blocks.sort 只在部分文档中可靠；旧文档可能全部为同一个值，SQL 排序会打乱正文顺序。
  // getChildBlocks 按文档的真实块序返回，也正好与预览中可聚焦的顶层块一致。
  const blocks = await kernel<Array<{
    id: string;
    type: string;
    subType?: string;
    content?: string;
  }>>("/api/block/getChildBlocks", { id: rootId });
  return (blocks || []).filter((block) => block.type === "h").map((row) => ({
    id: row.id,
    title: row.content?.trim() || "未命名标题",
    level: Math.min(6, Math.max(1, Number(row.subType?.replace(/^h/, "")) || 1))
  }));
}

export async function getHPathByID(id: string): Promise<string> {
  return kernel<string>("/api/filetree/getHPathByID", { id });
}

export async function createDocWithMd(notebook: string, hpath: string, markdown = ""): Promise<string> {
  return kernel<string>("/api/filetree/createDocWithMd", { notebook, path: hpath, markdown });
}

export async function renameDocByID(id: string, title: string): Promise<void> {
  await kernel("/api/filetree/renameDocByID", { id, title });
}

/** 删除文档（进入思源文档历史，可恢复）。 */
export async function removeDocByID(id: string): Promise<void> {
  await kernel("/api/filetree/removeDocByID", { id });
}

/** 移动为某文档的子文档。 */
export async function moveDocsByID(fromIDs: string[], toID: string): Promise<void> {
  if (!fromIDs.length) return;
  await kernel("/api/filetree/moveDocsByID", { fromIDs, toID });
}

/** 移动到某笔记本根部。 */
export async function moveDocsToNotebookRoot(fromPaths: string[], toNotebook: string): Promise<void> {
  if (!fromPaths.length) return;
  await kernel("/api/filetree/moveDocs", { fromPaths, toNotebook, toPath: "/" });
}

// ---------- 笔记本管理 ----------

export async function createNotebook(name: string): Promise<void> {
  await kernel("/api/notebook/createNotebook", { name });
}

export async function renameNotebook(notebook: string, name: string): Promise<void> {
  await kernel("/api/notebook/renameNotebook", { notebook, name });
}

/** 删除笔记本（不可轻易恢复，调用前必须二次确认）。 */
export async function removeNotebook(notebook: string): Promise<void> {
  await kernel("/api/notebook/removeNotebook", { notebook });
}

export async function closeNotebook(notebook: string): Promise<void> {
  await kernel("/api/notebook/closeNotebook", { notebook });
}

// ---------- 图标 ----------

/** 设置文档图标（emoji 码位串或图片路径，空串清除）。 */
export async function setDocIcon(id: string, icon: string): Promise<void> {
  await kernel("/api/attr/setBlockAttrs", { id, attrs: { icon } });
}

/** 设置笔记本图标：先取现有配置，只改 icon 字段。 */
export async function setNotebookIcon(notebook: string, icon: string): Promise<void> {
  const data = await kernel<{ conf: Record<string, unknown> }>("/api/notebook/getNotebookConf", { notebook });
  await kernel("/api/notebook/setNotebookConf", { notebook, conf: { ...data.conf, icon } });
}

// ---------- 预览面板 ----------

export interface DocInfo {
  name: string;
  refCount: number;
  subFileCount: number;
  ial: Record<string, string>;
}

export async function getDocInfo(id: string): Promise<DocInfo> {
  return kernel<DocInfo>("/api/block/getDocInfo", { id });
}

interface RawBacklink {
  id: string;
  name: string;
  hPath: string;
}

export interface BacklinkSummary {
  docs: Array<{ id: string; name: string; hPath: string; icon: string }>;
  linkRefsCount: number;
  mentionsCount: number;
}

/** 反向链接（按引用它的文档聚合）。 */
export async function getBacklinks(id: string): Promise<BacklinkSummary> {
  const data = await kernel<{
    backlinks: RawBacklink[] | null;
    linkRefsCount: number;
    mentionsCount: number;
  }>("/api/ref/getBacklink2", { id, sort: "3", mSort: "3", k: "", mk: "" });
  const docs = await Promise.all((data.backlinks || []).map(async (backlink) => {
    let icon = "";
    try {
      icon = (await getDocInfo(backlink.id)).ial?.icon || "";
    } catch {
      // 个别反链文档刚被移动或删除时，仍保留默认文档图标。
    }
    return {
      id: backlink.id,
      name: backlink.name || backlink.hPath || "未命名",
      hPath: backlink.hPath || "",
      icon
    };
  }));
  return {
    docs,
    linkRefsCount: data.linkRefsCount || 0,
    mentionsCount: data.mentionsCount || 0
  };
}

// ---------- 文档关系图 ----------

export interface GraphNode {
  id: string;
  label: string;
  type: string;
  size: number;
}

export interface GraphLink {
  from: string;
  to: string;
}

/** getLocalGraph 缺 conf 会报错；优先用用户自己的本地关系图配置，保证过滤行为与原生一致 */
const FALLBACK_LOCAL_GRAPH_CONF: Record<string, unknown> = {
  dailyNote: false,
  type: {
    tag: false, paragraph: false, heading: false, math: false, code: false,
    table: false, list: false, listItem: false, blockquote: false, super: false, callout: false
  }
};

let localGraphConf: Promise<Record<string, unknown>> | null = null;

function graphConf(): Promise<Record<string, unknown>> {
  if (!localGraphConf) {
    localGraphConf = kernel<{ conf?: { graph?: { local?: Record<string, unknown> } } }>("/api/system/getConf", {})
      .then((d) => d.conf?.graph?.local || FALLBACK_LOCAL_GRAPH_CONF)
      .catch(() => FALLBACK_LOCAL_GRAPH_CONF);
  }
  return localGraphConf;
}

/** 当前文档的关系图（非全局），失败时返回空图。 */
export async function getLocalGraph(id: string): Promise<{ nodes: GraphNode[]; links: GraphLink[] }> {
  try {
    const conf = await graphConf();
    const data = await kernel<{ nodes: GraphNode[] | null; links: GraphLink[] | null }>(
      "/api/graph/getLocalGraph",
      { id, k: "", conf }
    );
    return { nodes: data.nodes || [], links: data.links || [] };
  } catch {
    return { nodes: [], links: [] };
  }
}

export function openDoc(app: App, id: string): void {
  openTab({ app, doc: { id } });
}
