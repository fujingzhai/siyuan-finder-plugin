import type { Plugin } from "siyuan";
import type { SortBy, SortPref, Settings, StoreData } from "./types";

const DATA_FILE = "columns-nav.json";

const DEFAULT_DATA: StoreData = {
  settings: {
    notebooks: [],
    clickOpensDoc: true
  },
  sortPrefs: {},
  state: {}
};

export class Store {
  data: StoreData = structuredClone(DEFAULT_DATA);
  private saveTimer = 0;
  private dirty = false;

  constructor(private plugin: Plugin) {}

  async load(): Promise<void> {
    const raw = (await this.plugin.loadData(DATA_FILE)) as Partial<StoreData> | null;
    if (raw && typeof raw === "object") {
      this.data = {
        settings: { ...DEFAULT_DATA.settings, ...(raw.settings || {}) },
        sortPrefs: raw.sortPrefs || {},
        state: raw.state || {}
      };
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
}
