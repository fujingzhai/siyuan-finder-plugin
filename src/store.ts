import type { Plugin } from "siyuan";
import type { FinderTag, SortBy, SortPref, Settings, StoreData } from "./types";
import { normalizeColumnMode } from "./helpers";

const DATA_FILE = "finder.json";

/** 前身插件（展卷、分栏导航）的数据文件，首次启用时按序继承偏好 */
const LEGACY_FILES = [
  "data/storage/petal/siyuan-handscroll/handscroll.json",
  "data/storage/petal/siyuan-columns-nav/columns-nav.json"
];

const DEFAULT_DATA: StoreData = {
  settings: {
    notebooks: [],
    autoOpen: true,
    rootMode: "finder",
    columnMode: "all",
    fitAllColumns: true,
    showHeadings: false
  },
  sortPrefs: {},
  tags: [],
  docTags: {},
  state: { columnWidths: {} }
};

export class Store {
  data: StoreData = structuredClone(DEFAULT_DATA);
  private saveTimer = 0;
  private dirty = false;

  constructor(private plugin: Plugin) {}

  async load(): Promise<void> {
    const raw = (await this.plugin.loadData(DATA_FILE)) as Partial<StoreData> | null;
    if (raw && typeof raw === "object" && raw.settings) {
      this.apply(raw);
      return;
    }
    await this.migrateFromLegacy();
  }

  private apply(raw: Partial<StoreData>): void {
    const rawSettings = (raw.settings || {}) as Partial<Settings> & { columnLimit?: unknown };
    const settings = { ...DEFAULT_DATA.settings, ...rawSettings };
    settings.columnMode = normalizeColumnMode(rawSettings.columnMode, rawSettings.columnLimit);
    delete (settings as Partial<Settings> & { columnLimit?: unknown }).columnLimit;
    this.data = {
      settings,
      sortPrefs: raw.sortPrefs || {},
      tags: Array.isArray(raw.tags) ? raw.tags : [],
      docTags: raw.docTags && typeof raw.docTags === "object" ? raw.docTags : {},
      state: {
        ...(raw.state || {}),
        columnWidths: raw.state?.columnWidths || {}
      }
    };
  }

  /** 一次性继承前身插件的排序偏好与设置（读不到就静默跳过）。 */
  private async migrateFromLegacy(): Promise<void> {
    for (const path of LEGACY_FILES) {
      try {
        const res = await fetch("/api/file/getFile", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ path })
        });
        if (!res.ok) continue;
        const legacy = (await res.json()) as Partial<StoreData> & { code?: number };
        // getFile 失败时返回 {code, msg}，成功时直接返回文件内容
        if (!legacy || typeof legacy !== "object" || !legacy.settings) continue;
        this.apply(legacy);
        this.save();
        return;
      } catch {
        // 该前身不存在或数据不可读，试下一个
      }
    }
  }

  /** 防抖落盘，避免拖拽排序时频繁写文件。 */
  save(): void {
    this.dirty = true;
    window.clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => {
      void this.persist();
    }, 300);
  }

  /** 插件关闭时立即落盘，避免最后一次操作停在 300ms 防抖窗口内。 */
  async flush(): Promise<void> {
    window.clearTimeout(this.saveTimer);
    await this.persist();
  }

  private async persist(): Promise<void> {
    if (!this.dirty) return;
    const snapshot = structuredClone(this.data);
    this.dirty = false;
    try {
      await this.plugin.saveData(DATA_FILE, snapshot);
    } catch {
      this.dirty = true;
    }
  }

  updateSettings(patch: Partial<Settings>): void {
    this.data.settings = { ...this.data.settings, ...patch };
    this.data.settings.columnMode = normalizeColumnMode(this.data.settings.columnMode);
    this.save();
  }

  sortPref(key: string): SortPref {
    return this.data.sortPrefs[key] || { by: "doctree" };
  }

  setSortBy(key: string, by: SortBy): void {
    const prev = this.data.sortPrefs[key];
    this.data.sortPrefs[key] = { ...prev, by };
    this.save();
  }

  setManualOrder(key: string, manual: string[]): void {
    this.data.sortPrefs[key] = { by: "custom", manual };
    this.save();
  }

  setLastNotebook(id: string): void {
    this.data.state.lastNotebook = id;
    this.save();
  }

  columnWidth(key: string): number | undefined {
    const value = this.data.state.columnWidths?.[key];
    return typeof value === "number" && Number.isFinite(value) ? value : undefined;
  }

  setColumnWidth(key: string, width: number): void {
    const widths = this.data.state.columnWidths || (this.data.state.columnWidths = {});
    widths[key] = Math.round(width);
    this.save();
  }

  clearColumnWidth(key: string): void {
    const widths = this.data.state.columnWidths;
    if (!widths || !(key in widths)) return;
    delete widths[key];
    this.save();
  }

  tags(): FinderTag[] {
    return [...this.data.tags].sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name, "zh"));
  }

  createTag(name: string, color: string): FinderTag {
    const tag: FinderTag = {
      id: `tag-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      name: name.trim(),
      color,
      sort: this.data.tags.length
    };
    this.data.tags.push(tag);
    this.save();
    return tag;
  }

  updateTag(id: string, patch: Pick<FinderTag, "name" | "color">): void {
    const tag = this.data.tags.find((item) => item.id === id);
    if (!tag) return;
    tag.name = patch.name.trim();
    tag.color = patch.color;
    this.save();
  }

  removeTag(id: string): void {
    this.data.tags = this.data.tags.filter((tag) => tag.id !== id);
    for (const [docId, tagIds] of Object.entries(this.data.docTags)) {
      const next = tagIds.filter((tagId) => tagId !== id);
      if (next.length) this.data.docTags[docId] = next;
      else delete this.data.docTags[docId];
    }
    this.save();
  }

  documentTagIds(docId: string): string[] {
    return [...(this.data.docTags[docId] || [])];
  }

  setDocumentTags(docId: string, tagIds: string[]): void {
    const valid = new Set(this.data.tags.map((tag) => tag.id));
    const next = [...new Set(tagIds)].filter((id) => valid.has(id));
    if (next.length) this.data.docTags[docId] = next;
    else delete this.data.docTags[docId];
    this.save();
  }

  documentIdsForTag(tagId: string): string[] {
    return Object.entries(this.data.docTags)
      .filter(([, tagIds]) => tagIds.includes(tagId))
      .map(([docId]) => docId);
  }

  forgetDocument(docId: string): void {
    if (!(docId in this.data.docTags)) return;
    delete this.data.docTags[docId];
    this.save();
  }
}
