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
    window.clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => {
      void this.plugin.saveData(DATA_FILE, this.data);
    }, 300);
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
