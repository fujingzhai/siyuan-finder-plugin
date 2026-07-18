import { Plugin, openTab } from "siyuan";
import type { IWebSocketData } from "siyuan";
import { FinderApp } from "./app";
import { shouldRefreshForWs } from "./helpers";
import { Store } from "./store";
import "./style.css";

const TAB_TYPE = "finder_tab";

const ICONS = `
<symbol id="iconSyFinder" viewBox="0 0 32 32">
  <rect x="3" y="3" width="26" height="26" rx="6.5" fill="#d23f31"/>
  <path d="M17.7 3h4.8A6.5 6.5 0 0 1 29 9.5v13a6.5 6.5 0 0 1-6.5 6.5h-3.1c-.8-3.2-1.3-6.5-1.5-10h-3.4c-.8 0-1.2-.7-1-1.4.9-5.2 2.3-10.1 4.2-14.6Z" fill="#eceff1"/>
  <g fill="#25282c"><rect x="9" y="11.5" width="2" height="4.5" rx="1"/><rect x="22" y="11.5" width="2" height="4.5" rx="1"/></g>
  <path d="M8.5 20.5c3.3 3.5 9.8 3.9 14.5-.4" fill="none" stroke="#25282c" stroke-width="1.9" stroke-linecap="round"/>
</symbol>
<symbol id="iconSySortTree" viewBox="0 0 32 32">
  <g fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M8 7v18M8 11h6M8 21h6"/><rect x="14" y="7" width="11" height="7" rx="2"/><rect x="14" y="18" width="11" height="7" rx="2"/>
  </g>
</symbol>
<symbol id="iconSySortNameAsc" viewBox="0 0 32 32">
  <g fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 24 10 8l5 16M7 18h6M23 7v18M19 21l4 4 4-4"/></g>
</symbol>
<symbol id="iconSySortNameDesc" viewBox="0 0 32 32">
  <g fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 8h10L5 24h10M23 7v18M19 21l4 4 4-4"/></g>
</symbol>
<symbol id="iconSySortUpdatedDesc" viewBox="0 0 32 32">
  <g fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="15" r="7"/><path d="M12 11v4l3 2M24 7v18M20 21l4 4 4-4"/></g>
</symbol>
<symbol id="iconSySortUpdatedAsc" viewBox="0 0 32 32">
  <g fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="17" r="7"/><path d="M12 13v4l3 2M24 25V7M20 11l4-4 4 4"/></g>
</symbol>
<symbol id="iconSySortCreatedDesc" viewBox="0 0 32 32">
  <g fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 6h10l4 4v15H5zM15 6v5h4M8 17h8M12 13v8M25 7v18M21 21l4 4 4-4"/></g>
</symbol>
<symbol id="iconSySortCreatedAsc" viewBox="0 0 32 32">
  <g fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 6h10l4 4v15H5zM15 6v5h4M8 17h8M12 13v8M25 25V7M21 11l4-4 4 4"/></g>
</symbol>
<symbol id="iconSySortCustom" viewBox="0 0 32 32">
  <g fill="currentColor"><circle cx="8" cy="10" r="2"/><circle cx="8" cy="16" r="2"/><circle cx="8" cy="22" r="2"/><circle cx="14" cy="10" r="2"/><circle cx="14" cy="16" r="2"/><circle cx="14" cy="22" r="2"/></g>
  <g fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M24 7v18M20 11l4-4 4 4M20 21l4 4 4-4"/></g>
</symbol>`;

export default class FinderPlugin extends Plugin {
  store!: Store;
  private apps = new Set<FinderApp>();
  private refreshDebounce = 0;

  private scheduleRefresh = (event: CustomEvent<IWebSocketData>): void => {
    if (!this.apps.size || !shouldRefreshForWs(event.detail?.cmd)) return;
    window.clearTimeout(this.refreshDebounce);
    this.refreshDebounce = window.setTimeout(() => {
      this.apps.forEach((app) => app.refreshSoft());
    }, 800);
  };

  async onload(): Promise<void> {
    this.store = new Store(this);
    await this.store.load();
    this.addIcons(ICONS);
    this.eventBus.on("ws-main", this.scheduleRefresh);

    const plugin = this;
    const mountTab = (tab: { element: HTMLElement; finderApp?: FinderApp }) => {
      if (tab.finderApp) {
        plugin.apps.delete(tab.finderApp);
        tab.finderApp.destroy();
      }
      const app = new FinderApp(tab.element, { app: plugin.app, store: plugin.store });
      tab.finderApp = app;
      plugin.apps.add(app);
      app.mount();
    };
    this.addTab({
      type: TAB_TYPE,
      init() {
        mountTab(this as unknown as { element: HTMLElement; finderApp?: FinderApp });
      },
      // 思源停用再启用插件时会保留已打开的自定义页签；主动重挂载，避免旧实例残留。
      update() {
        mountTab(this as unknown as { element: HTMLElement; finderApp?: FinderApp });
      },
      destroy() {
        const app = (this as unknown as { finderApp?: FinderApp }).finderApp;
        if (app) plugin.apps.delete(app);
        app?.destroy();
      }
    });

    this.addTopBar({
      icon: "iconSyFinder",
      title: "访达",
      position: "right",
      callback: () => this.openPanel()
    });

    this.addCommand({
      langKey: "openPanel",
      hotkey: "",
      callback: () => this.openPanel()
    });
  }

  onunload(): void {
    this.eventBus.off("ws-main", this.scheduleRefresh);
    window.clearTimeout(this.refreshDebounce);
    void this.store?.flush();
    this.apps.forEach((app) => app.destroy());
    this.apps.clear();
  }

  openPanel(): void {
    openTab({
      app: this.app,
      custom: {
        icon: "iconSyFinder",
        title: "访达",
        id: this.name + TAB_TYPE
      }
    });
  }
}
