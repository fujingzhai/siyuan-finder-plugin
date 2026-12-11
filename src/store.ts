import type { Plugin } from "siyuan";
import type { FinderTag, SortBy, SortPref, Settings, StoreData } from "./types";
import { DEFAULT_SLIDE_RATIO, normalizeColumnMode, normalizeSlideRatio } from "./helpers";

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
    autoCollapseSiblings: true,
    slideRatio: [...DEFAULT_SLIDE_RATIO],
    fitAllColumns: true,
    showHeadings: false,
    previewFontScale: "auto"
  },
  sortPrefs: {},
  tagColors: {},
  pendingTags: [],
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

  private apply(raw: Partial<StoreData> & { tags?: FinderTag[]; docTags?: Record<string, string[]> }): void {
    const rawSettings = (raw.settings || {}) as Partial<Settings> & { columnLimit?: unknown };
    const settings = { ...DEFAULT_DATA.settings, ...rawSettings };
    settings.columnMode = normalizeColumnMode(rawSettings.columnMode, rawSettings.columnLimit);
    settings.autoCollapseSiblings = rawSettings.autoCollapseSiblings !== false;
    settings.slideRatio = normalizeSlideRatio(rawSettings.slideRatio);
    settings.previewFontScale = typeof rawSettings.previewFontScale === "number"
      ? Math.min(100, Math.max(70, Math.round(rawSettings.previewFontScale)))
      : "auto";
    delete (settings as Partial<Settings> & { columnLimit?: unknown }).columnLimit;
    const legacyColors = Object.fromEntries(
      (Array.isArray(raw.tags) ? raw.tags : [])
        .filter((tag) => tag?.name && tag?.color)
        .map((tag) => [tag.name, tag.color])
    );
    this.data = {
      settings,
      sortPrefs: raw.sortPrefs || {},
      tagColors: raw.tagColors && typeof raw.tagColors === "object" ? raw.tagColors : legacyColors,
      pendingTags: Array.isArray(raw.pendingTags)
        ? [...new Set(raw.pendingTags.filter((tag): tag is string => typeof tag === "string" && !!tag.trim()))]
        : [],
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
    this.data.settings.slideRatio = normalizeSlideRatio(this.data.settings.slideRatio);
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

  setInfoCollapsed(collapsed: boolean): void {
    this.data.state.infoCollapsed = collapsed;
    this.save();
  }

  setSlideInfoShare(share?: number): void {
    if (share === undefined) delete this.data.state.slideInfoShare;
    else this.data.state.slideInfoShare = Math.round(Math.min(0.85, Math.max(0.15, share)) * 1000) / 1000;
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

  /** 一次拖拽结束时成组保存，避免连续写入让界面收到多轮状态事件。 */
  setColumnWidths(entries: Array<[string, number]>): void {
    if (!entries.length) return;
    const widths = this.data.state.columnWidths || (this.data.state.columnWidths = {});
    entries.forEach(([key, width]) => {
      widths[key] = Math.round(width);
    });
    this.save();
  }

  clearColumnWidth(key: string): void {
    const widths = this.data.state.columnWidths;
    if (!widths || !(key in widths)) return;
    delete widths[key];
    this.save();
  }

  tagColor(name: string): string | undefined {
    return this.data.tagColors[name];
  }

  setTagColor(name: string, color: string): void {
    this.data.tagColors[name] = color;
    this.save();
  }

  removeTagColor(name: string): void {
    if (!(name in this.data.tagColors)) return;
    delete this.data.tagColors[name];
    this.save();
  }

  addPendingTag(name: string): void {
    const value = name.trim();
    if (!value || this.data.pendingTags.includes(value)) return;
    this.data.pendingTags.push(value);
    this.save();
  }

  removePendingTag(name: string): void {
    const next = this.data.pendingTags.filter((tag) => tag !== name);
    if (next.length === this.data.pendingTags.length) return;
    this.data.pendingTags = next;
    this.save();
  }

  renamePendingTag(oldName: string, newName: string): void {
    if (!this.data.pendingTags.includes(oldName)) return;
    this.data.pendingTags = [...new Set(this.data.pendingTags.map((tag) => tag === oldName ? newName : tag))];
    this.save();
  }
}
