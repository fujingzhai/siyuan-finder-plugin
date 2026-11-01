import { Plugin, openTab } from "siyuan";
import type { Custom } from "siyuan";
import type { IWebSocketData } from "siyuan";
import { FinderApp } from "./app";
import {
  customTabLayoutState,
  shouldCreatePanel,
  shouldRefreshForWs,
  shouldReplaceExistingPanel
} from "./helpers";
import { Store } from "./store";
import "./style.css";

const TAB_TYPE = "finder_tab";

interface FinderTabHost extends Custom {
  finderApp?: FinderApp;
  init?: (this: FinderTabHost) => void;
  update?: (this: FinderTabHost) => void;
  destroy?: (this: FinderTabHost) => void;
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
  private duplicateCloseTimers = new Set<number>();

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

      const layoutState = plugin.persistedPanelState();
      if (
        !plugin.isPinnedTab(tab)
        && layoutState.pinnedCount > 0
        && layoutState.count > 1
      ) {
        // 固定页签可能仍处于惰性恢复；即使看不到其模型，也先清掉旧版新建的普通副本。
        plugin.scheduleDuplicateClose(tab);
        return;
      }

      // 旧版可能先自动创建普通页签、再恢复固定页签；固定实例必须留下。
      const existing = [...plugin.tabHosts].find((host) => host !== tab && host.element.isConnected);
      if (existing) {
        const replaceExisting = shouldReplaceExistingPanel(
          plugin.isPinnedTab(existing),
          plugin.isPinnedTab(tab)
        );
        if (!replaceExisting) {
          // 两个普通实例通常来自连续点击，仍复用先打开者并给出聚焦反馈。
          if (!plugin.isPinnedTab(existing) && !plugin.isPinnedTab(tab)) {
            plugin.activateTab(existing);
          }
          plugin.scheduleDuplicateClose(tab);
          return;
        }
        plugin.scheduleDuplicateClose(existing);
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
    const tabCallbacks = {
      init(this: FinderTabHost) {
        mountTab(this);
      },
      // 思源停用再启用插件时会保留已打开的自定义页签；主动重挂载，避免旧实例残留。
      update(this: FinderTabHost) {
        mountTab(this);
      },
      destroy(this: FinderTabHost) {
        const host = this;
        plugin.tabHosts.delete(host);
        const app = host.finderApp;
        if (app) plugin.apps.delete(app);
        app?.destroy();
      }
    };
    this.addTab({ type: TAB_TYPE, ...tabCallbacks });
    // 新版热重载会保留 Custom 模型及其旧回调；接管原页签，避免继续使用旧插件实例。
    for (const tab of this.openedPanelTabs()) {
      Object.assign(tab, tabCallbacks);
      mountTab(tab);
    }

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
    this.schedulePersistedDuplicateCleanup();
    if (!this.store.data.settings.autoOpen) return;
    // uiLayout 比自定义页签 init 更早可用：只要布局中已有访达，就交给思源恢复。
    if (this.persistedPanelExists()) return;
    this.startupOpenTimer = window.setTimeout(() => {
      this.startupOpenTimer = 0;
      if (!this.knownPanelTabs().length && !this.persistedPanelExists()) this.openPanel();
    }, 0);
  }

  onunload(): void {
    this.eventBus.off("ws-main", this.scheduleRefresh);
    window.clearTimeout(this.refreshDebounce);
    window.clearTimeout(this.startupOpenTimer);
    window.clearTimeout(this.panelOpenTimer);
    this.duplicateCloseTimers.forEach((timer) => window.clearTimeout(timer));
    this.duplicateCloseTimers.clear();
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
      if (tab.type === TAB_TYPE || tab.type === this.name + TAB_TYPE) tabs.add(tab as FinderTabHost);
    });
    return [...tabs];
  }

  private openedPanelTabs(): FinderTabHost[] {
    return this.knownPanelTabs().filter(
      (tab) => tab.element?.isConnected && tab.tab?.headElement?.isConnected
    ).sort((left, right) => Number(this.isPinnedTab(right)) - Number(this.isPinnedTab(left)));
  }

  private isPinnedTab(tab: FinderTabHost): boolean {
    return tab.tab.headElement.classList.contains("item--pin");
  }

  private persistedPanelExists(): boolean {
    return this.persistedPanelState().count > 0;
  }

  private persistedPanelState(): { count: number; pinnedCount: number } {
    const siyuanWindow = window as typeof window & {
      siyuan?: { config?: { uiLayout?: { layout?: unknown } } };
    };
    return customTabLayoutState(
      siyuanWindow.siyuan?.config?.uiLayout?.layout,
      this.name + TAB_TYPE
    );
  }

  private cancelStartupOpen(): void {
    window.clearTimeout(this.startupOpenTimer);
    this.startupOpenTimer = 0;
  }

  /** init/update 回调结束后再关闭，避免思源仍在恢复模型时 close 被忽略。 */
  private scheduleDuplicateClose(tab: FinderTabHost): void {
    const timer = window.setTimeout(() => {
      this.duplicateCloseTimers.delete(timer);
      const closeButton = tab.tab.headElement.querySelector<HTMLElement>(".item__close");
      if (closeButton) closeButton.click();
      else tab.tab.close();
    }, 250);
    this.duplicateCloseTimers.add(timer);
  }

  /**
   * 惰性恢复的固定页签可能尚无 Custom 模型，但页签头已在 DOM 中。
   * 直接按 data-initdata 识别并点击普通副本的关闭按钮，清理旧版遗留布局。
   */
  private schedulePersistedDuplicateCleanup(): void {
    const timer = window.setTimeout(() => {
      this.duplicateCloseTimers.delete(timer);
      const modelType = this.name + TAB_TYPE;
      const headers = [...document.querySelectorAll<HTMLElement>(
        '[data-type="tab-header"][data-initdata]'
      )].filter((header) => {
        try {
          return JSON.parse(header.dataset.initdata || "{}").customModelType === modelType;
        } catch {
          return false;
        }
      });
      if (headers.length < 2 || !headers.some((header) => header.classList.contains("item--pin"))) {
        return;
      }
      headers
        .filter((header) => !header.classList.contains("item--pin"))
        .forEach((header) => header.querySelector<HTMLElement>(".item__close")?.click());
    }, 500);
    this.duplicateCloseTimers.add(timer);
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
    // 页签可能已经写入布局、但尚未创建 Custom 模型；此时等待恢复，绝不另开。
    if (this.persistedPanelExists()) return;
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
