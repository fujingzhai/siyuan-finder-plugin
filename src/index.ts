import { Plugin, openTab } from "siyuan";
import type { IWebSocketData } from "siyuan";
import { HandscrollApp } from "./app";
import { shouldRefreshForWs } from "./helpers";
import { Store } from "./store";
import "./style.css";

const TAB_TYPE = "handscroll_tab";

const ICONS = `
<symbol id="iconHandscroll" viewBox="0 0 32 32">
  <g fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
    <rect x="3.5" y="6.5" width="5" height="19" rx="2.5"/>
    <path d="M8.5 9h17.5a2.5 2.5 0 0 1 2.5 2.5v9a2.5 2.5 0 0 1-2.5 2.5H8.5"/>
    <path d="M15.5 9v14"/>
    <path d="M22 9v14"/>
  </g>
</symbol>`;

export default class HandscrollPlugin extends Plugin {
  store!: Store;
  private apps = new Set<HandscrollApp>();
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
    const mountTab = (tab: { element: HTMLElement; zjApp?: HandscrollApp }) => {
      if (tab.zjApp) {
        plugin.apps.delete(tab.zjApp);
        tab.zjApp.destroy();
      }
      const app = new HandscrollApp(tab.element, { app: plugin.app, store: plugin.store });
      tab.zjApp = app;
      plugin.apps.add(app);
      app.mount();
    };
    this.addTab({
      type: TAB_TYPE,
      init() {
        mountTab(this as unknown as { element: HTMLElement; zjApp?: HandscrollApp });
      },
      // 思源停用再启用插件时会保留已打开的自定义页签；主动重挂载，避免旧实例残留。
      update() {
        mountTab(this as unknown as { element: HTMLElement; zjApp?: HandscrollApp });
      },
      destroy() {
        const app = (this as unknown as { zjApp?: HandscrollApp }).zjApp;
        if (app) plugin.apps.delete(app);
        app?.destroy();
      }
    });

    this.addTopBar({
      icon: "iconHandscroll",
      title: "展卷",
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
        icon: "iconHandscroll",
        title: "展卷",
        id: this.name + TAB_TYPE
      }
    });
  }
}
