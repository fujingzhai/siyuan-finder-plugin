import { App, fetchPost, openTab } from "siyuan";
import type { DocItem, HeadingItem, NotebookInfo } from "./types";
import { nativeDocumentTagsFromIAL } from "./helpers";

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
  return (await getNotebookState()).notebooks;
}

/** 旧版内核没有 boxDocEnabled；缺失时保持纯容器行为。 */
export async function getNotebookState(): Promise<{ notebooks: NotebookInfo[]; boxDocEnabled: boolean }> {
  const data = await kernel<{ notebooks: NotebookInfo[]; boxDocEnabled?: boolean }>("/api/notebook/lsNotebooks", {});
  return { notebooks: (data.notebooks || []).filter((n) => !n.closed), boxDocEnabled: data.boxDocEnabled === true };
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

interface RawDocRow {
  id: string;
  content: string;
  box: string;
  path: string;
  created: string;
  updated: string;
  ial?: string;
  subFileCount: number | string;
}

function sqlText(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function parseSiYuanTime(value: string): number {
  if (!/^\d{14}$/.test(value || "")) return 0;
  const stamp = `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}T${value.slice(8, 10)}:${value.slice(10, 12)}:${value.slice(12, 14)}`;
  return Math.floor(new Date(stamp).getTime() / 1000) || 0;
}

function iconFromIAL(ial = ""): string {
  return ial.match(/\bicon="([^"]*)"/)?.[1] || "";
}

function rowsToDocs(rows: RawDocRow[]): DocItem[] {
  return rows.map((row, index) => ({
    id: row.id,
    title: row.content || "未命名文档",
    icon: iconFromIAL(row.ial),
    path: row.path,
    box: row.box,
    ctime: parseSiYuanTime(row.created),
    mtime: parseSiYuanTime(row.updated),
    subFileCount: Number(row.subFileCount) || 0,
    nativeIndex: index,
    tags: nativeDocumentTagsFromIAL(row.ial)
  }));
}

function docSelect(where: string, order: string, limit: number): string {
  return `SELECT b.id, b.content, b.box, b.path, b.created, b.updated, b.ial,
    (SELECT COUNT(*) FROM blocks c
      WHERE c.type = 'd' AND c.box = b.box AND c.id != c.box
      AND ((b.id = b.box AND c.path NOT LIKE '/%/%') OR (b.id != b.box
      AND c.path LIKE substr(b.path, 1, length(b.path) - 3) || '/%'
      AND (length(c.path) - length(replace(c.path, '/', ''))) =
          (length(b.path) - length(replace(b.path, '/', ''))) + 1))
    ) AS subFileCount
    FROM blocks b WHERE b.type = 'd' AND ${where} ${order} LIMIT ${Math.max(1, Math.min(5000, limit))}`;
}

/** 列出笔记本根（path="/"）或某文档（path=其 .sy 路径）下的直接子文档，顺序为思源文档树原生顺序。 */
export async function listDocs(notebook: string, path: string): Promise<DocItem[]> {
  const data = await kernel<{ files: RawFile[]; box: string }>("/api/filetree/listDocsByPath", {
    notebook,
    path: path === `/${notebook}.sy` ? "/" : path
  });
  return (data.files || []).filter((f) => f.id !== notebook).map((f, i) => ({
    id: f.id,
    title: f.name.replace(/\.sy$/, ""),
    icon: f.icon || "",
    path: f.path,
    box: notebook,
    ctime: f.ctime,
    mtime: f.mtime,
    subFileCount: f.subFileCount,
    nativeIndex: i,
    tags: []
  }));
}

/**
 * 只按文档标题搜索；内容块不会进入结果。
 *
 * 走内核全文搜索通道而不是直接 SQL LIKE：文档块的 content 就是文档名，
 * 因此 types 只开 document 即等价于「只命中文档名」，同时能吃到内核的
 * 繁简互通与大小写设置（设置 - 搜索 - 区分繁简 / 区分大小写）。裸 SQL 的
 * LIKE 走 SQLite 原生比较，吃不到这两个开关，简体关键词搜不到繁体标题。
 * 笔记本过滤只能用 paths，传 boxes 会被内核忽略。
 */
export async function searchDocs(keyword: string, notebooks: string[], limit = 80, boxDocEnabled = false): Promise<DocItem[]> {
  const query = keyword.trim();
  if (!query || !notebooks.length) return [];
  const data = await kernel<{ blocks?: { id: string }[] }>("/api/search/fullTextSearchBlock", {
    query,
    method: 0,
    types: { document: true },
    paths: notebooks,
    page: 1,
    pageSize: Math.max(1, Math.min(5000, limit))
  });
  const docs = await getDocsByIds((data.blocks || []).map((block) => block.id));
  // 内核已按相关度给出顺序，这里只把完全相同、以关键词开头的标题稳定地提前。
  const lower = query.toLowerCase();
  return docs.filter((doc) => boxDocEnabled || doc.id !== doc.box)
    .map((doc, index) => {
      const title = doc.title.toLowerCase();
      const rank = title === lower ? 0 : title.startsWith(lower) ? 1 : 2;
      return { doc, rank, index };
    })
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map((entry) => entry.doc);
}

/** 按 ID 批量恢复文档元数据，并保持调用方给出的顺序。 */
export async function getDocsByIds(ids: string[]): Promise<DocItem[]> {
  const unique = [...new Set(ids)].filter((id) => /^[0-9]{14}-[a-z0-9]{7}$/.test(id));
  if (!unique.length) return [];
  const rows = await kernel<RawDocRow[]>("/api/query/sql", {
    stmt: docSelect(`b.id IN (${unique.map(sqlText).join(", ")})`, "", unique.length)
  });
  const byId = new Map(rowsToDocs(rows || []).map((doc) => [doc.id, doc]));
  return unique.map((id) => byId.get(id)).filter((doc): doc is DocItem => !!doc);
}

/** 根据 .sy 路径恢复文档的真实祖先链（包含文档本身）。 */
export async function getDocTrail(doc: DocItem): Promise<DocItem[]> {
  const ids = doc.path.split("/")
    .map((part) => part.replace(/\.sy$/, ""))
    .filter((id) => /^[0-9]{14}-[a-z0-9]{7}$/.test(id));
  if (!ids.includes(doc.id)) ids.push(doc.id);
  return getDocsByIds(ids);
}

/** 显示笔记本内所有具有原生文档标签的文档；只查文档根块，不会混入正文标签。 */
export async function listTaggedDocs(notebooks: string[], boxDocEnabled = false): Promise<DocItem[]> {
  if (!notebooks.length) return [];
  const rows = await kernel<RawDocRow[]>("/api/query/sql", {
    stmt: docSelect(
      `b.box IN (${notebooks.map(sqlText).join(", ")}) AND b.ial LIKE '% tags="%'${boxDocEnabled ? "" : " AND b.id != b.box"}`,
      "ORDER BY b.updated DESC",
      5000
    )
  });
  return rowsToDocs(rows || []).filter((doc) => doc.tags.length > 0);
}

/** 写入思源原生文档标签（文档根块 tags 属性），不修改正文标签。 */
export async function setDocumentTags(id: string, tags: string[]): Promise<void> {
  const normalized = [...new Set(tags.map((tag) => tag.trim()).filter(Boolean))];
  await kernel("/api/attr/setBlockAttrs", { id, attrs: { tags: normalized.join(",") } });
}

/** 重命名思源原生标签；会同步更新使用该标签的文档与正文块。 */
export async function renameTag(oldLabel: string, newLabel: string): Promise<void> {
  await kernel("/api/tag/renameTag", { oldLabel, newLabel });
}

/** 删除思源原生标签；会从所有使用位置移除该标签。 */
export async function removeTag(label: string): Promise<void> {
  await kernel("/api/tag/removeTag", { label });
}

/** 一次查询全部笔记本的一级文档数量，避免访达模式为了显示计数而加载每个根列表。 */
export async function countRootDocsByNotebook(): Promise<Map<string, number>> {
  const rows = await kernel<Array<{ box: string; count: number | string }>>("/api/query/sql", {
    stmt: "SELECT box, COUNT(*) AS count FROM blocks WHERE type = 'd' AND id != box AND path NOT LIKE '/%/%' GROUP BY box"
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
