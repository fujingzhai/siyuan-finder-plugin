import { App, Menu, Protyle, confirm, openEmoji } from "siyuan";
import { showMessage } from "siyuan";
import * as api from "./api";
import type { Store } from "./store";
import type { DocItem, FinderTag, HeadingItem, NotebookInfo, SortBy, SortPref } from "./types";
import { NOTEBOOKS_KEY, NOTEBOOK_SORTS, ROOT_DOCS_KEY, SORT_ICONS, SORT_LABELS } from "./types";
import { docIconHTML, escapeHTML, fmtTime, iconHTML, notebookIconHTML, sortItems, sortNotebooks } from "./render";
import { reconcileNativeTreeIcons, syncNativeTreeIcon } from "./native-tree";
import { destroyLocalGraph, drawLocalGraph } from "./graph";
import { assignTagsDialog, editTagDialog, openSettingsDialog, pickMoveTarget, TAG_COLORS, textPrompt } from "./dialogs";
import {
  DEFAULT_SLIDE_RATIO,
  clampScrollablePreviewWidth,
  defaultHeadingPaneWidth,
  expandedLevelForChain,
  headingAncestorIds,
  headingSectionBounds,
  headingTreeDepths,
  itemClickAction,
  isEdgeJumpShortcut,
  isInfoShortcut,
  isOpenShortcut,
  isSearchShortcut,
  isSettingsShortcut,
  isSlideDoubleClick,
  isTagShortcut,
  moveIdToEnd,
  nextExpandedColumnLevel,
  nextTreeOpenKeys,
  previewLoadDelay,
  previewFontScale,
  resizePair,
  selectionRevealSelector,
  shouldShowInlineChildren,
  slideColumnLevels,
  slideEntryIndex,
  slideRatioFromWidths,
  toggleTreeOpenKeys,
  treePathKeys,
  treeRowKey,
  validateDocTitle,
  visibleHeadingIndices,
  vimArrowKey
} from "./helpers";
import type { ColumnMode } from "./helpers";

/** 一个文档列（或第二栏分区）的父级上下文 */
interface ColumnCtx {
  /** 排序偏好的持久化 key：笔记本 id（第一层）或父文档 id */
  key: string;
  box: string;
  /** null 表示父级是笔记本根 */
  parentDoc: DocItem | null;
  title: string;
  /** 标签结果是虚拟目录，不允许拖动排序或新建“同级文档”。 */
  virtual?: "tag";
}

/** 拖拽载荷：文档（移动/排序）或笔记本（自定义排序） */
type DragPayload =
  | { kind: "doc"; item: DocItem; fromKey: string }
  | { kind: "notebook"; nb: NotebookInfo };

const SORT_ORDER: SortBy[] = [
  "doctree", "nameAsc", "nameDesc", "updatedDesc", "updatedAsc", "createdDesc", "createdAsc", "custom"
];

const TAGS_KEY = "__document_tags__";
const TAG_SORTS: SortBy[] = ["nameAsc", "nameDesc"];
const TAG_DOC_SORTS: SortBy[] = [
  "nameAsc", "nameDesc", "updatedDesc", "updatedAsc", "createdDesc", "createdAsc"
];

const ROOT_GRID_SCROLL_KEY = "__root_grid__";

/** 树形模式每深一层的缩进；栏宽按同一步长右移，标题可用宽度保持不变。 */
const TREE_INDENT = 16;
const TREE_BASE_WIDTH = 260;

/** Yazi 模式按位置而非内容定宽：无论哪一层滑进来，三栏与预览都按同一组比例分配。 */
const SLIDE_ROLES = ["parent", "current", "child"] as const;

export class FinderApp {
  private app: App;
  private store: Store;
  private root: HTMLElement;

  private notebooks: NotebookInfo[] = [];
  private boxDocEnabled = false;
  /** 笔记本文档是文档链的虚拟父级，不能混入普通文档的移动、删除和物理路径逻辑。 */
  private notebookDocs = new Map<string, DocItem>();
  /** 各笔记本的一级文档数；第一栏始终显示，不依赖当前选中状态。 */
  private rootCounts = new Map<string, number>();
  /** 已加载的笔记本一级文档；访达模式只保留当前笔记本，常驻模式加载全部。 */
  private rootLists = new Map<string, DocItem[]>();
  /** 当前定位的笔记本；只影响高亮与第二栏底部工具条的作用对象 */
  private activeNotebook: string | null = null;
  /** 文档选中链：chain[0] 是第二栏选中的文档，链尾是预览面板的对象 */
  private chain: DocItem[] = [];
  /** childLists[i] = chain[i] 的子文档 */
  private childLists: DocItem[][] = [];
  /** 已加载的文档标题大纲；仅在用户开启标题栏时读取。 */
  private headingLists = new Map<string, HeadingItem[]>();
  private selectedHeadingId: string | null = null;
  /** 标题树只在单栏内折叠，不把多级标题拆成更多栏。 */
  private collapsedHeadings = new Set<string>();

  /** 普通文档树与插件标签虚拟根目录。 */
  private navigationSource: "tree" | "tags" = "tree";
  private activeTagId: string | null = null;
  /** 显示笔记本内带有原生文档标签的文档，以及由它们聚合出的标签。 */
  private taggedDocs: DocItem[] = [];
  private documentTags: FinderTag[] = [];
  private docTagsById = new Map<string, string[]>();
  private tagDocs: DocItem[] = [];
  /** 标签结果中首篇文档的真实祖先链，只用于面包屑，不改变虚拟栏位结构。 */
  private tagBaseTrail: DocItem[] = [];
  private tagLoadSeq = 0;

  private searchOpen = false;
  private searchQuery = "";
  private searchCaret: number | null = null;
  private searchResults: DocItem[] = [];
  private searchLoading = false;
  private searchTimer = 0;
  private searchSeq = 0;

  private dragging: DragPayload | null = null;
  /** 栏位重绘或暂时隐藏后，仍保留各自的纵向滚动位置。 */
  private columnScrollTops = new Map<string, number>();
  /** 树形模式中展开的行（键为从根列表起的 id 路径）。 */
  private treeOpen = new Set<string>();
  /** 读取过的子文档，键为父文档 id；树形收起后再展开、三栏进出层级时都可立即显示。 */
  private treeChildren = new Map<string, DocItem[]>();
  /** Yazi 模式中每个父级上次停留的子项，键为笔记本 id、标签键或父文档 id。 */
  private slideCursor = new Map<string, string>();
  /** Yazi 模式点击引起平移后，第二击可能落到滑进来的别的条目上，须仍算作双击。 */
  private slideClick: { at: number; x: number; y: number; open: (() => void) | null } | null = null;
  /** 树形重绘后把被操作的行留在原来的屏幕位置；上方分支收起时尽量以滚动抵消。 */
  private treeScrollAnchor: { key: string; top: number } | null = null;
  /** 展开模式当前已经打开到哪一层主列表；每栏同时预展下一层子文档。 */
  private expandedColumnLevel = 0;
  /** 横向导航模式保留用户位置；只有新增栏位时才自动追到最右侧。 */
  private navigationScrollLeft = 0;
  private navigationPaneCount = 0;
  /** 编辑预览时收到的 ws 更新，离开编辑器后才执行，避免打断光标。 */
  private softRefreshPending = false;
  private softRefreshTimer = 0;
  /** 原生文档树可能晚于固定访达页签挂载；启动时短暂重试，随后全部释放。 */
  private nativeTreeReconcileTimers: number[] = [];
  private nativeTreeReconcileScheduled = false;
  /** 就地重命名期间禁止后台刷新替换正在编辑的列表节点。 */
  private inlineRenaming = false;
  private destroyed = false;
  private loadSeq = 0;
  private selectionSeq = 0;
  /** 跨列表重绘保留首击，用于不延迟单击的同时识别双击打开。 */
  private lastItemClick: { id: string; at: number } | null = null;
  private previewSeq = 0;
  private previewTimer = 0;
  private protyle: Protyle | null = null;
  private pendingProtyle: Protyle | null = null;
  private previewPanel: HTMLElement | null = null;
  private previewMainEl: HTMLElement | null = null;
  private previewHeadingHost: HTMLElement | null = null;
  private previewHeadingResizeObserver: ResizeObserver | null = null;
  private previewDocHost: HTMLElement | null = null;
  private previewFontResizeObserver: ResizeObserver | null = null;
  private previewInfoEl: HTMLElement | null = null;
  private previewInfoToggle: HTMLButtonElement | null = null;
  private previewInfoResizeObserver: ResizeObserver | null = null;
  private previewInfoResizeFrame = 0;
  private previewInfoAnimationTimer = 0;
  private previewDocId: string | null = null;
  private previewDocMtime = 0;
  private previewDocSubFileCount = 0;
  private previewHeadingId: string | null = null;
  private previewScopeObserver: MutationObserver | null = null;
  private previewScopeFrame = 0;
  private resizeCleanup: (() => void) | null = null;
  /** 分栏拖拽期间冻结布局并延后 ws 软刷新，避免节点被替换后宽度弹回。 */
  private widthResizing = false;

  constructor(root: HTMLElement, opts: { app: App; store: Store }) {
    this.root = root;
    this.app = opts.app;
    this.store = opts.store;
  }

  mount(): void {
    this.root.classList.add("zj");
    // 面板可聚焦：点击面板后即可用方向键导航（↑↓同栏移动，←→跨层级）
    this.root.tabIndex = 0;
    this.root.addEventListener("pointerdown", this.focusPanel);
    this.root.addEventListener("focusout", this.onFocusOut);
    this.root.addEventListener("click", this.onSlideClickCapture, true);
    document.addEventListener("keydown", this.onPanelShortcutKeyDown, true);
    document.addEventListener("pointerdown", this.onDocumentPointerDown, true);
    this.root.innerHTML = `<div class="zj-loading">加载中…</div>`;
    // 首次打开时把记住的笔记本/文档带入可视区；后续后台刷新不得干预用户滚动。
    void this.fullRefresh(true);
  }

  destroy(): void {
    this.root.removeEventListener("pointerdown", this.focusPanel);
    this.root.removeEventListener("focusout", this.onFocusOut);
    this.root.removeEventListener("click", this.onSlideClickCapture, true);
    document.removeEventListener("keydown", this.onPanelShortcutKeyDown, true);
    document.removeEventListener("pointerdown", this.onDocumentPointerDown, true);
    this.destroyed = true;
    this.lastItemClick = null;
    this.slideClick = null;
    this.selectionSeq += 1;
    this.previewSeq += 1;
    window.clearTimeout(this.previewTimer);
    window.clearTimeout(this.softRefreshTimer);
    window.clearTimeout(this.searchTimer);
    this.nativeTreeReconcileTimers.forEach((timer) => window.clearTimeout(timer));
    this.nativeTreeReconcileTimers = [];
    this.searchSeq += 1;
    this.tagLoadSeq += 1;
    window.cancelAnimationFrame(this.previewInfoResizeFrame);
    window.clearTimeout(this.previewInfoAnimationTimer);
    this.previewInfoResizeObserver?.disconnect();
    this.previewInfoResizeObserver = null;
    this.previewHeadingResizeObserver?.disconnect();
    this.previewHeadingResizeObserver = null;
    this.previewFontResizeObserver?.disconnect();
    this.previewFontResizeObserver = null;
    this.previewScopeObserver?.disconnect();
    this.previewScopeObserver = null;
    window.cancelAnimationFrame(this.previewScopeFrame);
    this.resizeCleanup?.();
    this.resizeCleanup = null;
    this.widthResizing = false;
    this.destroyGraph();
    this.destroyProtyle();
    this.root.innerHTML = "";
  }

  /** 外部（ws 事件）触发的软刷新：保留选中链与滚动位置。 */
  refreshSoft(): void {
    if (this.destroyed || this.dragging) return;
    if (this.refreshBlocked()) {
      this.softRefreshPending = true;
      return;
    }
    this.softRefreshPending = false;
    void this.fullRefresh();
  }

  /** 正在输入的场景一律推迟整树重绘，否则重建 DOM 会打断输入。 */
  private refreshBlocked(): boolean {
    return this.inlineRenaming || this.widthResizing || this.previewEditorFocused() || this.searchTyping();
  }

  private previewEditorFocused(): boolean {
    const active = document.activeElement;
    return !!active && !!this.previewDocHost?.contains(active);
  }

  private searchTyping(): boolean {
    if (!this.searchOpen) return false;
    const active = document.activeElement;
    return !!active && !!active.closest(".zj-search-popover");
  }

  /** 编辑器失焦后再补一次后台刷新；点击文档导航时会由导航动作主动取消。 */
  private onFocusOut = (): void => {
    if (!this.softRefreshPending) return;
    window.clearTimeout(this.softRefreshTimer);
    this.softRefreshTimer = window.setTimeout(() => {
      if (!this.softRefreshPending || this.destroyed || this.refreshBlocked()) return;
      this.softRefreshPending = false;
      void this.fullRefresh();
    }, 180);
  };

  private cancelPendingSoftRefresh(): void {
    this.softRefreshPending = false;
    window.clearTimeout(this.softRefreshTimer);
  }

  private destroyProtyle(): void {
    try {
      this.pendingProtyle?.destroy();
    } catch {
      // 预览器可能已随 DOM 一起被回收
    }
    this.pendingProtyle = null;
    try {
      this.protyle?.destroy();
    } catch {
      // 同上
    }
    this.protyle = null;
  }

  private destroyGraph(): void {
    const canvas = this.previewInfoEl?.querySelector<HTMLCanvasElement>(".zj-graph");
    if (canvas) destroyLocalGraph(canvas);
  }

  /** 正文以思源编辑器字号为基准；自动模式再按当前正文可用宽度平滑收束。 */
  private updatePreviewFontScale(): void {
    if (!this.previewDocHost) return;
    const scale = previewFontScale(
      this.previewDocHost.getBoundingClientRect().width,
      this.store.data.settings.previewFontScale
    );
    this.previewDocHost.style.setProperty("--zj-preview-font-scale", `${scale}%`);
    this.previewDocHost.dataset.fontScale = String(scale);
  }

  // ---------- 数据加载 ----------

  private shownNotebooks(): NotebookInfo[] {
    const picked = this.store.data.settings.notebooks;
    if (!picked.length) return this.notebooks;
    return this.notebooks.filter((nb) => picked.includes(nb.id));
  }

  private finderMode(): boolean {
    return this.store.data.settings.rootMode === "finder";
  }

  private columnMode(): ColumnMode {
    return this.store.data.settings.columnMode;
  }

  private treeMode(): boolean {
    return this.columnMode() === "tree";
  }

  private slideMode(): boolean {
    return this.columnMode() === "slide";
  }

  /** 树形与 Yazi 模式只读当前笔记本的一级文档；展开模式另看常驻设置。 */
  private singleNotebookRoots(): boolean {
    return this.finderMode() || this.columnMode() !== "all";
  }

  /** -1 表示根文档仍缩进显示在笔记本栏中；只有仅常驻笔记本的展开模式使用这一层。 */
  private minimumDocumentLevel(): number {
    return this.boxDocEnabled && this.navigationSource === "tree"
      && this.columnMode() === "all" && this.finderMode() ? -1 : 0;
  }

  private currentDocument(): DocItem | undefined {
    return this.chain.at(-1) || (this.navigationSource === "tree" && this.boxDocEnabled
      ? this.notebookDocs.get(this.activeNotebook || "") : undefined);
  }

  private colorForTag(name: string): string {
    const stored = this.store.tagColor(name);
    if (stored) return stored;
    let hash = 0;
    for (const char of name) hash = ((hash * 31) + char.codePointAt(0)!) >>> 0;
    return TAG_COLORS[hash % TAG_COLORS.length];
  }

  private rebuildDocumentTagIndex(docs: DocItem[]): void {
    this.taggedDocs = docs;
    this.docTagsById = new Map(docs.map((doc) => [doc.id, doc.tags]));
    const names = [...new Set([
      ...docs.flatMap((doc) => doc.tags),
      ...this.store.data.pendingTags
    ])]
      .sort((a, b) => a.localeCompare(b, "zh", { numeric: true }));
    this.documentTags = names.map((name, sort) => ({
      id: name,
      name,
      color: this.colorForTag(name),
      sort
    }));
  }

  private tagsForDoc(doc: DocItem): string[] {
    return this.docTagsById.get(doc.id) || doc.tags || [];
  }

  private docsForTag(name: string): DocItem[] {
    return this.taggedDocs.filter((doc) => doc.tags.includes(name));
  }

  /** 点击面板空白或列表后让单键快捷键立即可用；正文和表单继续保留自己的输入焦点。 */
  private focusPanel = (event: PointerEvent): void => {
    const target = event.target as HTMLElement;
    if (!target.closest(".zj-item, .zj-nbcell")) this.lastItemClick = null;
    if (!target.closest("input, textarea, select, [contenteditable=true]")) {
      this.root.focus({ preventScroll: true });
    }
  };

  private async fullRefresh(revealSelection = false): Promise<void> {
    const seq = ++this.loadSeq;
    // 正在读取子文档时若发生全量刷新，让旧请求失效，避免旧结果覆盖新界面。
    this.selectionSeq += 1;
    try {
      const [notebookState, rootCounts] = await Promise.all([
        api.getNotebookState(),
        api.countRootDocsByNotebook()
      ]);
      if (seq !== this.loadSeq || this.destroyed) return;
      const changedBoxDoc = this.boxDocEnabled !== notebookState.boxDocEnabled;
      this.boxDocEnabled = notebookState.boxDocEnabled;
      this.notebooks = notebookState.notebooks;
      if (changedBoxDoc) {
        this.expandedColumnLevel = expandedLevelForChain(
          this.chain.length,
          !!this.chain.at(-1)?.subFileCount,
          this.minimumDocumentLevel()
        );
      }
      this.rootCounts = rootCounts;
      const shown = this.shownNotebooks();

      if (!shown.some((nb) => nb.id === this.activeNotebook)) {
        const remembered = this.store.data.state.lastNotebook;
        this.activeNotebook = shown.some((nb) => nb.id === remembered)
          ? remembered!
          : (shown[0]?.id ?? null);
      }

      // 常驻一级笔记模式需要全部根列表；访达与树形模式只读当前笔记本，避免十几个笔记本时无谓加载。
      const loadTargets = this.singleNotebookRoots()
        ? shown.filter((nb) => nb.id === this.activeNotebook)
        : shown;
      const [lists, taggedDocs, notebookDocs] = await Promise.all([
        Promise.all(loadTargets.map((nb) => api.listDocs(nb.id, "/"))),
        api.listTaggedDocs(shown.map((nb) => nb.id), this.boxDocEnabled),
        this.boxDocEnabled ? api.getDocsByIds(shown.map((nb) => nb.id)) : Promise.resolve<DocItem[]>([])
      ]);
      if (seq !== this.loadSeq || this.destroyed) return;
      this.rootLists = new Map(loadTargets.map((nb, i) => [nb.id, lists[i]]));
      this.notebookDocs = new Map(notebookDocs.map((doc) => {
        const nb = shown.find((item) => item.id === doc.id)!;
        return [doc.id, { ...doc, title: nb.name, icon: nb.icon, subFileCount: rootCounts.get(nb.id) || 0 }];
      }));
      this.rebuildDocumentTagIndex(taggedDocs);
      this.reconcileNativeTree();
      this.scheduleStartupNativeTreeReconcile();

      if (this.navigationSource === "tags") {
        if (this.activeTagId && !this.documentTags.some((tag) => tag.id === this.activeTagId)) {
          this.activeTagId = null;
        }
        this.tagDocs = this.activeTagId ? this.docsForTag(this.activeTagId) : [];
      }

      // 选中链必须属于当前笔记本；切换笔记本后从第二栏重新开始。
      const previousChain = this.navigationSource === "tags"
        ? (this.tagDocs.some((doc) => doc.id === this.chain[0]?.id) ? this.chain : [])
        : (this.chain[0]?.box === this.activeNotebook ? this.chain : []);

      // 重新解析文档选中链：某级消失则从该级截断
      const newChain: DocItem[] = [];
      const newChildLists: DocItem[][] = [];
      for (let i = 0; i < previousChain.length; i++) {
        const prevSel = previousChain[i];
        const pool = i === 0
          ? (this.navigationSource === "tags"
            ? this.tagDocs
            : (this.activeNotebook ? this.rootLists.get(this.activeNotebook) || [] : []))
          : newChildLists[i - 1];
        const hit = pool.find((d) => d.id === prevSel.id);
        if (!hit) break;
        newChain.push(hit);
        if (hit.subFileCount > 0) {
          const children = await api.listDocs(hit.box, hit.path);
          if (seq !== this.loadSeq || this.destroyed) return;
          newChildLists.push(children);
          this.treeChildren.set(hit.id, children);
        } else {
          break;
        }
      }
      this.chain = newChain.slice(0, newChildLists.length + 1);
      this.childLists = newChildLists;
      if (this.navigationSource === "tags" && this.chain[0]) {
        this.tagBaseTrail = await api.getDocTrail(this.chain[0]).catch(() => [this.chain[0]]);
        if (seq !== this.loadSeq || this.destroyed) return;
      } else if (this.navigationSource === "tags") {
        this.tagBaseTrail = [];
      }
      this.expandedColumnLevel = Math.min(
        Math.max(this.minimumDocumentLevel(), this.expandedColumnLevel),
        Math.max(this.minimumDocumentLevel(), this.chain.length - 1)
      );
      if (this.treeMode() && !(await this.reloadTreeBranches(seq))) return;
      const tail = this.currentDocument();
      if (tail && this.wantsHeadings(tail)) {
        const headings = await api.listHeadings(tail.id).catch(() => []);
        if (seq !== this.loadSeq || this.destroyed) return;
        this.headingLists.set(tail.id, headings);
        if (!headings.some((heading) => heading.id === this.selectedHeadingId)) {
          this.selectedHeadingId = null;
        }
      } else {
        this.selectedHeadingId = null;
      }
      this.render(revealSelection);
    } catch (err) {
      if (seq !== this.loadSeq || this.destroyed) return;
      this.root.innerHTML = `<div class="zj-loading">加载失败：${escapeHTML((err as Error).message)}</div>`;
    }
  }

