import { Plugin, openTab } from "siyuan";
import type { IWebSocketData } from "siyuan";
import { FinderApp } from "./app";
import { shouldRefreshForWs } from "./helpers";
import { Store } from "./store";
import "./style.css";

const TAB_TYPE = "finder_tab";

const ICONS = `
<symbol id="iconSyFinder" viewBox="0 0 32 32">
  <g fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
    <rect x="4" y="4" width="24" height="24" rx="6"/>
    <path d="M16.5 4c-2.6 3.5-4 7.5-4 12s1.4 8.5 4 12"/>
    <path d="M9.5 13.5v3"/>
    <path d="M23 13.5v3"/>
    <path d="M9 21.5c2.3 1.7 4.8 2.5 7.2 2.5s4.9-.8 7.2-2.5"/>
  </g>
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
