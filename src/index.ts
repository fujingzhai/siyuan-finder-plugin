import { Plugin, openTab } from "siyuan";
import type { IWebSocketData } from "siyuan";
import { ColumnsNavApp } from "./app";
import { shouldRefreshForWs } from "./helpers";
import { Store } from "./store";
import "./style.css";

const TAB_TYPE = "columns_nav_tab";

const ICONS = `
<symbol id="iconColumnsNav" viewBox="0 0 32 32">
  <path d="M4 5a2 2 0 0 1 2-2h20a2 2 0 0 1 2 2v22a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5zm2.5.5v21h5v-21h-5zm7.5 0v21h5v-21h-5zm7.5 0v21h4v-21h-4zM8 8h2.5v2H8V8zm0 4h2.5v2H8v-2zm7.5-4H18v2h-2.5V8zm0 4H18v2h-2.5v-2z"/>
</symbol>`;

export default class ColumnsNavPlugin extends Plugin {
  store!: Store;
  private apps = new Set<ColumnsNavApp>();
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
    const mountTab = (tab: { element: HTMLElement; cnavApp?: ColumnsNavApp }) => {
      if (tab.cnavApp) {
        plugin.apps.delete(tab.cnavApp);
        tab.cnavApp.destroy();
      }
      const app = new ColumnsNavApp(tab.element, { app: plugin.app, store: plugin.store });
      tab.cnavApp = app;
      plugin.apps.add(app);
      app.mount();
    };
    this.addTab({
      type: TAB_TYPE,
      init() {
        mountTab(this as unknown as { element: HTMLElement; cnavApp?: ColumnsNavApp });
      },
      // 思源停用再启用插件时会保留已打开的自定义页签；主动重挂载，避免旧实例残留。
      update() {
        mountTab(this as unknown as { element: HTMLElement; cnavApp?: ColumnsNavApp });
      },
      destroy() {
        const app = (this as unknown as { cnavApp?: ColumnsNavApp }).cnavApp;
        if (app) plugin.apps.delete(app);
        app?.destroy();
      }
    });

    this.addTopBar({
      icon: "iconColumnsNav",
      title: "分栏导航",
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
    this.apps.clear();
  }

  openPanel(): void {
    openTab({
      app: this.app,
      custom: {
        icon: "iconColumnsNav",
        title: "分栏导航",
        id: this.name + TAB_TYPE
      }
    });
  }
}