  /**
   * 树形模式的后台刷新：沿仍然存在的展开行逐层重读子文档，消失的分支随之收起。
   * 返回 false 表示期间已有更新的加载请求，调用方应放弃本次结果。
   */
  private async reloadTreeBranches(seq: number): Promise<boolean> {
    const loaded = new Map<string, DocItem[]>();
    this.chain.forEach((doc, index) => {
      if (this.childLists[index]) loaded.set(doc.id, this.childLists[index]);
    });
    // 以开始时的展开状态为准逐层核对；读取期间用户新展开或收起的行不受本次结果影响。
    const snapshot = new Set(this.treeOpen);
    const reached = new Set<string>();
    let frontier = this.treeRootItems()
      .map((doc) => ({ key: treeRowKey([doc.id]), doc }))
      .filter(({ key, doc }) => doc.subFileCount > 0 && snapshot.has(key));
    while (frontier.length) {
      const pending = [...new Map(frontier
        .filter(({ doc }) => !loaded.has(doc.id))
        .map(({ doc }) => [doc.id, doc])).values()];
      const lists = await Promise.all(pending.map((doc) => api.listDocs(doc.box, doc.path).catch(() => [])));
      if (seq !== this.loadSeq || this.destroyed) return false;
      pending.forEach((doc, index) => loaded.set(doc.id, lists[index]));
      const next: Array<{ key: string; doc: DocItem }> = [];
      for (const { key, doc } of frontier) {
        reached.add(key);
        for (const child of loaded.get(doc.id) || []) {
          const childKey = `${key}/${child.id}`;
          if (child.subFileCount > 0 && snapshot.has(childKey)) next.push({ key: childKey, doc: child });
        }
      }
      frontier = next;
    }
    // 只核对当前根列表下的分支；其他笔记本或标签下的展开状态（关闭自动收起时）留待回去时再用。
    const rootIds = new Set(this.treeRootItems().map((doc) => doc.id));
    const vanished = new Set([...snapshot].filter((key) => rootIds.has(key.split("/")[0]) && !reached.has(key)));
    this.treeOpen = new Set([...this.treeOpen].filter((key) => !vanished.has(key)));
    loaded.forEach((children, id) => this.treeChildren.set(id, children));
    return true;
  }

  /** 树形栏的根列表：当前笔记本的一级文档，或当前标签下的文档。 */
  private treeRootItems(): DocItem[] {
    if (this.navigationSource === "tags") return this.activeTagId ? this.tagDocs : [];
    return this.activeNotebook ? this.rootLists.get(this.activeNotebook) || [] : [];
  }

  private reconcileNativeTree(): void {
    const docs = [
      ...[...this.rootLists.values()].flat(),
      ...this.taggedDocs,
      ...this.chain,
      ...this.childLists.flat(),
      ...[...this.treeChildren.values()].flat()
    ];
    reconcileNativeTreeIcons(this.notebooks, docs.filter((doc) => doc.id !== doc.box));
  }

  private scheduleStartupNativeTreeReconcile(): void {
    if (this.nativeTreeReconcileScheduled) return;
    this.nativeTreeReconcileScheduled = true;
    for (const delay of [250, 1000, 2500]) {
      const timer = window.setTimeout(() => {
        if (!this.destroyed) this.reconcileNativeTree();
        this.nativeTreeReconcileTimers = this.nativeTreeReconcileTimers.filter((item) => item !== timer);
      }, delay);
      this.nativeTreeReconcileTimers.push(timer);
    }
  }

  // ---------- 渲染 ----------

  private render(revealSelection = false): void {
    if (this.destroyed) return;
    this.root.classList.toggle("zj--headings-enabled", this.store.data.settings.showHeadings);
    this.applySlideInfoShare();
    this.root.querySelectorAll<HTMLElement>("[data-scroll-key]").forEach((el) => {
      this.columnScrollTops.set(el.dataset.scrollKey!, el.scrollTop);
    });
    const oldNavigation = this.root.querySelector<HTMLElement>(".zj-nav-scroll");
    if (oldNavigation) this.navigationScrollLeft = oldNavigation.scrollLeft;
    const previousTreeWidth = Number.parseFloat(this.root.querySelector<HTMLElement>(".zj-tree-col")?.style.width || "");
    this.root.innerHTML = "";
    this.root.appendChild(this.buildToolbar());

    const columns = document.createElement("div");
    columns.className = "zj-columns";
    const mode = this.columnMode();
    const navigationPanes: HTMLElement[] = [];
    if (mode === "slide") {
      navigationPanes.push(...this.buildSlideColumns());
    } else if (this.navigationSource === "tags") {
      navigationPanes.push(this.buildTagColumn());
      if (this.activeTagId) {
        if (mode === "tree") {
          navigationPanes.push(this.buildTreeDocsColumn());
        } else {
          navigationPanes.push(this.buildExpandDocsColumn(0));
          for (let level = 1; level <= this.expandedColumnLevel; level++) {
            const column = this.buildExpandDocsColumn(level);
            if (column) navigationPanes.push(column);
          }
        }
      }
    } else if (mode === "tree") {
      navigationPanes.push(this.buildNotebookColumn());
      navigationPanes.push(this.buildTreeDocsColumn());
    } else if (this.finderMode()) {
      navigationPanes.push(this.buildNotebookColumn());
      if (this.expandedColumnLevel >= 0) navigationPanes.push(this.buildExpandDocsColumn(0));
      for (let level = 1; level <= this.expandedColumnLevel; level++) {
        const column = this.buildExpandDocsColumn(level);
        if (column) navigationPanes.push(column);
      }
    } else {
      navigationPanes.push(this.buildRootGrid());
      for (let level = 1; level <= this.expandedColumnLevel; level++) {
        const column = this.buildExpandDocsColumn(level);
        if (column) navigationPanes.push(column);
      }
    }
    // 思源的父文档本身也有正文（不同于访达的文件夹），因此选中即预览，不分叶子与否
    const tail = this.currentDocument();
    // Yazi 模式没有可预览的文档时也保留空白预览，版面不因层级变化而增减栏位。
    if (tail || mode === "slide") {
      // 预览面板跨渲染常驻复用：只是把同一个节点重新挂回来，内容不动
      const preview = this.ensurePreviewPanel();
      // 预览节点跨模式复用：离开 Yazi 模式时清掉按比例设置的 flex，宽度随后由各模式重新绑定。
      if (mode !== "slide") preview.style.removeProperty("flex");
      if (tail) {
        // Yazi 模式的叶子文档已在第三栏显示大纲，预览内不再重复。
        const headings = this.store.data.settings.showHeadings && !this.slideDocPanel()
          ? (this.headingLists.get(tail.id) || [])
          : [];
        this.configurePreviewHeadings(tail, headings);
        this.updatePreview(tail, this.currentHeading());
      } else {
        this.resetPreview();
      }
      if (mode === "all" && !this.store.data.settings.fitAllColumns) {
        this.buildScrollableColumns(columns, navigationPanes, preview, revealSelection);
      } else {
        navigationPanes.forEach((pane) => columns.appendChild(pane));
        columns.appendChild(preview);
        this.bindColumnWidths(columns);
        this.navigationPaneCount = navigationPanes.length;
      }
    } else {
      this.resetPreview();
      navigationPanes.forEach((pane) => columns.appendChild(pane));
      this.bindColumnWidths(columns);
      this.navigationPaneCount = navigationPanes.length;
    }
    this.root.appendChild(columns);
    this.placePreviewInfo();
    const treeColumn = columns.querySelector<HTMLElement>(".zj-tree-col");
    if (treeColumn) this.glideTreeWidth(treeColumn, previousTreeWidth);

    this.root.querySelectorAll<HTMLElement>("[data-scroll-key]").forEach((el) => {
      const st = this.columnScrollTops.get(el.dataset.scrollKey!);
      if (st !== undefined) el.scrollTop = st;
    });
    this.applyTreeScrollAnchor();
    // 仅首次打开和方向键导航需要主动追随选中项。后台 ws 刷新必须尊重刚恢复的 scrollTop，
    // 否则长列表滚离当前选中项后，会被这里的 scrollIntoView 强行拉回顶部。
    const revealSelector = selectionRevealSelector(
      revealSelection,
      this.chain[this.chain.length - 1]?.id,
      this.activeNotebook || undefined
    );
    // 树形中同一文档可能在标签结果的不同分支各出现一次，按行键定位到当前路径上的那一行。
    const treeTarget = revealSelection && this.chain.length
      ? this.treeRowElement(treeRowKey(this.chain.map((doc) => doc.id)))
      : null;
    if (treeTarget) {
      treeTarget.scrollIntoView({ block: "nearest", inline: "nearest" });
    } else if (revealSelector) {
      this.root.querySelector(revealSelector)?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
    if (revealSelection && this.selectedHeadingId) {
      this.root.querySelector(`[data-heading-id="${this.selectedHeadingId}"]`)
        ?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
    // Yazi 模式平移后，左栏的来处同样要在视野内；它可能是首次出现、尚无滚动记忆的列表。
    if (revealSelection && mode === "slide") {
      this.root.querySelector(".zj-slide-col--parent :is(.zj-item--selected, .zj-nbcell--active, .zj-tag-row--active)")
        ?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }

  /** 横向展开：导航栏保持各自宽度并独立滚动，预览作为固定的右侧面板。 */
  private buildScrollableColumns(
    columns: HTMLElement,
    panes: HTMLElement[],
    preview: HTMLElement,
    revealSelection: boolean
  ): void {
    columns.classList.add("zj-columns--scroll");
    const viewport = document.createElement("div");
    viewport.className = "zj-nav-scroll";
    const track = document.createElement("div");
    track.className = "zj-nav-track";
    panes.forEach((pane) => track.appendChild(pane));
    viewport.appendChild(track);
    columns.appendChild(viewport);
    this.bindColumnWidths(track);
    this.bindScrollablePreviewWidth(columns, viewport, preview);
    columns.appendChild(preview);

    const paneCount = panes.length;
    const shouldFollowNewest = paneCount > this.navigationPaneCount || revealSelection;
    this.navigationPaneCount = paneCount;
    window.requestAnimationFrame(() => {
      if (!viewport.isConnected) return;
      viewport.scrollLeft = shouldFollowNewest ? viewport.scrollWidth : this.navigationScrollLeft;
      this.navigationScrollLeft = viewport.scrollLeft;
    });
  }

  private widthNamespace(): string {
    return `${this.navigationSource}:${this.columnMode()}:${this.store.data.settings.rootMode}`;
  }

  private paneWidthKey(pane: HTMLElement, paneCount: number): string {
    const namespace = this.widthNamespace();
    if (pane.classList.contains("zj-preview")) {
      return `preview:${namespace}:panes${paneCount}`;
    }
    return `nav:${namespace}:${pane.dataset.widthRole || "column"}`;
  }

  private paneMinWidth(pane: HTMLElement): number {
    if (pane.classList.contains("zj-preview")) return this.store.data.settings.showHeadings ? 520 : 320;
    if (pane.classList.contains("zj-root-pair")) return 280;
    if (pane.classList.contains("zj-notebook-col")) return 120;
    return 140;
  }

  private setPaneWidth(pane: HTMLElement, width: number): void {
    pane.style.width = `${Math.round(width)}px`;
    pane.style.flexBasis = `${Math.round(width)}px`;
  }

  /** 树形栏随可见层级加深而增加的宽度；记忆的栏宽不含这一部分。 */
  private paneWidthExtra(pane: HTMLElement): number {
    return Number(pane.dataset.widthExtra || 0);
  }

  /** 层级变化时让分界线平滑移到新位置，预览随之渐变收窄或放宽。 */
  private glideTreeWidth(pane: HTMLElement, previous: number): void {
    const target = Number.parseFloat(pane.style.width);
    if (!Number.isFinite(previous) || !Number.isFinite(target) || Math.abs(previous - target) < 1) return;
    this.setPaneWidth(pane, previous);
    void pane.offsetWidth;
    pane.classList.add("zj-tree-col--gliding");
    this.setPaneWidth(pane, target);
    const done = () => pane.classList.remove("zj-tree-col--gliding");
    pane.addEventListener("transitionend", done, { once: true });
    window.setTimeout(done, 300);
  }

  /** 上一级、当前级、下一级与预览按设置的比例分配面板宽度。 */
  private applySlideRatio(panes: HTMLElement[]): void {
    const ratio = this.store.data.settings.slideRatio;
    panes.forEach((pane, index) => {
      pane.style.removeProperty("width");
      pane.style.removeProperty("flex-grow");
      pane.style.removeProperty("flex-shrink");
      pane.style.flex = `${ratio[index] ?? 1} 1 0px`;
    });
  }

  private beginWidthResize(finish: () => void): void {
    this.resizeCleanup?.();
    this.widthResizing = true;
    this.root.classList.add("zj--resizing");
    this.resizeCleanup = finish;
  }

  private endWidthResize(): void {
    this.root.classList.remove("zj--resizing");
    this.widthResizing = false;
    this.resizeCleanup = null;
    if (this.softRefreshPending) this.onFocusOut();
  }

  /** 每条可见分栏线都可拖动；栏宽按模式、栏位角色和预览层级分别持久化。 */
  private bindColumnWidths(columns: HTMLElement): void {
    const panes = Array.from(columns.children).filter((child): child is HTMLElement =>
      child instanceof HTMLElement && (
        child.classList.contains("zj-col")
        || child.classList.contains("zj-root-pair")
        || child.classList.contains("zj-preview")
      )
    );
    const paneCount = panes.length;
    const slide = this.slideMode() && paneCount === 4;
    panes.forEach((pane) => {
      // 拖拽时会临时锁住全部 flex；无论上一轮如何结束，每次绑定都先恢复各栏自身的布局规则。
      pane.style.removeProperty("flex-grow");
      pane.style.removeProperty("flex-shrink");
      const key = this.paneWidthKey(pane, paneCount);
      pane.dataset.widthKey = key;
      const stored = this.store.columnWidth(key);
      if (slide) {
        // Yazi 模式四栏按比例分配整块面板，不沿用笔记本栏、标签栏各自的宽度，平移时分界线纹丝不动。
        return;
      } else if (pane.classList.contains("zj-tree-col")) {
        this.setPaneWidth(pane, (stored || TREE_BASE_WIDTH) + this.paneWidthExtra(pane));
      } else if (this.columnMode() !== "all" && pane.classList.contains("zj-preview")) {
        // 树形模式由树形栏决定分界，预览只占剩余空间，才能随层级加深逐级收窄。
        // 预览节点跨渲染复用，须清掉展开模式或拖动留下的内联宽度。
        pane.style.removeProperty("width");
        pane.style.removeProperty("flex-basis");
      } else if (stored) {
        this.setPaneWidth(pane, stored);
      }
      if (pane.classList.contains("zj-root-pair")) this.bindRootPairWidth(pane);
    });
    // 须在上面统一清除 flex 之后再按比例设置，否则比例会被清掉。
    if (slide) this.applySlideRatio(panes);

    panes.slice(0, -1).forEach((left, index) => {
      const right = panes[index + 1];
      const handle = document.createElement("div");
      handle.className = "zj-col-resizer";
      handle.title = slide ? "拖动调整栏宽比例；双击恢复默认比例" : "拖动调整栏宽；双击恢复两侧默认";
      left.after(handle);
      handle.addEventListener("pointerdown", (event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.stopPropagation();
        // 锁住当前画面的全部实际栏宽；拖一条线时其余栏不再参与 flex 重算。
        const frozenWidths = panes.map((pane) => pane.getBoundingClientRect().width);
        panes.forEach((pane, paneIndex) => {
          this.setPaneWidth(pane, frozenWidths[paneIndex]);
          pane.style.flexGrow = "0";
          pane.style.flexShrink = "0";
        });
        const startX = event.clientX;
        const leftWidth = frozenWidths[index];
        const rightWidth = frozenWidths[index + 1];
        const move = (moveEvent: PointerEvent) => {
          const [nextLeft, nextRight] = resizePair(
            leftWidth,
            rightWidth,
            moveEvent.clientX - startX,
            this.paneMinWidth(left),
            this.paneMinWidth(right)
          );
          this.setPaneWidth(left, nextLeft);
          this.setPaneWidth(right, nextRight);
        };
        const finish = () => {
          window.removeEventListener("pointermove", move);
          window.removeEventListener("pointerup", finish);
          window.removeEventListener("pointercancel", finish);
          window.removeEventListener("blur", finish);
          if (slide) {
            // 比例是唯一来源：拖动结果折算回比例，设置里看到的就是眼前的宽度。
            this.store.updateSettings({
              slideRatio: slideRatioFromWidths(
                panes.map((pane) => pane.getBoundingClientRect().width),
                this.store.data.settings.slideRatio
              )
            });
            this.applySlideRatio(panes);
            this.endWidthResize();
            return;
          }
          this.store.setColumnWidths(panes.flatMap((pane) => pane.dataset.widthKey
            ? [[
              pane.dataset.widthKey,
              Math.max(this.paneMinWidth(pane), pane.getBoundingClientRect().width - this.paneWidthExtra(pane))
            ] as [string, number]]
            : []));
          // 只在拖动期间冻结宽度。结束后导航栏恢复可收缩，预览栏恢复 flex-grow，吞掉全部剩余空间。
          panes.forEach((pane) => {
            pane.style.removeProperty("flex-grow");
            pane.style.removeProperty("flex-shrink");
          });
          this.endWidthResize();
        };
        this.beginWidthResize(finish);
        window.addEventListener("pointermove", move);
        window.addEventListener("pointerup", finish, { once: true });
        window.addEventListener("pointercancel", finish, { once: true });
        window.addEventListener("blur", finish, { once: true });
      });
      handle.addEventListener("dblclick", (event) => {
        event.preventDefault();
        event.stopPropagation();
        this.resizeCleanup?.();
        if (slide) {
          this.store.updateSettings({ slideRatio: [...DEFAULT_SLIDE_RATIO] });
          this.applySlideRatio(panes);
          return;
        }
        const leftKey = left.dataset.widthKey;
        const rightKey = right.dataset.widthKey;
        if (leftKey) this.store.clearColumnWidth(leftKey);
        if (rightKey) this.store.clearColumnWidth(rightKey);
        this.render();
      });
    });
  }

  /**
   * 横向导航模式下，最右分界线只改变“整个导航区 / 预览区”的比例。
   * 左侧每一栏保持原宽，因此拖宽预览时整条导航轨道向左隐去，而非挤窄倒数第二栏。
   */
  private bindScrollablePreviewWidth(
    columns: HTMLElement,
    navigation: HTMLElement,
    preview: HTMLElement
  ): void {
    const key = `preview:${this.widthNamespace()}:scroll`;
    preview.dataset.widthKey = key;
    const stored = this.store.columnWidth(key);
    if (stored) this.setPaneWidth(preview, stored);

    const fitPreviewWidth = (requested: number): number => {
      const totalWidth = columns.getBoundingClientRect().width;
      const track = navigation.firstElementChild as HTMLElement | null;
      if (!totalWidth || !track) return requested;
      const next = clampScrollablePreviewWidth(
        totalWidth,
        track.scrollWidth,
        requested,
        this.store.data.settings.showHeadings ? 560 : 420
      );
      this.setPaneWidth(preview, next);
      return next;
    };
    window.requestAnimationFrame(() => {
      if (!columns.isConnected) return;
      const totalWidth = columns.getBoundingClientRect().width;
      fitPreviewWidth(stored || Math.min(760, totalWidth * 0.56));
    });

    const handle = document.createElement("div");
    handle.className = "zj-col-resizer zj-preview-resizer";
    handle.title = "拖动调整预览宽度；双击恢复默认";
    columns.appendChild(handle);
    handle.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      const startX = event.clientX;
      const startWidth = preview.getBoundingClientRect().width;
      const startScroll = navigation.scrollLeft;
      const move = (moveEvent: PointerEvent) => {
        const delta = moveEvent.clientX - startX;
        const next = fitPreviewWidth(startWidth - delta);
        // 以导航区右缘为锚：预览变宽时整条导航向左隐去，而不是挤压末栏。
        navigation.scrollLeft = Math.max(0, startScroll + next - startWidth);
      };
      const finish = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", finish);
        window.removeEventListener("pointercancel", finish);
        window.removeEventListener("blur", finish);
        this.navigationScrollLeft = navigation.scrollLeft;
        const width = fitPreviewWidth(preview.getBoundingClientRect().width);
        this.store.setColumnWidth(key, width);
        this.endWidthResize();
      };
      this.beginWidthResize(finish);
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", finish, { once: true });
      window.addEventListener("pointercancel", finish, { once: true });
      window.addEventListener("blur", finish, { once: true });
    });
    handle.addEventListener("dblclick", (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.resizeCleanup?.();
      this.store.clearColumnWidth(key);
      const totalWidth = columns.getBoundingClientRect().width;
      fitPreviewWidth(Math.min(760, totalWidth * 0.56));
    });
  }

