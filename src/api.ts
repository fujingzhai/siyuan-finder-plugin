import { App, fetchPost, openTab } from "siyuan";
import type { DocItem, NotebookInfo } from "./types";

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

export function openDoc(app: App, id: string): void {
  openTab({ app, doc: { id } });
}
