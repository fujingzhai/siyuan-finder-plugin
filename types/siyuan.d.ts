declare module "siyuan" {
  export interface App {}

  export interface IWebSocketData {
    cmd?: string;
    callback?: string;
    data?: unknown;
    msg: string;
    code: number;
    sid?: string;
    context?: unknown;
  }

  export class EventBus {
    on(type: "ws-main", listener: (event: CustomEvent<IWebSocketData>) => unknown): void;
    off(type: "ws-main", listener: (event: CustomEvent<IWebSocketData>) => unknown): void;
  }

  export class Plugin {
    app: App;
    name: string;
    eventBus: EventBus;
    addIcons(svg: string): void;
    addTab(options: {
      type: string;
      init(this: { element: HTMLElement }): void;
      update?(this: { element: HTMLElement }): void;
      destroy(this: { element: HTMLElement }): void;
    }): void;
    addTopBar(options: {
      icon: string;
      title: string;
      position: "left" | "right";
      callback: () => void;
    }): HTMLElement;
    addCommand(options: { langKey: string; hotkey: string; callback: () => void }): void;
    getOpenedTab(): Record<string, Custom[]>;
    loadData(storageName: string): Promise<unknown>;
    saveData(storageName: string, content: unknown): Promise<IWebSocketData>;
  }

  export interface Custom {
    element: HTMLElement;
    type: string;
    tab: {
      headElement: HTMLElement;
      parent: {
        switchTab(target: HTMLElement): void;
      };
      close(): void;
    };
  }

  export interface IMenuItemOption {
    icon?: string;
    checked?: boolean;
    label: string;
    click?: () => void;
    submenu?: IMenuItemOption[];
  }

  export class Menu {
    addItem(options: IMenuItemOption): void;
    addSeparator(): void;
    open(options: { x: number; y: number; isLeft?: boolean }): void;
  }

  export interface IProtyleOptions {
    blockId: string;
    action?: string[];
    mode?: "wysiwyg" | "preview";
    render?: {
      background?: boolean;
      title?: boolean;
      gutter?: boolean;
      scroll?: boolean;
      breadcrumb?: boolean;
      breadcrumbDocName?: boolean;
    };
    after?: (protyle: Protyle) => void;
  }

  export class Protyle {
    protyle: { disabled: boolean };
    constructor(app: App, element: HTMLElement, options?: IProtyleOptions);
    destroy(): void;
  }

  export class Dialog {
    element: HTMLElement;
    constructor(options: {
      title: string;
      width: string;
      content: string;
      destroyCallback?: () => void;
    });
    destroy(): void;
  }

  export interface IPosition {
    x: number;
    y: number;
    w?: number;
    h?: number;
    isLeft?: boolean;
  }

  /** 思源原生 emoji/图标选择面板 */
  export function openEmoji(options: {
    position: IPosition;
    selectedCB?: (emoji: string) => void;
    dynamicIconURL?: string;
    hideDynamicIcon?: boolean;
    hideCustomIcon?: boolean;
  }): void;

  export function confirm(title: string, text: string, confirmCallback: () => void): void;
  export function showMessage(
    text: string,
    timeout?: number,
    type?: "info" | "error"
  ): void;
  export function fetchPost(
    url: string,
    data: Record<string, unknown>,
    callback: (response: IWebSocketData) => void
  ): void;
  export function openTab(options: {
    app: App;
    doc?: { id: string };
    custom?: { icon: string; title: string; id: string };
  }): void;
}