  /** “笔记本与一级笔记常驻”共用一个网格容器，内部的分栏线也独立可调。 */
  private bindRootPairWidth(pair: HTMLElement): void {
    const namespace = this.widthNamespace();
    const notebookKey = `nav:${namespace}:root-pair-notebooks`;
    const docsKey = `nav:${namespace}:root-pair-docs`;
    const notebook = this.store.columnWidth(notebookKey) || 184;
    const docs = this.store.columnWidth(docsKey) || 280;
    const apply = (left: number, right: number) => {
      const total = left + right;
      pair.style.setProperty("--zj-notebook-width", `${(left / total) * 100}%`);
      pair.style.setProperty("--zj-root-width", `${(right / total) * 100}%`);
    };
    apply(notebook, docs);
    const handle = document.createElement("div");
    handle.className = "zj-root-pair-resizer";
    handle.title = "拖动调整栏宽；双击恢复默认";
    pair.appendChild(handle);
    handle.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      const rect = pair.getBoundingClientRect();
      const ratio = Number.parseFloat(getComputedStyle(pair).getPropertyValue("--zj-notebook-width")) / 100;
      const startLeft = rect.width * ratio;
      const startRight = rect.width - startLeft;
      const startX = event.clientX;
      const move = (moveEvent: PointerEvent) => {
        const widths = resizePair(startLeft, startRight, moveEvent.clientX - startX, 110, 140);
        apply(widths[0], widths[1]);
      };
      const finish = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", finish);
        window.removeEventListener("pointercancel", finish);
        window.removeEventListener("blur", finish);
        const nextRatio = Number.parseFloat(getComputedStyle(pair).getPropertyValue("--zj-notebook-width")) / 100;
        const width = pair.getBoundingClientRect().width;
        this.store.setColumnWidths([
          [notebookKey, width * nextRatio],
          [docsKey, width * (1 - nextRatio)]
        ]);
        this.endWidthResize();
      };
      this.beginWidthResize(finish);
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", finish, { once: true });
      window.addEventListener("pointercancel", finish, { once: true });
      window.addEventListener("blur", finish, { once: true });
    });
    handle.addEventListener("dblclick", (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.resizeCleanup?.();
      this.store.clearColumnWidth(notebookKey);
      this.store.clearColumnWidth(docsKey);
      apply(184, 280);
    });
  }

  private buildToolbar(): HTMLElement {
    const bar = document.createElement("div");
    bar.className = "zj-toolbar";

    // 面包屑在左；右侧依次为搜索、标签、设置。
    const btns = document.createElement("div");
    btns.className = "zj-toolbar-btns";
    btns.innerHTML = `
      <span class="zj-tbtn${this.searchOpen ? " zj-tbtn--active" : ""}" data-role="search" title="搜索文档（F）"><svg><use xlink:href="#iconSearch"></use></svg></span>
      <span class="zj-tbtn${this.navigationSource === "tags" ? " zj-tbtn--active" : ""}" data-role="tags" title="标签浏览（T）"><svg><use xlink:href="#iconTags"></use></svg></span>
      <span class="zj-tbtn" data-role="settings" title="设置（S）"><svg><use xlink:href="#iconSettings"></use></svg></span>`;
    btns.querySelector("[data-role=search]")!.addEventListener("click", this.toggleSearch);
    btns.querySelector("[data-role=tags]")!.addEventListener("click", () => void this.toggleTagMode());
    btns.querySelector("[data-role=settings]")!.addEventListener("click", this.openSettings);
    const crumbs = document.createElement("div");
    crumbs.className = "zj-crumbs";
    const nb = this.notebooks.find((n) => n.id === this.activeNotebook);
    const parts: string[] = [];
    if (this.navigationSource === "tags") {
      const tag = this.currentTag();
      if (tag) {
        parts.push(`<button type="button" class="zj-crumb zj-crumb--tag${this.chain.length ? "" : " zj-crumb--current"}" data-tag-root="true" title="返回标签文档"><span class="zj-tag-dot" style="--zj-tag-color:${tag.color}"></span>${escapeHTML(tag.name)}</button>`);
        const realTrail = [
          ...this.tagBaseTrail,
          ...this.chain.slice(1).filter((doc) => !this.tagBaseTrail.some((ancestor) => ancestor.id === doc.id))
        ];
        realTrail.forEach((doc, index) => parts.push(
          `<button type="button" class="zj-crumb${index === realTrail.length - 1 && !this.selectedHeadingId ? " zj-crumb--current" : ""}" data-tag-doc-id="${doc.id}" title="${this.chain.some((item) => item.id === doc.id) ? "定位到此层级" : "在普通模式中定位"}">${escapeHTML(doc.title)}</button>`
        ));
      }
    } else if (nb) {
      parts.push(`<button type="button" class="zj-crumb" data-crumb-level="-1" title="返回笔记本根部">${escapeHTML(nb.name)}</button>`);
    }
    if (parts.length) {
      if (this.navigationSource !== "tags") {
        this.chain.forEach((d, level) => parts.push(
          `<button type="button" class="zj-crumb${level === this.chain.length - 1 && !this.selectedHeadingId ? " zj-crumb--current" : ""}" data-crumb-level="${level}" title="定位到此层级">${escapeHTML(d.title)}</button>`
        ));
      }
      const documentCrumbs = parts.join(`<span class="zj-crumb-sep">›</span>`);
      const headingTrail = this.currentHeadingTrail();
      const headingCrumbs = headingTrail.map((heading, index) =>
        `<button type="button" class="zj-crumb zj-crumb--heading${index === headingTrail.length - 1 ? " zj-crumb--current" : ""}" data-heading-id="${heading.id}" title="定位到此标题">${escapeHTML(heading.title)}</button>`
      ).join(`<span class="zj-crumb-sep zj-crumb-sep--heading">›</span>`);
      crumbs.innerHTML = headingCrumbs
        ? `${documentCrumbs}<span class="zj-crumb-kind" aria-hidden="true"></span>${headingCrumbs}`
        : documentCrumbs;
      crumbs.querySelectorAll<HTMLElement>("[data-crumb-level]").forEach((crumb) => {
        crumb.addEventListener("click", () => this.navigateBreadcrumb(Number(crumb.dataset.crumbLevel)));
      });
      crumbs.querySelector<HTMLElement>("[data-tag-root]")?.addEventListener("click", () => this.resetTagSelection());
      crumbs.querySelectorAll<HTMLElement>("[data-tag-doc-id]").forEach((crumb) => {
        crumb.addEventListener("click", () => void this.navigateTagBreadcrumb(crumb.dataset.tagDocId!));
      });
      crumbs.querySelectorAll<HTMLElement>("[data-heading-id]").forEach((crumb) => {
        crumb.addEventListener("click", () => {
          if (crumb.dataset.headingId === this.selectedHeadingId) return;
          this.selectedHeadingId = crumb.dataset.headingId!;
          this.render(true);
        });
      });
    } else {
      crumbs.innerHTML = this.navigationSource === "tags"
        ? ""
        : `<span class="zj-crumb-hint">单击展开与预览，双击打开笔记，点击图标可更换</span>`;
    }
    bar.appendChild(crumbs);
    bar.appendChild(btns);
    if (this.searchOpen) bar.appendChild(this.buildSearchPopover());
    return bar;
  }

  private buildSearchPopover(): HTMLElement {
    const popover = document.createElement("div");
    popover.className = "zj-search-popover";
    popover.innerHTML = `
      <div class="zj-search-field"><svg><use xlink:href="#iconSearch"></use></svg><input type="search" placeholder="搜索文档标题" value="${escapeHTML(this.searchQuery)}" autocomplete="off"></div>
      <div class="zj-search-results"></div>`;
    const input = popover.querySelector<HTMLInputElement>("input")!;
    const rememberCaret = (): void => {
      this.searchCaret = input.selectionStart ?? input.value.length;
    };
    input.addEventListener("input", () => {
      this.searchQuery = input.value;
      rememberCaret();
      window.clearTimeout(this.searchTimer);
      this.searchTimer = window.setTimeout(() => void this.runSearch(), 160);
    });
    input.addEventListener("keyup", rememberCaret);
    input.addEventListener("click", rememberCaret);
    input.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        this.closeSearch();
      } else if (event.key === "Enter" && this.searchResults[0]) {
        event.preventDefault();
        const doc = this.searchResults[0];
        this.closeSearch();
        void this.locateDocument(doc);
      }
    });
    this.renderSearchResults(popover.querySelector<HTMLElement>(".zj-search-results")!);
    // 重绘会重建输入框，此时 value 来自属性、光标默认落在 0；必须补回上次的位置。
    window.requestAnimationFrame(() => {
      input.focus({ preventScroll: true });
      const caret = Math.min(this.searchCaret ?? input.value.length, input.value.length);
      input.setSelectionRange(caret, caret);
    });
    return popover;
  }

  private renderSearchResults(target = this.root.querySelector<HTMLElement>(".zj-search-results")): void {
    if (!target) return;
    const query = this.searchQuery.trim();
    if (!query) {
      target.innerHTML = `<div class="zj-search-empty">输入文档标题开始搜索</div>`;
      return;
    }
    if (this.searchLoading) {
      target.innerHTML = `<div class="zj-search-empty">搜索中…</div>`;
      return;
    }
    if (!this.searchResults.length) {
      target.innerHTML = `<div class="zj-search-empty">没有匹配的文档</div>`;
      return;
    }
    target.innerHTML = this.searchResults.map((doc, index) => {
      const nb = this.notebooks.find((item) => item.id === doc.box);
      return `<button type="button" class="zj-search-result" data-search-index="${index}">${iconHTML(doc, "zj-search-result-icon")}<span class="zj-search-result-main"><span>${escapeHTML(doc.title)}</span><small>${escapeHTML(nb?.name || "")}</small></span></button>`;
    }).join("");
    target.querySelectorAll<HTMLElement>("[data-search-index]").forEach((row) => {
      row.addEventListener("click", () => {
        const doc = this.searchResults[Number(row.dataset.searchIndex)];
        if (!doc) return;
        this.closeSearch();
        void this.locateDocument(doc);
      });
    });
  }

  private runSearch = async (): Promise<void> => {
    const query = this.searchQuery.trim();
    const seq = ++this.searchSeq;
    if (!query) {
      this.searchResults = [];
      this.searchLoading = false;
      this.renderSearchResults();
      return;
    }
    this.searchLoading = true;
    this.renderSearchResults();
    try {
      const results = await api.searchDocs(query, this.shownNotebooks().map((nb) => nb.id), 80, this.boxDocEnabled);
      if (seq !== this.searchSeq || !this.searchOpen) return;
      this.searchResults = results;
    } catch (error) {
      if (seq !== this.searchSeq) return;
      this.searchResults = [];
      showMessage(`搜索失败：${(error as Error).message}`, 6000, "error");
    } finally {
      if (seq === this.searchSeq) {
        this.searchLoading = false;
        this.renderSearchResults();
      }
    }
  };

  private toggleSearch = (): void => {
    if (this.searchOpen) {
      this.closeSearch();
      return;
    }
    window.clearTimeout(this.searchTimer);
    this.searchSeq += 1;
    this.searchQuery = "";
    this.searchCaret = null;
    this.searchResults = [];
    this.searchLoading = false;
    this.searchOpen = true;
    this.render();
  };

  private closeSearch(): void {
    if (!this.searchOpen) return;
    window.clearTimeout(this.searchTimer);
    this.searchOpen = false;
    this.searchSeq += 1;
    this.searchQuery = "";
    this.searchCaret = null;
    this.searchResults = [];
    this.searchLoading = false;
    this.render();
  }

  /** 面包屑既是层级提示，也是返回任意祖先层级的导航。 */
  private navigateBreadcrumb(level: number): void {
    this.cancelPendingSoftRefresh();
    if (level < 0) {
      if (this.activeNotebook) this.locateNotebook(this.activeNotebook, true);
      return;
    }
    if (level >= this.chain.length) return;
    if (level === this.chain.length - 1) {
      if (this.selectedHeadingId) {
        this.selectedHeadingId = null;
        this.render(true);
      }
      return;
    }
    if (this.treeMode()) {
      void this.selectTreeItem(this.chain.slice(0, level), this.chain[level], true);
      return;
    }
    this.selectionSeq += 1;
    this.chain = this.chain.slice(0, level + 1);
    this.childLists = this.childLists.slice(0, level + 1);
    this.selectedHeadingId = null;
    this.expandedColumnLevel = level;
    this.render(true);
  }

  private currentTag(): FinderTag | null {
    return this.documentTags.find((tag) => tag.id === this.activeTagId) || null;
  }

  private tagSortPref(): SortPref {
    const pref = this.store.sortPref(TAGS_KEY);
    return TAG_SORTS.includes(pref.by) ? pref : { by: "nameAsc" };
  }

  private tagDocumentSortPref(key: string): SortPref {
    const pref = this.store.sortPref(key);
    return TAG_DOC_SORTS.includes(pref.by) ? pref : { by: "nameAsc" };
  }

  private sortedDocumentTags(): FinderTag[] {
    const tags = [...this.documentTags];
    return this.tagSortPref().by === "nameDesc"
      ? tags.sort((a, b) => b.name.localeCompare(a.name, "zh", { numeric: true }))
      : tags.sort((a, b) => a.name.localeCompare(b.name, "zh", { numeric: true }));
  }

  private buildTagColumn(): HTMLElement {
    const col = document.createElement("div");
    col.className = "zj-col zj-tag-col";
    col.dataset.widthRole = "tags";
    const list = document.createElement("div");
    list.className = "zj-list zj-tag-list";
    list.dataset.scrollKey = "__tags__";
    const tags = this.sortedDocumentTags();
    if (!tags.length) list.innerHTML = `<div class="zj-empty">显示的笔记本中还没有文档标签</div>`;
    for (const tag of tags) {
      const row = document.createElement("div");
      const activeTag = tag.id === this.activeTagId;
      row.className = `zj-tag-row${activeTag ? " zj-tag-row--active" : ""}${activeTag && !this.chain.length ? " zj-tag-row--current" : ""}`;
      row.dataset.tagId = tag.id;
      row.innerHTML = `<span class="zj-tag-dot" style="--zj-tag-color:${tag.color}"></span><span class="zj-tag-name" title="${escapeHTML(tag.name)}">${escapeHTML(tag.name)}</span><span class="zj-tag-count">${this.docsForTag(tag.name).length}</span>`;
      row.addEventListener("click", (event) => {
        if (this.slideMode() && this.chain.length) this.markSlideClick(event, null);
        void this.loadTag(tag.id);
      });
      row.addEventListener("contextmenu", (event) => {
        event.preventDefault();
        event.stopPropagation();
        this.openTagMenu(tag, event);
      });
      list.appendChild(row);
    }
    const footer = document.createElement("div");
    footer.className = "zj-footer zj-tag-footer";
    const pref = this.tagSortPref();
    footer.innerHTML = `
      <button class="zj-fbtn${pref.by === "nameAsc" ? "" : " zj-fbtn--on"}" data-role="sort" title="标签排序：${SORT_LABELS[pref.by]}">
        <svg><use xlink:href="#${SORT_ICONS[pref.by]}"></use></svg>
      </button>
      <button class="zj-fbtn" data-role="add" title="新建标签">
        <svg><use xlink:href="#iconAdd"></use></svg>
      </button>`;
    footer.querySelector<HTMLElement>("[data-role=sort]")!.addEventListener("click", (event) => {
      event.stopPropagation();
      const menu = new Menu();
      for (const by of TAG_SORTS) {
        menu.addItem({
          icon: SORT_ICONS[by],
          checked: pref.by === by,
          label: SORT_LABELS[by],
          click: () => {
            this.store.setSortBy(TAGS_KEY, by);
            this.render();
          }
        });
      }
      const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
      menu.open({ x: rect.left, y: rect.top, isLeft: false });
    });
    footer.querySelector<HTMLElement>("[data-role=add]")!.addEventListener("click", (event) => {
      event.stopPropagation();
      void this.createAvailableTag();
    });
    col.appendChild(list);
    col.appendChild(footer);
    return col;
  }

  private buildTagResultFooter(ctx: ColumnCtx): HTMLElement {
    const footer = document.createElement("div");
    footer.className = "zj-footer zj-tag-result-footer";
    const pref = this.tagDocumentSortPref(ctx.key);
    footer.innerHTML = `
      <button class="zj-fbtn${pref.by === "nameAsc" ? "" : " zj-fbtn--on"}" data-role="sort" title="本栏排序：${SORT_LABELS[pref.by]}">
        <svg><use xlink:href="#${SORT_ICONS[pref.by]}"></use></svg>
      </button>`;
    footer.querySelector<HTMLElement>("[data-role=sort]")!.addEventListener("click", (event) => {
      event.stopPropagation();
      const menu = new Menu();
      for (const by of TAG_DOC_SORTS) {
        menu.addItem({
          icon: SORT_ICONS[by],
          checked: pref.by === by,
          label: SORT_LABELS[by],
          click: () => {
            this.store.setSortBy(ctx.key, by);
            this.render();
          }
        });
      }
      const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
      menu.open({ x: rect.left, y: rect.top, isLeft: false });
    });
    return footer;
  }

  private async createAvailableTag(): Promise<void> {
    const value = await editTagDialog("新建文档标签");
    if (!value) return;
    if (this.documentTags.some((tag) => tag.name === value.name)) {
      showMessage("已有同名标签", 4000, "error");
      return;
    }
    this.store.setTagColor(value.name, value.color);
    this.store.addPendingTag(value.name);
    this.rebuildDocumentTagIndex(this.taggedDocs);
    await this.loadTag(value.name);
  }

  private async createTag(item: DocItem): Promise<void> {
    const value = await editTagDialog("新建文档标签");
    if (!value) return;
    if (this.tagsForDoc(item).includes(value.name)) {
      showMessage("已有同名标签", 4000, "error");
      return;
    }
    this.store.setTagColor(value.name, value.color);
    try {
      await api.setDocumentTags(item.id, [...this.tagsForDoc(item), value.name]);
      this.store.removePendingTag(value.name);
      if (this.navigationSource === "tags") this.activeTagId = value.name;
      await this.fullRefresh(true);
    } catch (error) {
      showMessage(`添加标签失败：${(error as Error).message}`, 6000, "error");
    }
  }

  private openTagMenu(tag: FinderTag, event: MouseEvent): void {
    const menu = new Menu();
    menu.addItem({
      icon: "iconEdit",
      label: "编辑文档标签…",
      click: () => void (async () => {
        const value = await editTagDialog("编辑文档标签", tag);
        if (!value) return;
        const docs = this.docsForTag(tag.name);
        try {
          if (value.name !== tag.name) {
            if (docs.length) await api.renameTag(tag.name, value.name);
            else this.store.renamePendingTag(tag.name, value.name);
            this.store.removeTagColor(tag.name);
            if (this.activeTagId === tag.name) this.activeTagId = value.name;
          }
          this.store.setTagColor(value.name, value.color);
          await this.fullRefresh(true);
        } catch (error) {
          showMessage(`编辑标签失败：${(error as Error).message}`, 6000, "error");
        }
      })()
    });
    menu.addItem({
      icon: "iconTrashcan",
      label: "删除标签",
      click: () => {
        const native = this.docsForTag(tag.name).length > 0;
        const message = native
          ? `删除思源原生标签「${escapeHTML(tag.name)}」？所有文档和正文中的同名标签都会被移除。`
          : `删除待用标签「${escapeHTML(tag.name)}」？`;
        confirm("删除标签", message, () => {
          const removing = native ? api.removeTag(tag.name) : Promise.resolve();
          void removing.then(() => {
          this.store.removePendingTag(tag.name);
          this.store.removeTagColor(tag.name);
          if (this.activeTagId === tag.name) this.activeTagId = null;
          return this.fullRefresh(true);
          }).catch((error) => showMessage(`删除标签失败：${(error as Error).message}`, 6000, "error"));
        });
      }
    });
    menu.open({ x: event.clientX, y: event.clientY });
  }

  private loadTag = async (tagId: string): Promise<void> => {
    ++this.tagLoadSeq;
    this.activeTagId = tagId;
    this.chain = [];
    this.childLists = [];
    this.tagBaseTrail = [];
    this.selectedHeadingId = null;
    this.expandedColumnLevel = 0;
    this.collapseTreeForNewPlace();
    this.resetPreview();
    this.tagDocs = this.docsForTag(tagId);
    this.render(true);
  };

  private resetTagSelection(): void {
    this.selectionSeq += 1;
    this.chain = [];
    this.childLists = [];
    this.tagBaseTrail = [];
    this.selectedHeadingId = null;
    this.expandedColumnLevel = 0;
    this.collapseTreeForNewPlace();
    this.resetPreview();
    this.render(true);
  }

  private async navigateTagBreadcrumb(docId: string): Promise<void> {
    const level = this.chain.findIndex((doc) => doc.id === docId);
    if (level >= 0) {
      this.navigateBreadcrumb(level);
      return;
    }
    const ancestor = this.tagBaseTrail.find((doc) => doc.id === docId);
    if (ancestor) await this.locateDocument(ancestor);
  }

  private toggleTagMode = async (): Promise<void> => {
    this.closeSearch();
    if (this.navigationSource === "tags") {
      const tail = this.chain[this.chain.length - 1];
      if (tail) {
        await this.locateDocument(tail);
      } else {
        this.navigationSource = "tree";
        this.activeTagId = null;
        this.tagDocs = [];
        await this.fullRefresh(true);
      }
      return;
    }
    this.navigationSource = "tags";
    this.activeTagId = null;
    this.tagDocs = [];
    this.chain = [];
    this.childLists = [];
    this.tagBaseTrail = [];
    this.selectedHeadingId = null;
    this.expandedColumnLevel = 0;
    this.collapseTreeForNewPlace();
    this.resetPreview();
    this.render(true);
  };

  /** 搜索或标签祖先跳转后，恢复文档在真实笔记本层级中的位置。 */
  private async locateDocument(doc: DocItem): Promise<void> {
    if (doc.id === doc.box) {
      this.locateNotebook(doc.box, true);
      return;
    }
    const seq = ++this.selectionSeq;
    try {
      const trail = await api.getDocTrail(doc);
      if (seq !== this.selectionSeq || this.destroyed) return;
      this.navigationSource = "tree";
      this.activeTagId = null;
      this.tagDocs = [];
      this.tagBaseTrail = [];
      this.activeNotebook = doc.box;
      this.store.setLastNotebook(doc.box);
      this.chain = trail.length ? trail : [doc];
      this.childLists = [];
      this.selectedHeadingId = null;
      this.expandedColumnLevel = expandedLevelForChain(this.chain.length, doc.subFileCount > 0, this.minimumDocumentLevel());
      if (this.treeMode()) {
        this.treeOpen = nextTreeOpenKeys(
          this.treeOpen,
          this.chain.map((item) => item.id),
          doc.subFileCount > 0,
          this.store.data.settings.autoCollapseSiblings
        );
      }
      await this.fullRefresh(true);
    } catch (error) {
      if (seq === this.selectionSeq) showMessage(`定位文档失败：${(error as Error).message}`, 6000, "error");
    }
  }

  /**
   * 顶层常驻的父子两栏：左为笔记本，右为其一级笔记，纵向对齐；
   * 组与组之间用贯通两栏的留白间隔。底部是两栏各自的排序/新建工具条。
   */
  private buildNotebookColumn(): HTMLElement {
    const col = document.createElement("div");
    col.className = "zj-col zj-notebook-col";
    col.dataset.widthRole = "notebooks";
    const list = document.createElement("div");
    list.className = "zj-list zj-notebook-list";
    list.dataset.scrollKey = "__notebook_list__";
    const shown = sortNotebooks(this.shownNotebooks(), this.store.sortPref(NOTEBOOKS_KEY));
    if (!shown.length) {
      list.innerHTML = `<div class="zj-empty">没有可显示的笔记本，请在设置中勾选</div>`;
    }
    for (const nb of shown) {
      const ctx: ColumnCtx = { key: nb.id, box: nb.id, parentDoc: null, title: nb.name };
      const count = this.rootCounts.get(nb.id) ?? 0;
      const cell = this.buildNotebookCell(ctx, nb, count);
      cell.classList.add("zj-nbcell--finder");
      list.appendChild(cell);
      if (this.boxDocEnabled && this.columnMode() === "all" && this.expandedColumnLevel < 0 && nb.id === this.activeNotebook) {
        const branch = document.createElement("div");
        branch.className = "zj-focus-children zj-expand-children";
        const items = sortItems(this.rootLists.get(nb.id) || [], this.prefFor(ctx));
        for (const item of items) branch.appendChild(this.buildItem(ctx, item, 0, { treeDepth: 1 }));
        if (!items.length) branch.innerHTML = `<div class="zj-empty">（空）</div>`;
        this.bindDropTarget(branch, ctx, null);
        list.appendChild(branch);
      }
    }
    col.appendChild(list);
    // 同栏展开的根文档沿用根文档排序和新建入口；笔记本管理仍可从右键进入。
    col.appendChild(this.boxDocEnabled && this.columnMode() === "all" && this.expandedColumnLevel < 0 && this.activeNotebook
      ? this.buildRootDocsFooter() : this.buildNotebookFooter());
    return col;
  }

  /** 访达模式的第二栏：只显示当前笔记本的一级笔记，后续层级逐栏展开。 */
  private buildRootDocsColumn(): HTMLElement {
    const col = document.createElement("div");
    col.className = "zj-col zj-root-docs-col";
    col.dataset.widthRole = "root-docs";
    const nb = this.shownNotebooks().find((item) => item.id === this.activeNotebook);
    if (!nb) {
      const empty = document.createElement("div");
      empty.className = "zj-list";
      empty.innerHTML = `<div class="zj-empty">（未选择笔记本）</div>`;
      col.appendChild(empty);
      col.appendChild(this.buildRootDocsFooter());
      return col;
    }
    const ctx: ColumnCtx = { key: nb.id, box: nb.id, parentDoc: null, title: nb.name };
    const list = this.buildList(ctx, this.rootLists.get(nb.id) || [], 0, this.prefFor(ctx));
    list.dataset.scrollKey = `__root_docs_${nb.id}__`;
    col.appendChild(list);
    col.appendChild(this.buildRootDocsFooter());
    return col;
  }

  private buildRootGrid(): HTMLElement {
    const pair = document.createElement("div");
    pair.className = "zj-root-pair";
    pair.dataset.widthRole = "root-pair";
    const shown = this.shownNotebooks();

    const grid = document.createElement("div");
    grid.className = "zj-root-grid";
    grid.dataset.scrollKey = ROOT_GRID_SCROLL_KEY;

    const sortedNotebooks = sortNotebooks(shown, this.store.sortPref(NOTEBOOKS_KEY));
    let activeDocsFooterCtx: ColumnCtx | null = null;
    let row = 1;
    for (const [notebookIndex, nb] of sortedNotebooks.entries()) {
      const ctx: ColumnCtx = { key: nb.id, box: nb.id, parentDoc: null, title: nb.name };
      const items = sortItems(this.rootLists.get(nb.id) || [], this.prefFor(ctx));
      const startRow = row;

      if (items.length) {
        items.forEach((item) => {
          const expanded = shouldShowInlineChildren(0, this.expandedColumnLevel)
            && nb.id === this.activeNotebook
            && this.chain[0]?.id === item.id
            && !!this.childLists[0]?.length;
          const el = this.buildItem(ctx, item, 0, { expanded });
          el.classList.add("zj-root-doc");
          el.style.gridRow = String(row++);
          el.style.gridColumn = "2";
          grid.appendChild(el);
          if (!expanded) return;
          const childCtx: ColumnCtx = { key: item.id, box: item.box, parentDoc: item, title: item.title };
          // 总览模式会把当前一级文档的子文档直接展开在第二栏内。
          // 此时栏底工具条必须控制眼前这组子文档，而不是继续控制所有笔记本的一级文档。
          activeDocsFooterCtx = childCtx;
          const children = sortItems(this.childLists[0], this.store.sortPref(item.id));
          children.forEach((child) => {
            const childEl = this.buildItem(childCtx, child, 1, { treeDepth: 1 });
            childEl.classList.add("zj-root-doc", "zj-root-doc--tree-child");
            childEl.style.gridRow = String(row++);
            childEl.style.gridColumn = "2";
            grid.appendChild(childEl);
          });
        });
      } else {
        const empty = document.createElement("div");
        empty.className = "zj-root-empty";
        empty.textContent = "（空）";
        empty.style.gridRow = String(row++);
        empty.style.gridColumn = "2";
        this.bindDropTarget(empty, ctx, null);
        grid.appendChild(empty);
      }

      const span = Math.max(1, row - startRow);
      const notebookCell = this.buildNotebookCell(ctx, nb, items.length);
      notebookCell.style.gridRow = `${startRow} / span ${span}`;
      notebookCell.style.gridColumn = "1";
      grid.appendChild(notebookCell);

      if (notebookIndex < sortedNotebooks.length - 1) {
        const gap = document.createElement("div");
        gap.className = "zj-group-gap";
        gap.style.gridRow = String(row);
        gap.style.gridColumn = "1 / 3";
        grid.appendChild(gap);
        row += 1;
      }
    }

    if (!shown.length) {
      grid.innerHTML = `<div class="zj-empty zj-root-grid-empty">没有可显示的笔记本，请在设置中勾选</div>`;
    }
    const footers = document.createElement("div");
    footers.className = "zj-root-footers";
    footers.appendChild(this.buildNotebookFooter());
    footers.appendChild(activeDocsFooterCtx
      ? this.buildActiveListFooter(activeDocsFooterCtx)
      : this.buildRootDocsFooter());
    pair.appendChild(grid);
    pair.appendChild(footers);
    return pair;
  }

  private buildNotebookCell(ctx: ColumnCtx, nb: NotebookInfo, count: number | null): HTMLElement {
    const el = document.createElement("div");
    el.className = "zj-nbcell";
    el.dataset.nbId = nb.id;
    if (nb.id === this.activeNotebook) {
      el.classList.add("zj-nbcell--active");
      // 尚未进入文档时笔记本本身就是当前项，用实色高亮；进入后退为来处的浅色。
      if (!this.chain.length && this.navigationSource === "tree") el.classList.add("zj-nbcell--current");
    }
    el.innerHTML = `
      <span class="zj-nbrow">
        ${notebookIconHTML(nb)}
        <span class="zj-item-title" title="${escapeHTML(nb.name)}">${escapeHTML(nb.name)}</span>
        ${count === null ? "" : `<span class="zj-item-count">${count}</span>`}
      </span>`;
    el.addEventListener("click", (event) => {
      // Yazi 模式下笔记本栏在左栏时，点击会使三栏右移。
      if (this.slideMode() && this.chain.length) {
        this.markSlideClick(event, this.boxDocEnabled ? () => api.openDoc(this.app, nb.id) : null);
      }
      if (this.boxDocEnabled) {
        const now = performance.now();
        if (itemClickAction(event.detail, now, nb.id, this.lastItemClick) === "open") {
          this.lastItemClick = null;
          api.openDoc(this.app, nb.id);
          return;
        }
        this.lastItemClick = { id: nb.id, at: now };
      }
      this.locateNotebook(nb.id);
    });
    el.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.openNotebookMenu(ctx, nb, e, el);
    });
    // 点击图标唤起思源原生的图标选择面板
    const nbIcon = el.querySelector<HTMLElement>(".zj-icon");
    if (nbIcon) {
      nbIcon.title = "更换图标";
      nbIcon.addEventListener("click", (e) => {
        e.stopPropagation();
        this.openIconPicker(nbIcon, (emoji) => {
          void api.setNotebookIcon(nb.id, emoji)
            .then(() => {
              syncNativeTreeIcon("notebook", nb.id, emoji);
              return this.fullRefresh();
            })
            .catch((err) => showMessage(`设置图标失败：${(err as Error).message}`, 6000, "error"));
        });
      });
    }

    // 笔记本可拖拽排序（自定义顺序）
    el.draggable = true;
    el.addEventListener("dragstart", (e) => {
      this.dragging = { kind: "notebook", nb };
      el.classList.add("zj-item--dragging");
      e.dataTransfer!.effectAllowed = "move";
      e.dataTransfer!.setData("text/plain", nb.id);
    });
    el.addEventListener("dragend", () => {
      this.dragging = null;
      this.clearDropMarks();
      el.classList.remove("zj-item--dragging");
    });
    this.bindNotebookDrop(el, ctx, nb);
    return el;
  }

  /** 第一栏顶部：笔记本排序 + 新建笔记本。 */
  private buildNotebookFooter(): HTMLElement {
    const footer = document.createElement("div");
    footer.className = "zj-footer zj-root-footer--notebooks";
    const pref = this.store.sortPref(NOTEBOOKS_KEY);
    const label = NOTEBOOK_SORTS.find((s) => s.by === pref.by)?.label || "跟随文档树";
    footer.innerHTML = `
      <button class="zj-fbtn${pref.by === "doctree" ? "" : " zj-fbtn--on"}" data-role="sort" title="笔记本排序：${label}">
        <svg><use xlink:href="#${SORT_ICONS[pref.by]}"></use></svg>
      </button>
      <button class="zj-fbtn" data-role="add" title="新建笔记本">
        <svg><use xlink:href="#iconAdd"></use></svg>
      </button>`;
    footer.querySelector("[data-role=sort]")!.addEventListener("click", (e) => {
      e.stopPropagation();
      const menu = new Menu();
      for (const s of NOTEBOOK_SORTS) {
        menu.addItem({
          icon: SORT_ICONS[s.by],
          checked: pref.by === s.by,
          label: s.label,
          click: () => {
            this.applyNotebookSort(s.by);
          }
        });
      }
      const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
      menu.open({ x: rect.left, y: rect.top, isLeft: false });
    });
    footer.querySelector("[data-role=add]")!.addEventListener("click", (e) => {
      e.stopPropagation();
      void this.createNotebookPrompt();
    });
    return footer;
  }

  private applyNotebookSort(by: SortBy): void {
    if (by === "custom" && !(this.store.sortPref(NOTEBOOKS_KEY).manual || []).length) {
      const displayed = sortNotebooks(this.shownNotebooks(), this.store.sortPref(NOTEBOOKS_KEY)).map((n) => n.id);
      this.store.setManualOrder(NOTEBOOKS_KEY, displayed);
    } else {
      this.store.setSortBy(NOTEBOOKS_KEY, by);
    }
    this.render();
  }

  /** 第二栏顶部：整栏统一的一级笔记排序 + 在当前定位笔记本根部新建文档。 */
  private buildRootDocsFooter(): HTMLElement {
    const footer = document.createElement("div");
    footer.className = "zj-footer zj-root-footer--docs";
    const shown = this.shownNotebooks();
    const nb = shown.find((n) => n.id === this.activeNotebook) || shown[0];
    if (!nb) {
      footer.innerHTML = `<span class="zj-footer-hint">—</span>`;
      return footer;
    }
    const pref = this.store.sortPref(ROOT_DOCS_KEY);
    footer.innerHTML = `
      <button class="zj-fbtn${pref.by === "doctree" ? "" : " zj-fbtn--on"}" data-role="sort" title="本栏排序：${SORT_LABELS[pref.by]}（对全部笔记本的一级笔记统一生效）">
        <svg><use xlink:href="#${SORT_ICONS[pref.by]}"></use></svg>
      </button>
      <button class="zj-fbtn" data-role="add" title="在「${escapeHTML(nb.name)}」根部新建文档">
        <svg><use xlink:href="#iconAdd"></use></svg>
      </button>`;
    footer.querySelector("[data-role=sort]")!.addEventListener("click", (e) => {
      e.stopPropagation();
      const menu = new Menu();
      for (const by of SORT_ORDER) {
        menu.addItem({
          icon: SORT_ICONS[by],
          checked: pref.by === by,
          label: SORT_LABELS[by],
          click: () => this.applyRootDocsSort(by)
        });
      }
      const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
      menu.open({ x: rect.left, y: rect.top, isLeft: false });
    });
    footer.querySelector("[data-role=add]")!.addEventListener("click", (e) => {
      e.stopPropagation();
      void this.createDocIn({ key: nb.id, box: nb.id, parentDoc: null, title: nb.name });
    });
    return footer;
  }

  /**
   * 第二栏的排序依据整栏统一（存 ROOT_DOCS_KEY），组内的自定义手动顺序仍按笔记本分别存。
   * 根组的有效排序偏好 = 整栏依据 + 本组手动顺序。
   */
  private prefFor(ctx: ColumnCtx): SortPref {
    if (ctx.virtual) return this.tagDocumentSortPref(ctx.key);
    if (!ctx.parentDoc) {
      return {
        by: this.store.sortPref(ROOT_DOCS_KEY).by,
        manual: this.store.sortPref(ctx.key).manual
      };
    }
    return this.store.sortPref(ctx.key);
  }

  /**
   * 把第二栏各组“眼前所见”的顺序固化为手动顺序。
   * 从其他排序切入自定义时调用，保证除了用户拖动的那一组，其余组纹丝不动。
   */
  private seedRootManualOrders(exceptKey?: string): void {
    for (const nb of this.shownNotebooks()) {
      if (nb.id === exceptKey) continue;
      const ctx: ColumnCtx = { key: nb.id, box: nb.id, parentDoc: null, title: nb.name };
      const displayed = sortItems(this.rootLists.get(nb.id) || [], this.prefFor(ctx)).map((d) => d.id);
      this.store.setManualOrder(nb.id, displayed);
    }
  }

  /** 切换第二栏整栏排序；切自定义时以当前显示顺序为基准固化所有组。 */
  private applyRootDocsSort(by: SortBy): void {
    if (by === "custom" && this.store.sortPref(ROOT_DOCS_KEY).by !== "custom") {
      this.seedRootManualOrders();
    }
    this.store.setSortBy(ROOT_DOCS_KEY, by);
    this.render();
  }

  private buildChildColumn(level: number): HTMLElement {
    const parent = this.chain[level];
    const ctx: ColumnCtx = { key: parent.id, box: parent.box, parentDoc: parent, title: parent.title };
    const col = document.createElement("div");
    col.className = "zj-col";
    col.dataset.widthRole = `documents-${level + 1}`;

    const list = this.buildList(ctx, this.childLists[level], level + 1);
    list.dataset.scrollKey = ctx.key;
    col.appendChild(list);
    col.appendChild(this.buildFooter(ctx));
    return col;
  }

  /** 当前层的父级上下文：0 为笔记本根，其余层由 chain[level - 1] 统摄。 */
  private contextAtLevel(level: number): ColumnCtx | null {
    if (level === 0) {
      if (this.navigationSource === "tags" && this.activeTagId) {
        return { key: `__tag_${this.activeTagId}__`, box: "", parentDoc: null, title: this.currentTag()?.name || "标签", virtual: "tag" };
      }
      const nb = this.shownNotebooks().find((item) => item.id === this.activeNotebook);
      return nb ? { key: nb.id, box: nb.id, parentDoc: null, title: nb.name } : null;
    }
    const parent = this.chain[level - 1];
    return parent ? { key: parent.id, box: parent.box, parentDoc: parent, title: parent.title } : null;
  }

  /**
   * 展开模式的一栏同时承担两层：主列表保留本层同级项，当前项的直接子文档在其下缩进预展。
   * 只有继续选择其中仍有子文档的缩进项，才会在右侧打开以该层为主列表的新栏。
   */
  private buildExpandDocsColumn(level: number): HTMLElement {
    const col = document.createElement("div");
    col.className = "zj-col zj-expand-col";
    col.dataset.widthRole = level === 0 ? "root-docs" : `documents-${level}`;
    const ctx = this.contextAtLevel(level);
    const list = document.createElement("div");
    list.className = "zj-list zj-expand-tree";
    list.dataset.scrollKey = `__expand_${level}_${ctx?.key || "empty"}__`;
    if (!ctx) {
      list.innerHTML = `<div class="zj-empty">（未选择上一级）</div>`;
      col.appendChild(list);
      return col;
    }

    const items = sortItems(ctx.virtual ? this.tagDocs : this.itemsOf(ctx), this.prefFor(ctx));
    if (!items.length) list.innerHTML = `<div class="zj-empty">（空）</div>`;
    const selected = this.chain[level];
    let activeFooterCtx = ctx;
    for (const item of items) {
      const expanded = shouldShowInlineChildren(level, this.expandedColumnLevel)
        && !!selected && selected.id === item.id && !!this.childLists[level]?.length;
      list.appendChild(this.buildItem(ctx, item, level, { expanded }));
      if (!expanded) continue;
      const childCtx: ColumnCtx = { key: item.id, box: item.box, parentDoc: item, title: item.title };
      // 同一栏已经展开到子文档时，底部排序/新建必须作用于眼前这组子文档，
      // 不能继续悄悄修改上一级同级项（根栏时即 2025/2026）的设置。
      activeFooterCtx = childCtx;
      const children = sortItems(this.childLists[level], this.store.sortPref(item.id));
      const branch = document.createElement("div");
      branch.className = "zj-focus-children zj-expand-children";
      for (const child of children) {
        branch.appendChild(this.buildItem(childCtx, child, level + 1, { treeDepth: 1 }));
      }
      list.appendChild(branch);
    }
    if (!ctx.virtual) this.bindDropTarget(list, ctx, null);
    col.appendChild(list);
    col.appendChild(this.buildActiveListFooter(activeFooterCtx));
    return col;
  }

  /**
   * 树形模式：全部层级在同一栏原地展开，点击的行始终留在原处，只有下方的行让位。
   * 栏宽按可见的最深层级逐级右移，预览随之收窄；记忆的栏宽只是零层时的基准。
   */
  private buildTreeDocsColumn(): HTMLElement {
    const col = document.createElement("div");
    col.className = "zj-col zj-tree-col";
    col.dataset.widthRole = "tree-documents";
    const ctx = this.contextAtLevel(0);
    const list = document.createElement("div");
    list.className = "zj-list zj-doc-tree";
    list.dataset.scrollKey = `__tree_${ctx?.key || "empty"}__`;
    if (!ctx) {
      list.innerHTML = `<div class="zj-empty">（未选择笔记本）</div>`;
      col.appendChild(list);
      col.appendChild(this.buildRootDocsFooter());
      return col;
    }

    const roots = sortItems(ctx.virtual ? this.tagDocs : this.itemsOf(ctx), this.prefFor(ctx));
    if (!roots.length) list.innerHTML = `<div class="zj-empty">（空）</div>`;
    let deepest = 0;
    // 当前路径的层级竖线：第 k 条从路径上第 k 层那一行之后开始着色，到第 k+1 层那一行为止。
    const chainIds = this.chain.map((doc) => doc.id);
    const openGuides = new Set<number>();
    const appendRows = (parentCtx: ColumnCtx, items: DocItem[], trail: DocItem[]) => {
      const depth = trail.length;
      for (const item of items) {
        const key = treeRowKey([...trail.map((doc) => doc.id), item.id]);
        const expanded = item.subFileCount > 0 && this.treeOpen.has(key);
        deepest = Math.max(deepest, depth);
        const row = this.buildItem(parentCtx, item, depth, { tree: { trail, key, expanded } });
        const guides = [...openGuides].filter((column) => column < depth);
        if (guides.length) {
          row.style.setProperty("--zj-path-guides", guides.map((column) =>
            `linear-gradient(var(--zj-guide-active), var(--zj-guide-active)) ${column * TREE_INDENT + 7.5}px 0 / 1px 100% no-repeat`
          ).join(", "));
        }
        if (depth < chainIds.length && key === treeRowKey(chainIds.slice(0, depth + 1))) {
          openGuides.delete(depth - 1);
          if (depth < chainIds.length - 1) openGuides.add(depth);
        }
        list.appendChild(row);
        const children = expanded ? this.treeChildren.get(item.id) : undefined;
        if (!children) continue;
        const childCtx: ColumnCtx = { key: item.id, box: item.box, parentDoc: item, title: item.title };
        appendRows(childCtx, sortItems(children, this.store.sortPref(item.id)), [...trail, item]);
      }
    };
    appendRows(ctx, roots, []);
    col.dataset.widthExtra = String(deepest * TREE_INDENT);
    if (!ctx.virtual) this.bindDropTarget(list, ctx, null);
    col.appendChild(list);
    col.appendChild(this.buildActiveListFooter(this.treeFooterContext(ctx)));
    return col;
  }

  /**
   * Yazi 模式：上一级、当前级、下一级三栏位置与宽度固定，进出层级时内容整体平移。
   * 第 -1 层是笔记本栏（标签浏览时为标签栏），-2 层是工作空间（或标签根）；当前项是叶子时下一级只留新建入口。
   */
  private buildSlideColumns(): HTMLElement[] {
    return slideColumnLevels(this.chain.length).map((level, index) => {
      const role = SLIDE_ROLES[index];
      const col = this.buildSlideColumn(level);
      col.classList.add("zj-slide-col", `zj-slide-col--${role}`);
      col.dataset.widthRole = `slide-${role}`;
      col.dataset.slideRole = role;
      return col;
    });
  }

  private buildSlideColumn(level: number): HTMLElement {
    if (level === -1) return this.navigationSource === "tags" ? this.buildTagColumn() : this.buildNotebookColumn();
    if (level === -2) return this.buildSlideRootColumn();
    if (level < -2 || (level === 0 && this.navigationSource === "tags" && !this.activeTagId)) {
      return this.buildBlankColumn();
    }
    const ctx = this.contextAtLevel(level);
    if (!ctx) return this.buildBlankColumn();
    const docPanel = this.slideDocPanel();
    if (docPanel && level === this.chain.length) return this.buildSlideDocColumn(docPanel, ctx);
    const col = document.createElement("div");
    col.className = "zj-col";
    const list = document.createElement("div");
    list.className = "zj-list";
    // 滚动位置按列表本身记忆：同一列表从右栏滑到中栏、左栏时保持原位。
    list.dataset.scrollKey = `__slide_${ctx.key}__`;
    const parent = ctx.parentDoc;
    const items = sortItems(ctx.virtual ? this.tagDocs : this.itemsOf(ctx), this.prefFor(ctx));
    for (const item of items) list.appendChild(this.buildItem(ctx, item, level));
    // 叶子文档的下一级、以及尚在读取的子列表都保持空白，只有真正为空的笔记本或标签才提示。
    if (!items.length && !parent) list.innerHTML = `<div class="zj-empty">（空）</div>`;
    if (!ctx.virtual) this.bindDropTarget(list, ctx, null);
    col.appendChild(list);
    col.appendChild(this.buildActiveListFooter(ctx));
    return col;
  }

  /** Yazi 模式下当前文档没有子文档时，第三栏改为显示它自身的大纲与信息。 */
  private slideDocPanel(): DocItem | null {
    if (!this.slideMode()) return null;
    const tail = this.chain.at(-1);
    return tail && tail.subFileCount === 0 ? tail : null;
  }

  /**
   * 叶子文档的第三栏：没有下一级文档，第三栏就显示文档内部的下一级——标题大纲，下方是文档信息。
   * 与子文档列表刻意区分：不画右侧分界、与预览连成一体，标题行不带文档图标。
   * 信息区节点从预览面板整体移来（渲染后由 placePreviewInfo 挂入），预览因此整栏显示正文。
   */
  private buildSlideDocColumn(doc: DocItem, ctx: ColumnCtx): HTMLElement {
    const col = document.createElement("div");
    col.className = "zj-col zj-slide-doc";
    const headings = this.headingLists.get(doc.id) || [];
    const body = document.createElement("div");
    body.className = "zj-slide-doc-body";
    const info = document.createElement("section");
    info.className = "zj-slide-doc-info";
    info.dataset.scrollKey = "__slide_doc_info__";
    info.innerHTML = `<div class="zj-slide-doc-info-host"></div>`;
    if (headings.length) {
      const outline = document.createElement("section");
      outline.className = "zj-slide-doc-outline";
      outline.appendChild(this.buildHeadingColumn(doc, headings));
      const handle = document.createElement("div");
      handle.className = "zj-slide-doc-resizer";
      handle.title = "拖动调整大纲与信息的比例；双击恢复默认";
      this.bindSlideInfoResizer(handle, body, info);
      body.append(outline, handle);
    }
    body.appendChild(info);
    col.appendChild(body);
    if (!ctx.virtual) this.bindDropTarget(body, ctx, null);

    // 底部只留新建：没有子文档可排序，但可以直接新建第一篇子文档。
    const footer = document.createElement("div");
    footer.className = "zj-footer";
    footer.innerHTML = `
      <span></span>
      <button class="zj-fbtn" data-role="add" title="在「${escapeHTML(doc.title)}」下新建子文档">
        <svg><use xlink:href="#iconAdd"></use></svg>
      </button>`;
    footer.querySelector("[data-role=add]")!.addEventListener("click", (event) => {
      event.stopPropagation();
      void this.createDocIn(ctx);
    });
    col.appendChild(footer);
    return col;
  }

  private applySlideInfoShare(): void {
    this.root.style.setProperty("--zj-slide-info-share", String(this.store.data.state.slideInfoShare ?? 0.5));
  }

  /**
   * 大纲与信息之间的分界：信息区按内容自然收缩，拖动设定的是它最多能占的比例，
   * 因此拖动范围不超过信息的实际内容，信息少的文档不会被拉出空白。
   */
  private bindSlideInfoResizer(handle: HTMLElement, body: HTMLElement, info: HTMLElement): void {
    handle.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      const bodyHeight = body.getBoundingClientRect().height;
      const natural = info.scrollHeight;
      const start = info.getBoundingClientRect().height;
      const startY = event.clientY;
      const min = Math.min(natural, bodyHeight * 0.15);
      const max = Math.min(natural, bodyHeight * 0.85);
      const move = (moveEvent: PointerEvent) => {
        const next = Math.min(max, Math.max(min, start - (moveEvent.clientY - startY)));
        info.style.maxHeight = `${Math.round(next)}px`;
      };
      const finish = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", finish);
        window.removeEventListener("pointercancel", finish);
        window.removeEventListener("blur", finish);
        const height = info.getBoundingClientRect().height;
        info.style.removeProperty("max-height");
        this.root.classList.remove("zj--resizing-rows");
        if (bodyHeight > 0 && Math.abs(height - start) >= 1) this.store.setSlideInfoShare(height / bodyHeight);
        this.applySlideInfoShare();
        this.endWidthResize();
      };
      this.beginWidthResize(finish);
      this.root.classList.add("zj--resizing-rows");
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", finish, { once: true });
      window.addEventListener("pointercancel", finish, { once: true });
      window.addEventListener("blur", finish, { once: true });
    });
    handle.addEventListener("dblclick", (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.resizeCleanup?.();
      this.store.setSlideInfoShare(undefined);
      this.applySlideInfoShare();
    });
  }

  /** 信息区节点在预览底部与叶子文档的第三栏之间搬移；同一节点复用，内容、关系图与滚动都不重建。 */
  private placePreviewInfo(): void {
    const info = this.previewInfoEl;
    const panel = this.previewPanel;
    if (!info || !panel) return;
    const host = this.root.querySelector<HTMLElement>(".zj-slide-doc-info-host");
    if (host) {
      if (info.parentElement !== host) host.appendChild(info);
      panel.classList.add("zj-preview--info-moved");
      return;
    }
    if (info.parentElement !== panel) panel.appendChild(info);
    panel.classList.remove("zj-preview--info-moved");
  }

  /**
   * 笔记本之上的一层：工作空间（标签浏览时为标签根），作为笔记本栏的来处高亮显示，
   * 让最顶层时左栏同样有所指，而不是一块空白。
   */
  private buildSlideRootColumn(): HTMLElement {
    const tags = this.navigationSource === "tags";
    const name = tags ? "文档标签" : this.workspaceName();
    const col = document.createElement("div");
    col.className = "zj-col zj-slide-root-col";
    col.innerHTML = `
      <div class="zj-list">
        <div class="zj-slide-root" title="${escapeHTML(name)}">
          <svg class="zj-slide-root-icon"><use xlink:href="#${tags ? "iconTags" : "iconWorkspace"}"></use></svg>
          <span class="zj-item-title">${escapeHTML(name)}</span>
        </div>
      </div>
      <div class="zj-footer"></div>`;
    return col;
  }

  /** 与思源左上角同一取法：工作空间目录名，读不到时用思源的本地化通称。 */
  private workspaceName(): string {
    const siyuan = (window as unknown as {
      siyuan?: { config?: { system?: { workspaceDir?: string } }; languages?: { workspace?: string } };
    }).siyuan;
    const dir = siyuan?.config?.system?.workspaceDir || "";
    return dir.split(/[\\/]/).filter(Boolean).pop() || siyuan?.languages?.workspace || "工作空间";
  }

  private buildBlankColumn(): HTMLElement {
    const col = document.createElement("div");
    col.className = "zj-col zj-slide-blank";
    col.innerHTML = `<div class="zj-list"></div><div class="zj-footer"></div>`;
    return col;
  }

  /** Yazi 模式点击了左栏或右栏的条目：记下位置，供平移后落到别处的第二击识别为双击。 */
  private markSlideClick(event: MouseEvent, open: (() => void) | null): void {
    this.slideClick = { at: performance.now(), x: event.clientX, y: event.clientY, open };
  }

  private onSlideClickCapture = (event: MouseEvent): void => {
    const previous = this.slideClick;
    if (!previous) return;
    this.slideClick = null;
    if (!isSlideDoubleClick(previous, performance.now(), event.clientX, event.clientY)) return;
    event.preventDefault();
    event.stopPropagation();
    this.lastItemClick = null;
    previous.open?.();
  };

  /**
   * 叶子文档第三栏的大纲是最底一层：→ 进入大纲（回到上次停留的标题），↑↓ 在可见标题间移动，
   * ← 退回文档并恢复整篇预览；在大纲内三栏不再平移。返回 true 表示已处理。
   */
  private slideOutlineKey(key: string, edgeJump: boolean): boolean {
    const doc = this.slideDocPanel();
    if (!doc) return false;
    const headings = this.headingLists.get(doc.id) || [];
    const visible = visibleHeadingIndices(headings, this.collapsedHeadings).map((index) => headings[index]);
    const current = visible.findIndex((heading) => heading.id === this.selectedHeadingId);
    if (!this.selectedHeadingId || current < 0) {
      if (key !== "ArrowRight") return false;
      const entry = visible[slideEntryIndex(visible.map((heading) => heading.id), this.slideCursor.get(`heading:${doc.id}`))];
      if (entry) this.selectHeading(doc, entry.id);
      return true;
    }
    if (key === "ArrowLeft") {
      this.selectedHeadingId = null;
      this.render(true);
    } else if (key === "ArrowUp" || key === "ArrowDown") {
      const next = edgeJump
        ? (key === "ArrowDown" ? visible.length - 1 : 0)
        : current + (key === "ArrowDown" ? 1 : -1);
      if (next >= 0 && next < visible.length && next !== current) this.selectHeading(doc, visible[next].id);
    } else if (key === "ArrowRight" && this.collapsedHeadings.has(visible[current].id)) {
      this.collapsedHeadings.delete(visible[current].id);
      this.render(true);
    }
    return true;
  }

  /** Yazi 模式进入某一父级时落在哪个子项。 */
  private slideEntryItem(parentKey: string, items: DocItem[]): DocItem | undefined {
    if (!this.slideMode()) return items[0];
    return items[slideEntryIndex(items.map((item) => item.id), this.slideCursor.get(parentKey))];
  }

  /** 第 level 层条目的父级键：一级文档归笔记本（或标签），更深层归上一层文档。 */
  private slideParentKey(level: number, item: DocItem): string | undefined {
    if (level > 0) return this.chain[level - 1]?.id;
    return this.navigationSource === "tags" ? `__tag_${this.activeTagId}__` : item.box;
  }

  /** 底部排序与新建作用于当前路径上最深的可见列表：展开的当前文档的子文档，否则是它的同级。 */
  private treeFooterContext(root: ColumnCtx): ColumnCtx {
    if (!this.chain.length) return root;
    const ids = this.chain.map((doc) => doc.id);
    let visible = 0;
    while (visible < this.chain.length - 1 && this.treeOpen.has(treeRowKey(ids.slice(0, visible + 1)))) visible += 1;
    const ctxOf = (doc: DocItem): ColumnCtx => ({ key: doc.id, box: doc.box, parentDoc: doc, title: doc.title });
    const member = this.chain[visible];
    if (visible === this.chain.length - 1 && member.subFileCount > 0 && this.treeOpen.has(treeRowKey(ids))) {
      return ctxOf(member);
    }
    return visible > 0 ? ctxOf(this.chain[visible - 1]) : root;
  }

  /** 换到别的笔记本或标签时，按访达习惯收起原来的展开路径；关闭自动收起时保留。 */
  private collapseTreeForNewPlace(): void {
    if (this.store.data.settings.autoCollapseSiblings) this.treeOpen.clear();
  }

  private treeRowElement(key: string): HTMLElement | null {
    return Array.from(this.root.querySelectorAll<HTMLElement>(".zj-doc-tree .zj-item[data-tree-key]"))
      .find((row) => row.dataset.treeKey === key) || null;
  }

  private captureTreeAnchor(key: string): void {
    const row = this.treeRowElement(key);
    this.treeScrollAnchor = row ? { key, top: row.getBoundingClientRect().top } : null;
  }

  /** 上方分支收起后，用滚动抵消位移，让刚点的行留在原来的屏幕位置；滚到顶时才不得不上移。 */
  private applyTreeScrollAnchor(): void {
    const anchor = this.treeScrollAnchor;
    this.treeScrollAnchor = null;
    if (!anchor) return;
    const row = this.treeRowElement(anchor.key);
    const list = row?.closest<HTMLElement>(".zj-doc-tree");
    if (!row || !list) return;
    const shift = row.getBoundingClientRect().top - anchor.top;
    if (Math.abs(shift) < 1) return;
    list.scrollTop += shift;
    this.columnScrollTops.set(list.dataset.scrollKey!, list.scrollTop);
  }

  /**
   * 选中树形中的一行：立即高亮并预览，有子文档时就地展开（先用缓存，读到最新列表后再补一次）。
   * trail 是该行从根列表起的祖先，同一文档在不同分支出现时依此区分。
   */
  private async selectTreeItem(trail: DocItem[], item: DocItem, revealSelection = false): Promise<void> {
    if (item.id === item.box) {
      this.locateNotebook(item.box, revealSelection);
      return;
    }
    this.cancelPendingSoftRefresh();
    this.loadSeq += 1;
    const seq = ++this.selectionSeq;
    const ids = [...trail.map((doc) => doc.id), item.id];
    this.captureTreeAnchor(treeRowKey(ids));
    this.chain = [...trail, item];
    this.childLists = trail.map((doc) => this.treeChildren.get(doc.id) || []);
    const cached = item.subFileCount > 0 ? this.treeChildren.get(item.id) : undefined;
    if (cached) this.childLists[trail.length] = cached;
    this.selectedHeadingId = null;
    this.treeOpen = nextTreeOpenKeys(
      this.treeOpen,
      ids,
      item.subFileCount > 0,
      this.store.data.settings.autoCollapseSiblings
    );
    this.activeNotebook = item.box;
    this.store.setLastNotebook(item.box);
    this.render(revealSelection);
    const childrenPromise = item.subFileCount > 0
      ? api.listDocs(item.box, item.path)
      : Promise.resolve<DocItem[]>([]);
    const headingsPromise = this.store.data.settings.showHeadings
      ? api.listHeadings(item.id).catch(() => [])
      : Promise.resolve<HeadingItem[]>([]);
    const tagTrailPromise = this.navigationSource === "tags" && trail.length === 0
      ? api.getDocTrail(item).catch(() => [item])
      : Promise.resolve<DocItem[] | null>(null);
    try {
      const [children, headings, tagTrail] = await Promise.all([childrenPromise, headingsPromise, tagTrailPromise]);
      if (seq !== this.selectionSeq || this.destroyed) return;
      if (item.subFileCount > 0) {
        this.treeChildren.set(item.id, children);
        this.childLists[trail.length] = children;
      }
      if (this.store.data.settings.showHeadings) this.headingLists.set(item.id, headings);
      if (tagTrail) this.tagBaseTrail = tagTrail;
    } catch (err) {
      if (seq !== this.selectionSeq || this.destroyed) return;
      showMessage(`读取文档层级失败：${(err as Error).message}`, 6000, "error");
    }
    if (seq === this.selectionSeq && !this.destroyed) this.render(revealSelection);
  }

  /** 点击展开箭头只展开或收起该行，不改变选中与预览。 */
  private toggleTreeRow(trail: DocItem[], item: DocItem): void {
    const ids = [...trail.map((doc) => doc.id), item.id];
    const key = treeRowKey(ids);
    this.cancelPendingSoftRefresh();
    this.captureTreeAnchor(key);
    this.treeOpen = toggleTreeOpenKeys(this.treeOpen, ids, this.store.data.settings.autoCollapseSiblings);
    this.render();
    if (!this.treeOpen.has(key)) return;
    void api.listDocs(item.box, item.path)
      .then((children) => {
        if (this.destroyed) return;
        this.treeChildren.set(item.id, children);
        const level = this.chain.findIndex((doc) => doc.id === item.id);
        if (level >= 0 && level < this.chain.length && treeRowKey(this.chain.slice(0, level + 1).map((doc) => doc.id)) === key) {
          this.childLists[level] = children;
        }
        if (this.treeOpen.has(key) && !this.refreshBlocked()) this.render();
      })
      .catch((err) => showMessage(`读取子文档失败：${(err as Error).message}`, 6000, "error"));
  }

  /** 标题大纲开启时读取当前文档的标题；Yazi 模式下叶子文档的第三栏也需要。 */
  private wantsHeadings(doc: DocItem): boolean {
    if (this.store.data.settings.showHeadings) return true;
    return this.slideMode() && doc.id !== doc.box && doc.subFileCount === 0;
  }

  private currentHeading(): HeadingItem | null {
    if (!this.selectedHeadingId) return null;
    const tail = this.currentDocument();
    return tail
      ? (this.headingLists.get(tail.id) || []).find((heading) => heading.id === this.selectedHeadingId) || null
      : null;
  }

  private currentHeadingTrail(): HeadingItem[] {
    if (!this.selectedHeadingId) return [];
    const tail = this.currentDocument();
    const headings = tail ? (this.headingLists.get(tail.id) || []) : [];
    const ids = new Set(headingAncestorIds(headings, this.selectedHeadingId));
    return headings.filter((heading) => ids.has(heading.id));
  }

  /** 多级标题收束为预览区左侧的一棵树；只呈现真实父子结构，不显示 H1–H6 数字。 */
  private buildHeadingColumn(doc: DocItem, headings: HeadingItem[]): HTMLElement {
    const col = document.createElement("div");
    col.className = "zj-heading-panel";
    const list = document.createElement("div");
    list.className = "zj-list zj-heading-list";
    list.dataset.scrollKey = `__headings_${doc.id}__`;

    const depths = headingTreeDepths(headings);
    for (const index of visibleHeadingIndices(headings, this.collapsedHeadings)) {
      const heading = headings[index];
      const hasChildren = headings[index + 1]?.level > heading.level;
      const depth = depths[index];
      const row = document.createElement("div");
      row.className = "zj-heading-item";
      if (depth > 0) row.classList.add("zj-heading-item--nested");
      if (hasChildren) row.classList.add("zj-heading-item--parent");
      if (heading.id === this.selectedHeadingId) row.classList.add("zj-heading-item--active");
      row.dataset.headingId = heading.id;
      row.style.setProperty("--zj-heading-indent", String(depth));
      row.innerHTML = `
        <span class="zj-heading-guides" aria-hidden="true">
          ${Array.from({ length: depth }, (_, guide) => `<i class="zj-heading-guide${guide === depth - 1 ? " zj-heading-guide--last" : ""}" style="--zj-guide:${guide}"></i>`).join("")}
        </span>
        <span class="zj-heading-toggle${hasChildren ? "" : " zj-heading-toggle--empty"}" title="${hasChildren ? "展开或收起下级标题" : ""}">
          ${hasChildren ? `<svg><use xlink:href="#${this.collapsedHeadings.has(heading.id) ? "iconRight" : "iconDown"}"></use></svg>` : ""}
        </span>
        <span class="zj-heading-title" title="${escapeHTML(heading.title)}">${escapeHTML(heading.title)}</span>`;
      row.addEventListener("click", () => this.selectHeading(doc, heading.id));
      if (hasChildren) {
        row.querySelector<HTMLElement>(".zj-heading-toggle")!.addEventListener("click", (event) => {
          event.stopPropagation();
          if (this.collapsedHeadings.has(heading.id)) this.collapsedHeadings.delete(heading.id);
          else this.collapsedHeadings.add(heading.id);
          this.render();
        });
      }
      list.appendChild(row);
    }
    col.appendChild(list);
    return col;
  }

  /** 选中标题：预览只显示该标题范围；Yazi 模式同时记住，下次进入本文大纲时回到这里。 */
  private selectHeading(doc: DocItem, id: string): void {
    this.selectedHeadingId = id;
    if (this.slideMode()) this.slideCursor.set(`heading:${doc.id}`, id);
    this.render(true);
  }

  private headingWidthKey(): string {
    return `preview-heading:${this.widthNamespace()}`;
  }

  private setPreviewHeadingWidth(width: number): void {
    if (!this.previewHeadingHost || !this.previewMainEl) return;
    const max = Math.max(150, Math.min(360, this.previewMainEl.getBoundingClientRect().width - 340));
    const next = Math.min(max, Math.max(150, width));
    this.previewHeadingHost.style.width = `${Math.round(next)}px`;
    this.previewHeadingHost.style.flexBasis = `${Math.round(next)}px`;
  }

  private configurePreviewHeadings(doc: DocItem, headings: HeadingItem[]): void {
    if (!this.previewHeadingHost || !this.previewMainEl) return;
    const visible = this.store.data.settings.showHeadings && headings.length > 0;
    this.previewMainEl.classList.toggle("zj-preview-main--with-headings", visible);
    this.previewHeadingHost.replaceChildren();
    if (!visible) {
      this.previewHeadingHost.style.removeProperty("width");
      this.previewHeadingHost.style.removeProperty("flex-basis");
      return;
    }
    this.previewHeadingHost.appendChild(this.buildHeadingColumn(doc, headings));
    window.requestAnimationFrame(() => {
      if (!this.previewHeadingHost?.isConnected) return;
      const previewWidth = this.previewMainEl?.getBoundingClientRect().width || 0;
      this.setPreviewHeadingWidth(
        this.store.columnWidth(this.headingWidthKey()) || defaultHeadingPaneWidth(previewWidth)
      );
    });
  }

  private buildFooter(ctx: ColumnCtx): HTMLElement {
    const footer = document.createElement("div");
    footer.className = "zj-footer";
    const pref = this.store.sortPref(ctx.key);
    footer.innerHTML = `
      <button class="zj-fbtn${pref.by === "doctree" ? "" : " zj-fbtn--on"}" data-role="sort" title="本栏排序：${SORT_LABELS[pref.by]}（每一栏可分别设置并记忆）">
        <svg><use xlink:href="#${SORT_ICONS[pref.by]}"></use></svg>
      </button>
      <button class="zj-fbtn" data-role="add" title="在本栏新建文档">
        <svg><use xlink:href="#iconAdd"></use></svg>
      </button>`;
    footer.querySelector("[data-role=sort]")!.addEventListener("click", (e) => {
      e.stopPropagation();
      this.openSortMenu(ctx, e.currentTarget as HTMLElement);
    });
    footer.querySelector("[data-role=add]")!.addEventListener("click", (e) => {
      e.stopPropagation();
      void this.createDocIn(ctx);
    });
    return footer;
  }

  /** 一栏内若已展开子分支，工具条跟随最深的可见列表；否则控制该栏主列表。 */
  private buildActiveListFooter(ctx: ColumnCtx): HTMLElement {
    if (ctx.virtual) return this.buildTagResultFooter(ctx);
    return ctx.parentDoc ? this.buildFooter(ctx) : this.buildRootDocsFooter();
  }

  private buildList(ctx: ColumnCtx, items: DocItem[], level: number, pref = this.store.sortPref(ctx.key)): HTMLElement {
    const list = document.createElement("div");
    list.className = "zj-list";
    const sorted = sortItems(items, pref);
    if (!sorted.length) {
      const empty = document.createElement("div");
      empty.className = "zj-empty";
      empty.textContent = "（空）";
      list.appendChild(empty);
    }
    for (const item of sorted) {
      list.appendChild(this.buildItem(ctx, item, level));
    }
    this.bindDropTarget(list, ctx, null);
    return list;
  }

  private buildItem(
    ctx: ColumnCtx,
    item: DocItem,
    level: number,
    options: {
      treeDepth?: number;
      expanded?: boolean;
      /** 树形模式的一行：祖先路径、行键与是否展开。 */
      tree?: { trail: DocItem[]; key: string; expanded: boolean };
    } = {}
  ): HTMLElement {
    const el = document.createElement("div");
    const notebook = item.id === item.box ? this.notebooks.find((nb) => nb.id === item.id) : undefined;
    const tree = options.tree;
    el.className = "zj-item";
    const sel = this.chain[level];
    const onPath = tree
      ? level < this.chain.length && treeRowKey(this.chain.slice(0, level + 1).map((doc) => doc.id)) === tree.key
      : !!sel && sel.id === item.id;
    if (onPath) {
      el.classList.add(level === this.chain.length - 1 ? "zj-item--active" : "zj-item--selected");
    }
    el.draggable = !ctx.virtual && !notebook;
    el.dataset.id = item.id;
    if (options.treeDepth) {
      el.classList.add("zj-item--tree-child");
      el.style.setProperty("--zj-tree-depth", String(options.treeDepth));
    }
    if (tree) {
      el.classList.add("zj-item--tree-row");
      el.dataset.treeKey = tree.key;
      el.style.setProperty("--zj-tree-level", String(level));
    }
    const expanded = tree ? tree.expanded : !!options.expanded;
    const assignedNames = new Set(this.tagsForDoc(item));
    const assignedTags = this.documentTags.filter((tag) => assignedNames.has(tag.name));
    const toggle = !tree
      ? ""
      : item.subFileCount > 0
        ? `<span class="zj-tree-toggle${expanded ? " zj-tree-toggle--open" : ""}" title="${expanded ? "收起" : "展开"}"><svg><use xlink:href="#iconRight"></use></svg></span>`
        : `<span class="zj-tree-toggle zj-tree-toggle--empty"></span>`;
    const sub = item.subFileCount <= 0
      ? ""
      : tree
        ? `<span class="zj-item-sub"><span class="zj-item-count">${item.subFileCount}</span></span>`
        : `<span class="zj-item-sub"><span class="zj-item-count">${item.subFileCount}</span><svg class="zj-chevron"><use xlink:href="#${expanded ? "iconDown" : "iconRight"}"></use></svg></span>`;
    el.innerHTML = `
      ${toggle}
      ${iconHTML(item)}
      <span class="zj-item-title" title="${escapeHTML(item.title)}">${escapeHTML(item.title)}</span>
      ${assignedTags.length ? `<span class="zj-item-tags" title="${escapeHTML(assignedTags.map((tag) => tag.name).join("、"))}">${assignedTags.slice(0, 3).map((tag) => `<span class="zj-tag-dot" style="--zj-tag-color:${tag.color}"></span>`).join("")}</span>` : ""}
      ${sub}`;
    if (tree && item.subFileCount > 0) {
      el.querySelector<HTMLElement>(".zj-tree-toggle")!.addEventListener("click", (event) => {
        event.stopPropagation();
        this.lastItemClick = null;
        this.toggleTreeRow(tree.trail, item);
      });
    }

    // 单击立即展开与预览；跨重绘记录首击，第二击直接在原生编辑器打开。
    el.addEventListener("click", (event) => {
      const now = performance.now();
      if (itemClickAction(event.detail, now, item.id, this.lastItemClick) === "open") {
        this.lastItemClick = null;
        api.openDoc(this.app, item.id);
        return;
      }
      this.lastItemClick = { id: item.id, at: now };
      if (this.slideMode() && level !== this.chain.length - 1) {
        this.markSlideClick(event, () => api.openDoc(this.app, item.id));
      }
      this.markSelection(el);
      if (tree) void this.selectTreeItem(tree.trail, item);
      else void this.selectItem(level, item, false, !!options.treeDepth);
    });
    el.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (notebook) this.openNotebookMenu({ key: notebook.id, box: notebook.id, parentDoc: null, title: notebook.name }, notebook, e, el);
      else this.openItemMenu(ctx, item, e, el);
    });
    // 点击图标唤起思源原生的图标选择面板
    const docIcon = el.querySelector<HTMLElement>(".zj-icon");
    if (docIcon) {
      docIcon.title = "更换图标";
      docIcon.addEventListener("click", (e) => {
        e.stopPropagation();
        this.openIconPicker(docIcon, (emoji) => {
          void (notebook ? api.setNotebookIcon(notebook.id, emoji) : api.setDocIcon(item.id, emoji))
            .then(() => {
              syncNativeTreeIcon(notebook ? "notebook" : "doc", item.id, emoji);
              return this.fullRefresh();
            })
            .catch((err) => showMessage(`设置图标失败：${(err as Error).message}`, 6000, "error"));
        });
      });
    }

    if (!ctx.virtual && !notebook) {
      el.addEventListener("dragstart", (e) => {
        this.dragging = { kind: "doc", item, fromKey: ctx.key };
        el.classList.add("zj-item--dragging");
        e.dataTransfer!.effectAllowed = "move";
        e.dataTransfer!.setData("text/plain", item.id);
      });
      el.addEventListener("dragend", () => {
        this.dragging = null;
        this.clearDropMarks();
        el.classList.remove("zj-item--dragging");
      });
      this.bindDropTarget(el, ctx, item);
    }
    return el;
  }

  /** 某一层当前显示顺序的完整条目列表；第 0 层为第二栏全部分组按显示顺序拼接。 */
  private displayedColumn(level: number): DocItem[] {
    if (level === 0) {
      if (this.navigationSource === "tags") {
        const ctx = this.contextAtLevel(0);
        return ctx ? sortItems(this.tagDocs, this.prefFor(ctx)) : this.tagDocs;
      }
      if (this.singleNotebookRoots()) {
        const nb = this.shownNotebooks().find((item) => item.id === this.activeNotebook);
        if (!nb) return [];
        const ctx: ColumnCtx = { key: nb.id, box: nb.id, parentDoc: null, title: nb.name };
        return sortItems(this.rootLists.get(nb.id) || [], this.prefFor(ctx));
      }
      const result: DocItem[] = [];
      const sorted = sortNotebooks(this.shownNotebooks(), this.store.sortPref(NOTEBOOKS_KEY));
      for (const nb of sorted) {
        const ctx: ColumnCtx = { key: nb.id, box: nb.id, parentDoc: null, title: nb.name };
        result.push(...sortItems(this.rootLists.get(nb.id) || [], this.prefFor(ctx)));
      }
      return result;
    }
    const parent = this.chain[level - 1];
    if (!parent) return [];
    const ctx: ColumnCtx = { key: parent.id, box: parent.box, parentDoc: parent, title: parent.title };
    return sortItems(this.childLists[level - 1] || [], this.prefFor(ctx));
  }

  /**
   * 面板局部方向键导航：↑↓逐条移动，←→跨层级；
   * macOS 的 ⌘↑/⌘↓、Windows/Linux 的 Ctrl+↑/Ctrl+↓ 跳到当前栏首尾。
   */
  private onKeyDown = (e: KeyboardEvent, key: string = e.key): void => {
    if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(key)) return;
    const target = e.target as HTMLElement;
    if (target.isContentEditable || target.closest("input, textarea, select, [contenteditable=true]")) return;
    const edgeJump = isEdgeJumpShortcut(e, navigator.platform);
    // 只接管约定的首尾跳转；其他带修饰键的方向键留给思源或操作系统。
    if ((e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) && !edgeJump) return;
    e.preventDefault();
    e.stopPropagation();

    if (this.navigationSource === "tags" && this.chain.length === 0) {
      if (key === "ArrowUp" || key === "ArrowDown") {
        const tags = this.documentTags;
        if (!tags.length) return;
        const current = tags.findIndex((tag) => tag.id === this.activeTagId);
        const index = edgeJump
          ? (key === "ArrowDown" ? tags.length - 1 : 0)
          : (current < 0 ? 0 : current + (key === "ArrowDown" ? 1 : -1));
        if (index >= 0 && index < tags.length && index !== current) void this.loadTag(tags[index].id);
      } else if (key === "ArrowRight") {
        const first = this.slideEntryItem(`__tag_${this.activeTagId}__`, this.displayedColumn(0));
        if (first) void this.selectItem(0, first, true);
      }
      return;
    }

    // 未进入文档层级时，方向键在笔记本列表上移动。
    if (this.chain.length === 0) {
      const shown = sortNotebooks(this.shownNotebooks(), this.store.sortPref(NOTEBOOKS_KEY));
      if (!shown.length) return;
      if (key === "ArrowUp" || key === "ArrowDown") {
        const cur = shown.findIndex((n) => n.id === this.activeNotebook);
        const idx = edgeJump
          ? (key === "ArrowDown" ? shown.length - 1 : 0)
          : (cur < 0 ? 0 : cur + (key === "ArrowDown" ? 1 : -1));
        if (idx < 0 || idx >= shown.length) return;
        if (idx === cur) return;
        this.locateNotebook(shown[idx].id, true);
        return;
      }
      if (key === "ArrowRight") {
        const nb = shown.find((n) => n.id === this.activeNotebook) || shown[0];
        const ctx: ColumnCtx = { key: nb.id, box: nb.id, parentDoc: null, title: nb.name };
        const items = sortItems(this.rootLists.get(nb.id) || [], this.prefFor(ctx));
        const entry = this.slideEntryItem(nb.id, items);
        if (entry) void this.selectItem(0, entry, true, this.expandedColumnLevel < 0);
      }
      return;
    }

    const level = this.chain.length - 1;
    if (this.slideOutlineKey(key, edgeJump)) return;
    if (key === "ArrowUp" || key === "ArrowDown") {
      const list = this.displayedColumn(level);
      if (!list.length) return;
      const selected = this.chain[level];
      const cur = selected ? list.findIndex((d) => d.id === selected.id) : -1;
      const idx = edgeJump
        ? (key === "ArrowDown" ? list.length - 1 : 0)
        : (cur < 0 ? 0 : cur + (key === "ArrowDown" ? 1 : -1));
      if (idx < 0 || idx >= list.length) return;
      if (idx === cur) return;
      void this.selectItem(level, list[idx], true, this.expandedColumnLevel < 0);
      return;
    }
    if (key === "ArrowLeft") {
      if (this.chain.length > 1) {
        void this.selectItem(this.chain.length - 2, this.chain[this.chain.length - 2], true);
      } else if (this.chain.length === 1) {
        if (this.navigationSource === "tags") {
          this.resetTagSelection();
          return;
        }
        this.locateNotebook(this.activeNotebook!, true);
      }
      return;
    }
    // ArrowRight：进入子级（选中第一个子文档；Yazi 模式回到上次停留的子文档）
    const tail = this.chain[this.chain.length - 1];
    const entry = this.slideEntryItem(tail.id, this.displayedColumn(this.chain.length));
    if (entry) {
      void this.selectItem(this.chain.length, entry, true, true);
    }
  };

  /**
   * 方向键不要求先点一下面板：与思源自身一致，访达所在窗口是当前聚焦的面板、且没有在输入时即可使用；
   * 侧栏文档树等其他面板聚焦时，方向键仍归它们。
   */
  private arrowNavigationReady(event: KeyboardEvent): boolean {
    const bounds = this.root.getBoundingClientRect();
    if (!this.root.isConnected || bounds.width <= 0 || bounds.height <= 0) return false;
    if (document.querySelector(".b3-dialog, #commonMenu:not(.fn__none)")) return false;
    // 隐藏页签里残留焦点的编辑器不算正在输入。
    const typing = (el: EventTarget | null) => el instanceof Element
      && !!el.closest("input, textarea, select, [contenteditable=true]")
      && el.getClientRects().length > 0;
    if (typing(event.target) || typing(document.activeElement)) return false;
    if (this.root.contains(document.activeElement)) return true;
    const wnd = this.root.closest(".layout__wnd");
    return !wnd || wnd.classList.contains("layout__wnd--active");
  }

  /** 单键 S/F/T/I 仅在可见访达页签的非编辑状态生效；方向键、h/j/k/l 与回车另按思源的面板焦点判断。 */
  private onPanelShortcutKeyDown = (event: KeyboardEvent): void => {
    const arrow = ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(event.key)
      ? event.key
      : vimArrowKey(event);
    if (arrow) {
      if (!this.arrowNavigationReady(event)) return;
      this.onKeyDown(event, arrow);
      // 接管后把焦点交给面板，此后的按键与焦点样式都落在访达上。
      if (event.defaultPrevented && !this.root.contains(document.activeElement)) {
        this.root.focus({ preventScroll: true });
      }
      return;
    }
    if (isOpenShortcut(event)) {
      // 焦点停在面板里的按钮上时，回车仍按按钮处理。
      if (!this.arrowNavigationReady(event) || (event.target as Element).closest?.("button, a, [role=button]")) return;
      const doc = this.currentDocument();
      if (!doc) return;
      event.preventDefault();
      event.stopPropagation();
      api.openDoc(this.app, doc.id);
      return;
    }
    const bounds = this.root.getBoundingClientRect();
    if (!this.root.isConnected || bounds.width <= 0 || bounds.height <= 0) return;
    const settingsShortcut = isSettingsShortcut(event);
    const searchShortcut = isSearchShortcut(event);
    const tagShortcut = isTagShortcut(event);
    const infoShortcut = isInfoShortcut(event);
    if (!settingsShortcut && !searchShortcut && !tagShortcut && !infoShortcut) return;
    const editorSelector = "input, textarea, select, [contenteditable=true], .b3-dialog";
    const target = event.target as HTMLElement;
    if (document.querySelector(".b3-dialog")) return;
    if (target.closest(editorSelector) || (document.activeElement as HTMLElement | null)?.closest(editorSelector)) return;
    event.preventDefault();
    event.stopPropagation();
    if (settingsShortcut) this.openSettings();
    else if (searchShortcut) {
      if (!this.searchOpen) this.toggleSearch();
    } else if (tagShortcut) {
      void this.toggleTagMode();
    } else {
      this.togglePreviewInfo();
    }
  };

  private onDocumentPointerDown = (event: PointerEvent): void => {
    if (!this.searchOpen) return;
    const target = event.target as HTMLElement;
    if (target.closest(".zj-search-popover, [data-role=search]")) return;
    this.closeSearch();
  };

  private openSettings = (): void => {
    // 快捷键可能在指针刚离开分栏线时触发；先结束拖拽，并让弹窗期间的分栏线彻底失活。
    this.resizeCleanup?.();
    this.resizeCleanup = null;
    this.widthResizing = false;
    this.root.classList.remove("zj--resizing");
    this.root.classList.add("zj--settings-open");
    openSettingsDialog(this.notebooks, this.store.data.settings, (patch) => {
      const previousMode = this.columnMode();
      const previousMinimum = this.minimumDocumentLevel();
      const previousHeadings = this.store.data.settings.showHeadings;
      const previousAutoCollapse = this.store.data.settings.autoCollapseSiblings;
      this.store.updateSettings(patch);
      const tailHasChildren = !!this.chain.at(-1)?.subFileCount;
      const enteringTree = this.treeMode() && this.columnMode() !== previousMode;
      const nowAutoCollapse = this.store.data.settings.autoCollapseSiblings && !previousAutoCollapse;
      if (enteringTree || (this.treeMode() && nowAutoCollapse)) {
        // 换到树形或刚开启自动收起：只保留当前文档所在的路径。
        this.treeOpen = new Set(treePathKeys(this.chain.map((doc) => doc.id), tailHasChildren));
      }
      if ((this.columnMode() !== previousMode && !this.treeMode()) || this.minimumDocumentLevel() !== previousMinimum) {
        this.expandedColumnLevel = expandedLevelForChain(this.chain.length, tailHasChildren, this.minimumDocumentLevel());
      }
      if (!this.store.data.settings.showHeadings) this.selectedHeadingId = null;
      if (this.store.data.settings.showHeadings !== previousHeadings) this.headingLists.clear();
      void this.fullRefresh();
    }, () => this.root.classList.remove("zj--settings-open"));
  };

  /** 点击的即时选中反馈：仅同栏内换高亮，等待真正的展开渲染。 */
  private markSelection(el: HTMLElement): void {
    el.parentElement?.querySelectorAll(".zj-item--active, .zj-item--selected").forEach((n) => {
      n.classList.remove("zj-item--active", "zj-item--selected");
    });
    el.classList.add("zj-item--active");
  }

  /** 思源原生 emoji/图标面板；确认选择后回调（空串 = 移除图标）。 */
  private openIconPicker(anchor: HTMLElement, apply: (emoji: string) => void): void {
    const rect = anchor.getBoundingClientRect();
    openEmoji({
      position: { x: rect.left, y: rect.bottom + 4 },
      selectedCB: (emoji) => apply(emoji)
    });
  }

  private clearDropMarks(): void {
    this.root.querySelectorAll(".zj-drop-before,.zj-drop-after,.zj-drop-into").forEach((el) => {
      el.classList.remove("zj-drop-before", "zj-drop-after", "zj-drop-into");
    });
  }

  // ---------- 交互 ----------

  /** 点击笔记本定位父级并收起更深层列；访达模式同时换载第二栏。 */
  private locateNotebook(id: string, revealSelection = false): void {
    this.cancelPendingSoftRefresh();
    this.selectionSeq += 1;
    this.loadSeq += 1;
    this.navigationSource = "tree";
    this.activeNotebook = id;
    this.chain = [];
    this.childLists = [];
    this.selectedHeadingId = null;
    this.expandedColumnLevel = this.minimumDocumentLevel();
    this.collapseTreeForNewPlace();
    this.store.setLastNotebook(id);
    // Yazi 模式退回笔记本层时，一级文档已在手，先平移再后台核对，不等接口往返。
    if (this.slideMode() && this.rootLists.has(id)) this.render(true);
    if (this.singleNotebookRoots() || this.boxDocEnabled) {
      void this.fullRefresh(revealSelection || this.slideMode());
    } else {
      this.render(revealSelection);
    }
  }

  private async selectItem(
    level: number,
    item: DocItem,
    revealSelection = false,
    fromInlineTree = false
  ): Promise<void> {
    if (item.id === item.box) {
      this.locateNotebook(item.box, revealSelection);
      return;
    }
    // 方向键与面包屑沿当前文档链移动，祖先就是链上的前几项。
    if (this.treeMode()) {
      await this.selectTreeItem(this.chain.slice(0, level), item, revealSelection);
      return;
    }
    this.cancelPendingSoftRefresh();
    this.loadSeq += 1;
    const seq = ++this.selectionSeq;
    const slide = this.slideMode();
    if (slide) {
      const parentKey = this.slideParentKey(level, item);
      if (parentKey) this.slideCursor.set(parentKey, item.id);
      // 平移后的左右两栏都应让当前路径可见。
      revealSelection = true;
    }
    this.chain = [...this.chain.slice(0, level), item];
    this.childLists = this.childLists.slice(0, level);
    // 下一级先用读过的子文档占位，避免右栏先空后满。
    const cachedChildren = slide && item.subFileCount > 0 ? this.treeChildren.get(item.id) : undefined;
    if (cachedChildren) this.childLists[level] = cachedChildren;
    this.selectedHeadingId = null;
    this.expandedColumnLevel = nextExpandedColumnLevel(
      this.expandedColumnLevel,
      level,
      fromInlineTree,
      item.subFileCount > 0,
      this.minimumDocumentLevel()
    );
    this.activeNotebook = item.box;
    this.store.setLastNotebook(item.box);
    // 先反馈选中状态，不让子文档接口的耗时拖慢点击响应。
    this.render(revealSelection);
    const childrenPromise = item.subFileCount > 0
      ? api.listDocs(item.box, item.path)
      : Promise.resolve<DocItem[]>([]);
    const wantHeadings = this.wantsHeadings(item);
    const headingsPromise = wantHeadings
      ? api.listHeadings(item.id).catch(() => [])
      : Promise.resolve<HeadingItem[]>([]);
    const tagTrailPromise = this.navigationSource === "tags" && level === 0
      ? api.getDocTrail(item).catch(() => [item])
      : Promise.resolve<DocItem[] | null>(null);
    try {
      const [children, headings, tagTrail] = await Promise.all([childrenPromise, headingsPromise, tagTrailPromise]);
      if (seq !== this.selectionSeq || this.destroyed) return;
      if (item.subFileCount > 0) {
        this.childLists[level] = children;
        this.treeChildren.set(item.id, children);
      }
      if (wantHeadings) this.headingLists.set(item.id, headings);
      if (tagTrail) this.tagBaseTrail = tagTrail;
    } catch (err) {
      if (seq !== this.selectionSeq || this.destroyed) return;
      showMessage(`读取文档层级失败：${(err as Error).message}`, 6000, "error");
    }
    // 子文档与标题并行读取，只补一次渲染，避免同一次点击连续抖动。
    if (seq === this.selectionSeq && !this.destroyed) this.render(revealSelection);
  }

  private openSortMenu(ctx: ColumnCtx, anchor: HTMLElement): void {
    const menu = new Menu();
    const pref = this.store.sortPref(ctx.key);
    for (const by of SORT_ORDER) {
      menu.addItem({
        icon: SORT_ICONS[by],
        checked: pref.by === by,
        label: SORT_LABELS[by],
        click: () => this.applySort(ctx, by)
      });
    }
    const rect = anchor.getBoundingClientRect();
    menu.open({ x: rect.left, y: rect.top, isLeft: false });
  }

  private applySort(ctx: ColumnCtx, by: SortBy): void {
    if (by === "custom" && !(this.store.sortPref(ctx.key).manual || []).length) {
      // 首次切自定义：以当前显示顺序为基准
      const items = this.itemsOf(ctx);
      const displayed = sortItems(items, this.store.sortPref(ctx.key)).map((d) => d.id);
      this.store.setManualOrder(ctx.key, displayed);
    } else {
      this.store.setSortBy(ctx.key, by);
    }
    this.render();
  }

  private itemsOf(ctx: ColumnCtx): DocItem[] {
    if (ctx.virtual === "tag") return this.tagDocs;
    if (!ctx.parentDoc) return this.rootLists.get(ctx.box) || [];
    const level = this.chain.findIndex((d) => d.id === ctx.parentDoc!.id);
    if (level >= 0 && this.childLists[level]) return this.childLists[level];
    return this.treeChildren.get(ctx.parentDoc.id) || [];
  }

  private openItemMenu(ctx: ColumnCtx, item: DocItem, e: MouseEvent, itemEl: HTMLElement): void {
    const menu = new Menu();
    menu.addItem({
      icon: "iconFile",
      label: "打开",
      click: () => api.openDoc(this.app, item.id)
    });
    menu.addSeparator();
    menu.addItem({
      icon: "iconTags",
      label: "设置标签…",
      click: () => void this.assignTags(item)
    });
    menu.addItem({
      icon: "iconAdd",
      label: "新建标签并添加…",
      click: () => void this.createTag(item)
    });
    menu.addSeparator();
    menu.addItem({
      icon: "iconAdd",
      label: "新建子文档",
      click: () => void this.createDocIn({ key: item.id, box: item.box, parentDoc: item, title: item.title })
    });
    if (!ctx.virtual) {
      menu.addItem({
        icon: "iconAdd",
        label: "新建同级文档",
        click: () => void this.createDocIn(ctx)
      });
    }
    menu.addSeparator();
    menu.addItem({
      icon: "iconEdit",
      label: "重命名",
      click: () => this.startRenameDoc(item, itemEl)
    });
    menu.addItem({
      icon: "iconMove",
      label: "移动到…",
      click: () => void this.moveViaDialog(item)
    });
    menu.addSeparator();
    menu.addItem({
      icon: "iconTrashcan",
      label: "删除",
      click: () => {
        confirm(
          "删除文档",
          `将删除「${escapeHTML(item.title)}」${item.subFileCount > 0 ? "及其全部子文档" : ""}，可在 数据历史 中恢复。`,
          () => {
            void api.removeDocByID(item.id)
              .then(() => {
                return this.fullRefresh();
              })
              .catch((err) => showMessage(`删除失败：${(err as Error).message}`, 6000, "error"));
          }
        );
      }
    });
    menu.open({ x: e.clientX, y: e.clientY });
  }

  private async assignTags(item: DocItem): Promise<void> {
    const tags = this.documentTags;
    if (!tags.length) {
      await this.createTag(item);
      return;
    }
    const selected = await assignTagsDialog(item.title, tags, this.tagsForDoc(item));
    if (!selected) return;
    try {
      await api.setDocumentTags(item.id, selected);
      selected.forEach((name) => this.store.removePendingTag(name));
      await this.fullRefresh(true);
    } catch (error) {
      showMessage(`设置标签失败：${(error as Error).message}`, 6000, "error");
    }
  }

  private openNotebookMenu(ctx: ColumnCtx, nb: NotebookInfo, e: MouseEvent, cellEl: HTMLElement): void {
    const menu = new Menu();
    if (this.boxDocEnabled) {
      menu.addItem({ icon: "iconFile", label: "在新标签页打开", click: () => api.openDoc(this.app, nb.id) });
      menu.addSeparator();
    }
    menu.addItem({
      icon: "iconAdd",
      label: "在根部新建文档",
      click: () => void this.createDocIn(ctx)
    });
    menu.addItem({
      icon: "iconAdd",
      label: "新建笔记本",
      click: () => void this.createNotebookPrompt()
    });
    menu.addItem({
      icon: SORT_ICONS[this.store.sortPref(NOTEBOOKS_KEY).by],
      label: "笔记本排序",
      submenu: NOTEBOOK_SORTS.map((sort) => ({
        icon: SORT_ICONS[sort.by],
        label: sort.label,
        checked: this.store.sortPref(NOTEBOOKS_KEY).by === sort.by,
        click: () => this.applyNotebookSort(sort.by)
      }))
    });
    menu.addSeparator();
    menu.addItem({
      icon: "iconEdit",
      label: "重命名",
      click: () => {
        const titleEl = cellEl.querySelector<HTMLElement>(".zj-item-title");
        if (!titleEl) return;
        this.inlineRename(titleEl, nb.name, async (name) => {
          try {
            await api.renameNotebook(nb.id, name);
            await this.fullRefresh();
          } catch (err) {
            showMessage(`重命名失败：${(err as Error).message}`, 6000, "error");
          }
        });
      }
    });
    menu.addItem({
      icon: "iconClose",
      label: "关闭笔记本",
      click: () => {
        confirm("关闭笔记本", `关闭「${escapeHTML(nb.name)}」后它将从面板与文档树中隐藏，可随时在文档树中重新打开。`, () => {
          void api.closeNotebook(nb.id)
            .then(() => this.fullRefresh())
            .catch((err) => showMessage(`关闭失败：${(err as Error).message}`, 6000, "error"));
        });
      }
    });
    menu.addItem({
      icon: "iconTrashcan",
      label: "删除笔记本",
      click: () => {
        confirm(
          "⚠️ 删除笔记本",
          `将删除笔记本「${escapeHTML(nb.name)}」及其全部文档！此操作不像删除文档那样可以轻易恢复，仅能依靠数据仓库快照找回。若只是暂不使用，请改用「关闭笔记本」。`,
          () => {
            void api.removeNotebook(nb.id)
              .then(() => this.fullRefresh())
              .catch((err) => showMessage(`删除失败：${(err as Error).message}`, 6000, "error"));
          }
        );
      }
    });
    menu.open({ x: e.clientX, y: e.clientY });
  }

  private async createNotebookPrompt(): Promise<void> {
    const name = await textPrompt("新建笔记本", "", "笔记本名称");
    if (!name) return;
    try {
      await api.createNotebook(name);
      await this.fullRefresh();
    } catch (err) {
      showMessage(`新建笔记本失败：${(err as Error).message}`, 6000, "error");
    }
  }

  private async createDocIn(ctx: ColumnCtx): Promise<void> {
    const title = await textPrompt(
      ctx.parentDoc ? `在「${ctx.title}」下新建文档` : `在「${ctx.title}」根部新建文档`,
      "", "文档标题"
    );
    if (!title) return;
    const titleError = validateDocTitle(title);
    if (titleError) {
      showMessage(titleError, 5000, "error");
      return;
    }
    try {
      const parentHPath = ctx.parentDoc ? await api.getHPathByID(ctx.parentDoc.id) : "";
      const id = await api.createDocWithMd(ctx.box, `${parentHPath}/${title}`);
      if (this.prefFor(ctx).by === "custom") {
        this.store.setManualOrder(ctx.key, [...(this.store.sortPref(ctx.key).manual || []), id]);
      }
      await this.fullRefresh();
    } catch (err) {
      showMessage(`新建失败：${(err as Error).message}`, 6000, "error");
    }
  }

  /** 就地重命名文档：直接在条目标题上编辑，不弹窗。 */
  private startRenameDoc(item: DocItem, itemEl: HTMLElement): void {
    const titleEl = itemEl.querySelector<HTMLElement>(".zj-item-title");
    if (!titleEl) return;
    this.inlineRename(titleEl, item.title, async (name) => {
      const titleError = validateDocTitle(name);
      if (titleError) {
        showMessage(titleError, 5000, "error");
        return;
      }
      try {
        await api.renameDocByID(item.id, name);
        await this.fullRefresh();
      } catch (err) {
        showMessage(`重命名失败：${(err as Error).message}`, 6000, "error");
      }
    });
  }

  /**
   * 通用就地改名：标题变为可编辑，Enter 确认、Esc 取消、失焦确认。
   * 编辑期间挂起拖拽与单击展开，避免误触。
   */
  private inlineRename(titleEl: HTMLElement, oldName: string, apply: (name: string) => Promise<void>): void {
    let row = titleEl.closest<HTMLElement>(".zj-item, .zj-nbcell");
    const itemId = row?.dataset.id;
    const notebookId = row?.dataset.nbId;
    const wasDraggable = row?.draggable ?? false;
    if (row) row.draggable = false;
    this.cancelPendingSoftRefresh();
    this.inlineRenaming = true;

    let done = false;
    let pointerLeftEditor = false;
    let pointerGuard: ((event: PointerEvent) => void) | null = null;
    const finish = (commit: boolean) => {
      if (done) return;
      done = true;
      if (pointerGuard) document.removeEventListener("pointerdown", pointerGuard, true);
      this.inlineRenaming = false;
      titleEl.contentEditable = "false";
      titleEl.classList.remove("zj-renaming");
      if (row) row.draggable = wasDraggable;
      const name = (titleEl.textContent || "").trim();
      if (!commit || !name || name === oldName) {
        titleEl.textContent = oldName;
        if (this.softRefreshPending) this.onFocusOut();
        return;
      }
      this.softRefreshPending = false;
      void apply(name);
    };

    // 思源菜单关闭后还会异步恢复一次焦点，必须等它彻底结束再进入编辑态。
    window.setTimeout(() => {
      if (!titleEl.isConnected) {
        const selector = itemId
          ? `.zj-item[data-id="${CSS.escape(itemId)}"] .zj-item-title`
          : notebookId
            ? `.zj-nbcell[data-nb-id="${CSS.escape(notebookId)}"] .zj-item-title`
            : "";
        const replacement = selector ? this.root.querySelector<HTMLElement>(selector) : null;
        if (!replacement) {
          finish(false);
          return;
        }
        titleEl = replacement;
        row = titleEl.closest<HTMLElement>(".zj-item, .zj-nbcell");
        if (row) row.draggable = false;
      }
      titleEl.contentEditable = "true";
      titleEl.classList.add("zj-renaming");
      titleEl.textContent = oldName;
      titleEl.focus();
      const range = document.createRange();
      range.selectNodeContents(titleEl);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);

      titleEl.addEventListener("keydown", (e) => {
        e.stopPropagation();
        if (e.key === "Enter") {
          e.preventDefault();
          finish(true);
        } else if (e.key === "Escape") {
          e.preventDefault();
          finish(false);
        }
      });
      const editingStartedAt = performance.now();
      pointerGuard = (event: PointerEvent) => {
        if (!titleEl.contains(event.target as Node)) pointerLeftEditor = true;
      };
      document.addEventListener("pointerdown", pointerGuard, true);
      titleEl.addEventListener("blur", () => {
        // 菜单关闭的尾声偶尔会触发一次 blur；它并非用户主动结束重命名。
        if (!done && !pointerLeftEditor && performance.now() - editingStartedAt < 1600 && titleEl.isConnected) {
          window.setTimeout(() => {
            if (!done && titleEl.isConnected) titleEl.focus({ preventScroll: true });
          }, 0);
          return;
        }
        finish(true);
      });
      titleEl.addEventListener("click", (e) => e.stopPropagation());
      titleEl.addEventListener("dblclick", (e) => e.stopPropagation());
    }, 140);
  }

  private async moveViaDialog(item: DocItem): Promise<void> {
    const target = await pickMoveTarget(item.id);
    if (!target) return;
    try {
      if (target.kind === "doc") {
        await api.moveDocsByID([item.id], target.id);
      } else {
        await api.moveDocsToNotebookRoot([item.path], target.id);
      }
      showMessage(`已移动「${escapeHTML(item.title)}」到「${escapeHTML(target.title)}」`, 4000, "info");
      await this.fullRefresh();
    } catch (err) {
      showMessage(`移动失败：${(err as Error).message}`, 6000, "error");
    }
  }

  // ---------- 预览面板 ----------

  /** 卷尾预览列：DOM 跨渲染常驻复用，只有切换文档时才重建内容，避免闪烁。 */
  private ensurePreviewPanel(): HTMLElement {
    if (this.previewPanel) {
      this.updatePreviewFontScale();
      return this.previewPanel;
    }
    const panel = document.createElement("div");
    panel.className = "zj-preview zj-preview--empty";
    panel.innerHTML = `
      <div class="zj-preview-main">
        <div class="zj-preview-heading-host"></div>
        <div class="zj-preview-heading-resizer" title="拖动调整标题栏宽度；双击恢复默认"></div>
        <div class="zj-preview-doc"></div>
      </div>
      <div class="zj-preview-info-divider">
        <button type="button" class="zj-preview-info-toggle" aria-expanded="true" title="收起信息面板">
          <svg><use xlink:href="#iconDown"></use></svg>
        </button>
      </div>
      <div class="zj-preview-info"></div>`;
    this.previewPanel = panel;
    this.previewMainEl = panel.querySelector(".zj-preview-main") as HTMLElement;
    this.previewHeadingHost = panel.querySelector(".zj-preview-heading-host") as HTMLElement;
    this.previewDocHost = panel.querySelector(".zj-preview-doc") as HTMLElement;
    this.previewInfoEl = panel.querySelector(".zj-preview-info") as HTMLElement;
    this.previewInfoToggle = panel.querySelector(".zj-preview-info-toggle") as HTMLButtonElement;
    this.previewInfoToggle.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.togglePreviewInfo();
    });
    this.previewFontResizeObserver = new ResizeObserver(() => this.updatePreviewFontScale());
    this.previewFontResizeObserver.observe(this.previewDocHost);
    this.updatePreviewFontScale();
    this.setPreviewInfoCollapsed(this.store.data.state.infoCollapsed === true, false);
    this.previewHeadingResizeObserver = new ResizeObserver(() => {
      if (!this.previewMainEl?.classList.contains("zj-preview-main--with-headings")) return;
      if (this.root.classList.contains("zj--resizing")) return;
      if (this.store.columnWidth(this.headingWidthKey())) return;
      this.setPreviewHeadingWidth(defaultHeadingPaneWidth(this.previewMainEl.getBoundingClientRect().width));
    });
    this.previewHeadingResizeObserver.observe(this.previewMainEl);
    const headingResizer = panel.querySelector<HTMLElement>(".zj-preview-heading-resizer")!;
    headingResizer.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 || !this.previewMainEl?.classList.contains("zj-preview-main--with-headings")) return;
      event.preventDefault();
      event.stopPropagation();
      const startX = event.clientX;
      const startWidth = this.previewHeadingHost!.getBoundingClientRect().width;
      const move = (moveEvent: PointerEvent) => this.setPreviewHeadingWidth(startWidth + moveEvent.clientX - startX);
      const finish = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", finish);
        window.removeEventListener("pointercancel", finish);
        window.removeEventListener("blur", finish);
        this.store.setColumnWidth(this.headingWidthKey(), this.previewHeadingHost!.getBoundingClientRect().width);
        this.endWidthResize();
      };
      this.beginWidthResize(finish);
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", finish, { once: true });
      window.addEventListener("pointercancel", finish, { once: true });
      window.addEventListener("blur", finish, { once: true });
    });
    headingResizer.addEventListener("dblclick", (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.resizeCleanup?.();
      this.store.clearColumnWidth(this.headingWidthKey());
      this.setPreviewHeadingWidth(defaultHeadingPaneWidth(this.previewMainEl!.getBoundingClientRect().width));
    });
    return panel;
  }

  private resetPreview(): void {
    this.previewSeq += 1;
    window.clearTimeout(this.previewTimer);
    this.destroyProtyle();
    this.previewDocId = null;
    this.previewDocMtime = 0;
    this.previewHeadingId = null;
    this.previewScopeObserver?.disconnect();
    this.previewScopeObserver = null;
    window.cancelAnimationFrame(this.previewScopeFrame);
    window.cancelAnimationFrame(this.previewInfoResizeFrame);
    window.clearTimeout(this.previewInfoAnimationTimer);
    this.previewInfoResizeObserver?.disconnect();
    this.previewInfoResizeObserver = null;
    if (this.previewPanel) {
      this.destroyGraph();
      this.previewHeadingHost?.replaceChildren();
      this.previewMainEl?.classList.remove("zj-preview-main--with-headings");
      this.previewDocHost!.innerHTML = "";
      this.previewInfoEl!.innerHTML = "";
      this.previewInfoEl!.style.removeProperty("--zj-info-height");
      this.previewPanel.classList.remove("zj-preview--heading");
      this.previewPanel.classList.add("zj-preview--empty");
    }
  }

  /** 信息面板折叠后仍保留分界线中央按钮；再次点击恢复动态内容高度。 */
  private togglePreviewInfo(): void {
    const panel = this.previewPanel;
    if (!panel
      || panel.classList.contains("zj-preview--info-moved")
      || panel.classList.contains("zj-preview--empty")
      || panel.classList.contains("zj-preview--heading")
      || !this.previewInfoEl?.firstElementChild) return;
    const collapsed = !panel.classList.contains("zj-preview--info-collapsed");
    this.setPreviewInfoCollapsed(collapsed);
    this.store.setInfoCollapsed(collapsed);
  }

  private setPreviewInfoCollapsed(collapsed: boolean, animate = true): void {
    const panel = this.previewPanel;
    const toggle = this.previewInfoToggle;
    const info = this.previewInfoEl;
    if (!panel || !toggle || !info) return;
    window.clearTimeout(this.previewInfoAnimationTimer);
    panel.classList.toggle("zj-preview--info-animating", animate);
    panel.classList.toggle("zj-preview--info-collapsed", collapsed);
    toggle.setAttribute("aria-expanded", String(!collapsed));
    toggle.title = collapsed ? "展开信息面板" : "收起信息面板";
    const use = toggle.querySelector("use");
    use?.setAttribute("xlink:href", collapsed ? "#iconUp" : "#iconDown");
    if (animate) {
      const finish = (): void => {
        info.removeEventListener("transitionend", onEnd);
        panel.classList.remove("zj-preview--info-animating");
        window.clearTimeout(this.previewInfoAnimationTimer);
      };
      const onEnd = (event: TransitionEvent): void => {
        if (event.target === info && event.propertyName === "height") finish();
      };
      info.addEventListener("transitionend", onEnd);
      this.previewInfoAnimationTimer = window.setTimeout(finish, 260);
    }
    if (!collapsed) window.requestAnimationFrame(() => this.bindPreviewInfoHeight());
  }

  /**
   * 信息区按真实内容高度推动分割线；ResizeObserver 同时覆盖关系图画布二次定高。
   * CSS 的 max-height 负责截住过长反链，此处只提供未截断前的自然高度。
   */
  private bindPreviewInfoHeight(): void {
    window.cancelAnimationFrame(this.previewInfoResizeFrame);
    this.previewInfoResizeObserver?.disconnect();
    this.previewInfoResizeObserver = null;
    const info = this.previewInfoEl;
    const content = info?.firstElementChild as HTMLElement | null;
    if (!info || !content) return;

    const update = (): void => {
      window.cancelAnimationFrame(this.previewInfoResizeFrame);
      this.previewInfoResizeFrame = window.requestAnimationFrame(() => {
        if (this.destroyed || !content.isConnected || this.previewInfoEl !== info) return;
        const style = getComputedStyle(info);
        const chrome = [style.paddingTop, style.paddingBottom, style.borderTopWidth, style.borderBottomWidth]
          .reduce((sum, value) => sum + (Number.parseFloat(value) || 0), 0);
        info.style.setProperty("--zj-info-height", `${Math.max(90, Math.ceil(content.scrollHeight + chrome))}px`);
      });
    };
    this.previewInfoResizeObserver = new ResizeObserver(update);
    this.previewInfoResizeObserver.observe(content);
    update();
  }

  private updatePreview(doc: DocItem, heading: HeadingItem | null): void {
    const nextHeadingId = heading?.id || null;
    const scopeChanged = nextHeadingId !== this.previewHeadingId;
    this.previewHeadingId = nextHeadingId;
    this.previewPanel?.classList.toggle("zj-preview--heading", !!heading);
    this.previewPanel?.classList.remove("zj-preview--empty");
    // 同一篇且内容未变：什么都不做，重复 render 不会引起任何闪烁
    if (doc.id === this.previewDocId && doc.mtime === this.previewDocMtime
      && doc.subFileCount === this.previewDocSubFileCount) {
      if (scopeChanged) this.applyPreviewScope(true);
      return;
    }
    const isNewDoc = doc.id !== this.previewDocId;
    this.previewDocId = doc.id;
    this.previewDocMtime = doc.mtime;
    this.previewDocSubFileCount = doc.subFileCount;
    const seq = ++this.previewSeq;
    window.clearTimeout(this.previewTimer);
    // 连续点击保留短防抖；同篇内容更新沿用原有温和延迟。
    this.previewTimer = window.setTimeout(() => {
      void this.loadPreview(seq, doc);
    }, previewLoadDelay(isNewDoc));
  }

  /**
   * 标题范围仍复用整篇可编辑 Protyle，只隐藏所选标题范围之外的顶层块。
   * 这样既准确覆盖“直到下一个同级/更高标题”，也保留原有内嵌编辑能力。
   */
  private applyPreviewScope(resetScroll = false, target?: HTMLElement): void {
    const live = target || this.previewDocHost?.querySelector<HTMLElement>(".zj-preview-buf--live");
    const wysiwyg = live?.querySelector<HTMLElement>(".protyle-wysiwyg");
    if (!live || !wysiwyg) return;
    const blocks = Array.from(wysiwyg.children).filter((node): node is HTMLElement => node instanceof HTMLElement);
    blocks.forEach((block) => block.classList.remove("zj-preview-scope-hidden"));
    const heading = this.currentHeading();
    if (heading) {
      const start = blocks.findIndex((block) => block.dataset.nodeId === heading.id);
      if (start >= 0) {
        const levels = blocks.map((block) => block.dataset.type === "NodeHeading"
          ? (Number(block.dataset.subtype?.replace(/^h/, "")) || 1)
          : 7);
        const [, end] = headingSectionBounds(levels, start);
        blocks.forEach((block, index) => {
          if (index < start || index >= end) block.classList.add("zj-preview-scope-hidden");
        });
      }
    }
    if (resetScroll) {
      const content = live.querySelector<HTMLElement>(".protyle-content");
      if (content) content.scrollTop = 0;
    }
  }

  private bindPreviewScope(target?: HTMLElement): void {
    this.previewScopeObserver?.disconnect();
    const wysiwyg = (target || this.previewDocHost)
      ?.querySelector<HTMLElement>(".protyle-wysiwyg");
    if (!wysiwyg) return;
    this.previewScopeObserver = new MutationObserver(() => {
      window.cancelAnimationFrame(this.previewScopeFrame);
      this.previewScopeFrame = window.requestAnimationFrame(() => this.applyPreviewScope(false, target));
    });
    this.previewScopeObserver.observe(wysiwyg, { childList: true });
  }

  private async loadPreview(seq: number, doc: DocItem): Promise<void> {
    if (seq !== this.previewSeq || this.destroyed || !this.previewDocHost) return;
    const host = this.previewDocHost;

    // 清掉上一次尚未上屏的缓冲
    host.querySelectorAll(":scope > .zj-preview-buf:not(.zj-preview-buf--live)").forEach((el) => el.remove());
    try {
      this.pendingProtyle?.destroy();
    } catch {
      // 已随 DOM 回收
    }
    this.pendingProtyle = null;

    // 双缓冲：新预览渲染完成后一次性顶替旧画面，期间旧画面保持可见
    const buf = document.createElement("div");
    buf.className = "zj-preview-buf";
    host.appendChild(buf);

    const oldProtyle = this.protyle;
    const oldLive = host.querySelector<HTMLElement>(":scope > .zj-preview-buf--live");
    let newP: Protyle | null = null;
    let committed = false;
    const commit = () => {
      if (committed) return;
      committed = true;
      if (seq !== this.previewSeq || this.destroyed || !buf.isConnected) {
        try {
          newP?.destroy();
        } catch {
          // 忽略
        }
        if (this.pendingProtyle === newP) this.pendingProtyle = null;
        buf.remove();
        return;
      }
      this.protyle = newP;
      if (this.pendingProtyle === newP) this.pendingProtyle = null;
      // 让通用的滚动位置保存/恢复机制覆盖预览正文
      const content = buf.querySelector<HTMLElement>(".protyle-content");
      if (content) content.dataset.scrollKey = "__preview_content__";
      // 先把范围应用到即将上屏的新缓冲，不能误作用到仍在淡出的旧画面。
      buf.classList.add("zj-preview-buf--live");
      this.applyPreviewScope(true, buf);
      this.bindPreviewScope(buf);
      if (!oldLive || oldLive === buf) {
        try {
          oldProtyle?.destroy();
        } catch {
          // 忽略
        }
        return;
      }
      // 新旧正文短暂重叠交叉淡化：旧画面不先清空，避免切换时出现白闪或“硬跳”。
      window.requestAnimationFrame(() => window.requestAnimationFrame(() => {
        if (!buf.isConnected) return;
        oldLive.classList.remove("zj-preview-buf--live");
        oldLive.classList.add("zj-preview-buf--leaving");
        window.setTimeout(() => {
          oldLive.remove();
          try {
            oldProtyle?.destroy();
          } catch {
            // 忽略
          }
        }, 170);
      }));
    };

    try {
      newP = new Protyle(this.app, buf, {
        blockId: doc.id,
        action: ["cb-get-all"],
        render: {
          background: false,
          title: false,
          gutter: false,
          breadcrumb: false,
          scroll: true
        },
        after: () => commit()
      });
      this.pendingProtyle = newP;
      // 兜底：极端情况下 after 不触发也要上屏
      window.setTimeout(commit, 1500);
    } catch (err) {
      buf.innerHTML = `<div class="zj-preview-loading">预览失败：${escapeHTML((err as Error).message)}</div>`;
      commit();
    }

    try {
      const [info, backs, graph] = await Promise.all([
        api.getDocInfo(doc.id),
        api.getBacklinks(doc.id),
        api.getLocalGraph(doc.id)
      ]);
      if (seq !== this.previewSeq || this.destroyed || !this.previewInfoEl) return;
      const hasGraph = graph.nodes.length > 1;
      this.destroyGraph();
      this.previewInfoEl.innerHTML = this.renderInfoHTML(doc, info, backs, hasGraph);
      this.previewInfoEl.animate(
        [{ opacity: 0.45 }, { opacity: 1 }],
        { duration: 150, easing: "ease-out" }
      );
      this.previewInfoEl.querySelectorAll<HTMLElement>("[data-open-id]").forEach((el) => {
        el.addEventListener("click", () => api.openDoc(this.app, el.dataset.openId!));
      });
      if (hasGraph) {
        const canvas = this.previewInfoEl.querySelector<HTMLCanvasElement>(".zj-graph");
        if (canvas) {
          drawLocalGraph(canvas, graph.nodes, graph.links, doc.id, (id) => api.openDoc(this.app, id));
        }
      }
      this.bindPreviewInfoHeight();
    } catch (err) {
      if (seq !== this.previewSeq || this.destroyed || !this.previewInfoEl) return;
      this.destroyGraph();
      this.previewInfoEl.innerHTML = `<div class="zj-preview-loading">信息读取失败：${escapeHTML((err as Error).message)}</div>`;
      this.bindPreviewInfoHeight();
    }
  }

  private renderInfoHTML(doc: DocItem, info: api.DocInfo, backs: api.BacklinkSummary, hasGraph: boolean): string {
    const meta: Array<[string, string]> = [
      ["创建", fmtTime(doc.ctime)],
      ["更新", fmtTime(doc.mtime)]
    ];
    if (doc.subFileCount > 0) meta.push(["子文档", String(doc.subFileCount)]);
    if (backs.mentionsCount > 0) meta.push(["提及", String(backs.mentionsCount)]);
    const metaRows = meta
      .map(([k, v]) => `<div class="zj-meta-row"><span class="zj-meta-key">${k}</span><span class="zj-meta-val">${escapeHTML(v)}</span></div>`)
      .join("");

    const ial = info.ial || {};
    const nativeTags = [...new Set((ial.tags || this.tagsForDoc(doc).join(","))
      .split(",").map((tag) => tag.trim()).filter(Boolean))];
    const tagsHTML = nativeTags.length
      ? `<div class="zj-meta-row zj-meta-row--tags">
          <span class="zj-meta-key">标签</span>
          <span class="zj-info-tags">${nativeTags.map((name) => `<span class="zj-info-tag"><span class="zj-tag-dot" style="--zj-tag-color:${this.colorForTag(name)}"></span>${escapeHTML(name)}</span>`).join("")}</span>
        </div>`
      : "";
    const chips: string[] = [];
    if (ial.bookmark) chips.push(`<span class="zj-chip zj-chip--bookmark" title="书签">🔖 ${escapeHTML(ial.bookmark)}</span>`);
    if (ial.name) chips.push(`<span class="zj-chip" title="命名">${escapeHTML(ial.name)}</span>`);
    if (ial.alias) chips.push(`<span class="zj-chip" title="别名">${escapeHTML(ial.alias)}</span>`);
    if (ial.memo) chips.push(`<span class="zj-chip" title="备注">📝 ${escapeHTML(ial.memo)}</span>`);
    const chipsHTML = chips.length ? `<div class="zj-chips">${chips.join("")}</div>` : "";

    const backlinksSection = backs.docs.length
      ? `<div class="zj-info-section">
          <div class="zj-info-caption">反向链接</div>
          <div class="zj-backlinks">
            ${backs.docs.map((b) => `
          <div class="zj-backlink" data-open-id="${b.id}" title="${escapeHTML(b.hPath || b.name)}">
            ${docIconHTML(b.icon, "zj-backlink-icon")}
            <span class="zj-backlink-title">${escapeHTML(b.name)}</span>
          </div>`).join("")}
          </div>
        </div>`
      : "";
    const graphSection = hasGraph
      ? `<div class="zj-info-section zj-graph-section">
          <canvas class="zj-graph"></canvas>
        </div>`
      : "";

    return `
      <div class="zj-info-layout${hasGraph ? " zj-info-layout--graph" : ""}">
        <div class="zj-info-main">
          <div class="zj-info-section">
            ${metaRows}
            ${tagsHTML}
            ${chipsHTML}
          </div>
          ${backlinksSection}
        </div>
        ${graphSection}
      </div>
    `;
  }

  // ---------- 拖拽 ----------

  /** 笔记本单元格：接受文档落入（移到根部），也接受笔记本前后排序。 */
  private bindNotebookDrop(el: HTMLElement, ctx: ColumnCtx, nb: NotebookInfo): void {
    el.addEventListener("dragover", (e) => {
      const d = this.dragging;
      if (!d) return;
      if (d.kind === "notebook") {
        if (d.nb.id === nb.id) return;
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer!.dropEffect = "move";
        this.clearDropMarks();
        const rect = el.getBoundingClientRect();
        const before = e.clientY - rect.top < rect.height / 2;
        el.classList.add(before ? "zj-drop-before" : "zj-drop-after");
      } else {
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer!.dropEffect = "move";
        this.clearDropMarks();
        el.classList.add("zj-drop-into");
      }
    });
    el.addEventListener("dragleave", () => {
      el.classList.remove("zj-drop-before", "zj-drop-after", "zj-drop-into");
    });
    el.addEventListener("drop", (e) => {
      const d = this.dragging;
      if (!d) return;
      e.preventDefault();
      e.stopPropagation();
      this.clearDropMarks();
      this.dragging = null;
      if (d.kind === "notebook") {
        const rect = el.getBoundingClientRect();
        const zone = e.clientY - rect.top < rect.height / 2 ? "before" : "after";
        this.reorderNotebooks(d.nb.id, nb.id, zone);
      } else {
        void this.dropInto(d.item, ctx, null);
      }
    });
  }

  /** 拖动笔记本重排：写入自定义顺序（仅影响本面板显示）。 */
  private reorderNotebooks(srcId: string, targetId: string, zone: "before" | "after"): void {
    if (srcId === targetId) return;
    const displayed = sortNotebooks(this.shownNotebooks(), this.store.sortPref(NOTEBOOKS_KEY)).map((n) => n.id);
    const rest = displayed.filter((id) => id !== srcId);
    let idx = rest.indexOf(targetId);
    if (idx < 0) idx = rest.length - 1;
    if (zone === "after") idx += 1;
    rest.splice(idx, 0, srcId);
    this.store.setManualOrder(NOTEBOOKS_KEY, rest);
    this.render();
  }

  /**
   * 绑定文档拖放目标。
   * item 非空：目标是文档条目，上/下 30% 为排到其前/后，中间为移入其内。
   * item 为空：目标是列表空白/空分区，落下 = 移动到 ctx 父级末尾。
   */
  private bindDropTarget(el: HTMLElement, ctx: ColumnCtx, item: DocItem | null): void {
    const zoneOf = (e: DragEvent): "before" | "after" | "into" => {
      if (!item) return "into";
      const rect = el.getBoundingClientRect();
      const ratio = (e.clientY - rect.top) / rect.height;
      if (ratio < 0.3) return "before";
      if (ratio > 0.7) return "after";
      return "into";
    };

    const valid = (zone: string): boolean => {
      const d = this.dragging;
      if (!d || d.kind !== "doc") return false;
      const src = d.item;
      if (item) {
        if (item.id === src.id) return false;
        // 不能移到自己的后代里（路径中含自身 id 即为后代）
        if (item.path.includes(src.id)) return false;
        if (zone === "into") return true;
        if (ctx.parentDoc && ctx.parentDoc.path.includes(src.id)) return false;
        return true;
      }
      if (ctx.parentDoc && (ctx.parentDoc.id === src.id || ctx.parentDoc.path.includes(src.id))) return false;
      return true;
    };

    el.addEventListener("dragover", (e) => {
      const zone = zoneOf(e);
      if (!valid(zone)) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer!.dropEffect = "move";
      this.clearDropMarks();
      el.classList.add(zone === "before" ? "zj-drop-before" : zone === "after" ? "zj-drop-after" : "zj-drop-into");
    });
    el.addEventListener("dragleave", () => {
      el.classList.remove("zj-drop-before", "zj-drop-after", "zj-drop-into");
    });
    el.addEventListener("drop", (e) => {
      const zone = zoneOf(e);
      if (!valid(zone)) return;
      e.preventDefault();
      e.stopPropagation();
      this.clearDropMarks();
      const d = this.dragging as Extract<DragPayload, { kind: "doc" }>;
      const src = d.item;
      const fromKey = d.fromKey;
      this.dragging = null;
      if (item && zone === "into") {
        void this.dropInto(src, { key: item.id, box: item.box, parentDoc: item, title: item.title }, null);
      } else if (item) {
        void this.dropBeside(src, fromKey, ctx, item, zone as "before" | "after");
      } else {
        void this.dropInto(src, ctx, null);
      }
    });
  }

  /**
   * 写入手动顺序；根组落位若需要把整栏切到自定义，
   * 先把其余各组当前显示的顺序固化下来——用户只改了一组，其余组不许动。
   */
  private commitManualOrder(ctx: ColumnCtx, order: string[]): void {
    if (!ctx.parentDoc && this.store.sortPref(ROOT_DOCS_KEY).by !== "custom") {
      this.seedRootManualOrders(ctx.key);
      this.store.setManualOrder(ctx.key, order);
      this.store.setSortBy(ROOT_DOCS_KEY, "custom");
      return;
    }
    this.store.setManualOrder(ctx.key, order);
  }

  /** 移入某父级（列表空白/条目中部/笔记本），跨父级时需确认。 */
  private async dropInto(src: DocItem, dest: ColumnCtx, position: string[] | null): Promise<void> {
    const sameParent = this.parentKeyOfPath(src) === dest.key;
    if (sameParent) {
      const displayed = sortItems(this.itemsOf(dest), this.prefFor(dest)).map((d) => d.id);
      this.commitManualOrder(dest, position ?? moveIdToEnd(displayed, src.id));
      this.render();
      return;
    }
    confirm("移动文档", `将「${escapeHTML(src.title)}」移动到「${escapeHTML(dest.title)}」下？`, () => {
      void (async () => {
        try {
          if (dest.parentDoc) {
            await api.moveDocsByID([src.id], dest.parentDoc.id);
          } else {
            await api.moveDocsToNotebookRoot([src.path], dest.box);
          }
          if (position) this.commitManualOrder(dest, position);
          await this.fullRefresh();
        } catch (err) {
          showMessage(`移动失败：${(err as Error).message}`, 6000, "error");
        }
      })();
    });
  }

  /** 排到目标条目前/后：同父级 = 纯排序；跨父级 = 移动并落位。 */
  private async dropBeside(
    src: DocItem, fromKey: string, ctx: ColumnCtx, target: DocItem, zone: "before" | "after"
  ): Promise<void> {
    const displayed = sortItems(this.itemsOf(ctx), this.prefFor(ctx)).map((d) => d.id);
    const rest = displayed.filter((id) => id !== src.id);
    let idx = rest.indexOf(target.id);
    if (idx < 0) idx = rest.length - 1;
    if (zone === "after") idx += 1;
    rest.splice(idx, 0, src.id);

    if (fromKey === ctx.key) {
      this.commitManualOrder(ctx, rest);
      this.render();
    } else {
      await this.dropInto(src, ctx, rest);
    }
  }

  /** 源文档当前父级的排序 key（父文档 id 或笔记本 id）。 */
  private parentKeyOfPath(doc: DocItem): string {
    const segs = doc.path.split("/").filter(Boolean);
    if (segs.length <= 1) return doc.box;
    return segs[segs.length - 2].replace(/\.sy$/, "");
  }
}
