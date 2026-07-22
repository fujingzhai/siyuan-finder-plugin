import { Plugin, openTab } from "siyuan";
import type { Custom } from "siyuan";
import type { IWebSocketData } from "siyuan";
import { FinderApp } from "./app";
import { shouldCreatePanel, shouldRefreshForWs, startupPanelAction } from "./helpers";
import { Store } from "./store";
import "./style.css";

const TAB_TYPE = "finder_tab";
const STARTUP_RESTORE_GRACE_MS = 2500;
const STARTUP_RESTORE_POLL_MS = 100;

interface FinderTabHost extends Custom {
  finderApp?: FinderApp;
}

const ICONS = `
<symbol id="iconSyFinder" viewBox="0 0 32 32">
  <g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <rect x="3" y="3" width="26" height="26" rx="6.5"/>
    <path d="M17.8 3c-1.9 4.6-3.3 9.5-4.2 14.6-.1.8.3 1.4 1.1 1.4H18c.2 3.5.7 6.8 1.5 10"/>
    <path d="M10 12.5v3M23 12.5v3M8.5 20.5c3.3 3.5 9.8 3.9 14.5-.4"/>
  </g>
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
  private startupOpenTimer = 0;
  private startupOpenHandled = false;
  private panelOpenPending = false;
  private panelOpenTimer = 0;
  private tabHosts = new Set<FinderTabHost>();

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
    const mountTab = (tab: FinderTabHost) => {
      // 工作区恢复的页签一旦开始初始化，就立即取消启动自动创建。
      plugin.cancelStartupOpen();
      this.panelOpenPending = false;
      window.clearTimeout(this.panelOpenTimer);

      // 兼容旧版本遗留的重复页签和极快的连续点击：保留先打开的实例，立即收起新副本。
      const existing = [...plugin.tabHosts].find((host) => host !== tab && host.element.isConnected);
      if (existing) {
        plugin.activateTab(existing);
        window.requestAnimationFrame(() => tab.tab.close());
        return;
      }
      plugin.tabHosts.add(tab);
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
        mountTab(this as unknown as FinderTabHost);
      },
      // 思源停用再启用插件时会保留已打开的自定义页签；主动重挂载，避免旧实例残留。
      update() {
        mountTab(this as unknown as FinderTabHost);
      },
      destroy() {
        const host = this as unknown as FinderTabHost;
        plugin.tabHosts.delete(host);
        const app = host.finderApp;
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

  /**
   * 每次思源前端启动只处理一次自动打开。之后即使用户手动关闭页签，
   * 也不监听、不重开，确保访达始终可以正常关闭。
   */
  onLayoutReady(): void {
    if (this.startupOpenHandled) return;
    this.startupOpenHandled = true;
    if (!this.store.data.settings.autoOpen) return;

    const startedAt = Date.now();
    const checkRestoredPanel = () => {
      this.startupOpenTimer = 0;
      const action = startupPanelAction(
        this.knownPanelTabs().length,
        Date.now() - startedAt,
        STARTUP_RESTORE_GRACE_MS
      );
      if (action === "reuse") return;
      if (action === "wait") {
        this.startupOpenTimer = window.setTimeout(checkRestoredPanel, STARTUP_RESTORE_POLL_MS);
        return;
      }
      this.openPanel();
    };
    checkRestoredPanel();
  }

  onunload(): void {
    this.eventBus.off("ws-main", this.scheduleRefresh);
    window.clearTimeout(this.refreshDebounce);
    window.clearTimeout(this.startupOpenTimer);
    window.clearTimeout(this.panelOpenTimer);
    void this.store?.flush();
    this.apps.forEach((app) => app.destroy());
    this.apps.clear();
    this.tabHosts.clear();
  }

  /** 包含工作区已经恢复、但其自定义页签 init 尚未挂载到 DOM 的实例。 */
  private knownPanelTabs(): FinderTabHost[] {
    const tabs = new Set<FinderTabHost>();
    this.tabHosts.forEach((tab) => tabs.add(tab));
    Object.values(this.getOpenedTab()).flat().forEach((tab) => {
      if (tab.type === TAB_TYPE) tabs.add(tab as FinderTabHost);
    });
    return [...tabs];
  }

  private openedPanelTabs(): FinderTabHost[] {
    return this.knownPanelTabs().filter(
      (tab) => tab.element?.isConnected && tab.tab?.headElement?.isConnected
    );
  }

  private cancelStartupOpen(): void {
    window.clearTimeout(this.startupOpenTimer);
    this.startupOpenTimer = 0;
  }

  private activateTab(tab: FinderTabHost): void {
    tab.tab.parent.switchTab(tab.tab.headElement);
  }

  /** 激活唯一实例，并顺手清理旧版本可能遗留的重复页签。 */
  private activateOpenedPanel(): boolean {
    const [tab, ...duplicates] = this.openedPanelTabs();
    if (!tab) return false;
    duplicates.forEach((duplicate) => duplicate.tab.close());
    this.activateTab(tab);
    return true;
  }

  openPanel(): void {
    const opened = this.openedPanelTabs();
    if (opened.length) {
      this.activateOpenedPanel();
      return;
    }
    if (!shouldCreatePanel(opened.length, this.panelOpenPending)) return;
    this.panelOpenPending = true;
    openTab({
      app: this.app,
      custom: {
        icon: "iconSyFinder",
        title: "访达",
        id: this.name + TAB_TYPE
      }
    });
    window.clearTimeout(this.panelOpenTimer);
    this.panelOpenTimer = window.setTimeout(() => {
      this.panelOpenPending = false;
    }, 1500);
  }
}
