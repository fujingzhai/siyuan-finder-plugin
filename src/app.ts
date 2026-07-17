import { App, Menu, confirm } from "siyuan";
import { showMessage } from "siyuan";
import * as api from "./api";
import type { Store } from "./store";
import type { DocItem, NotebookInfo, SortBy } from "./types";
import { NOTEBOOKS_KEY, NOTEBOOK_SORTS, SORT_LABELS } from "./types";
import { escapeHTML, iconHTML, notebookIconHTML, sortItems, sortNotebooks } from "./render";
import { openSettingsDialog, pickMoveTarget, textPrompt } from "./dialogs";
import { calculateScrollTarget, moveIdToEnd, validateDocTitle } from "./helpers";

/** 一个文档列（或第二栏分区）的父级上下文 */
interface ColumnCtx {
  /** 排序偏好的持久化 key：笔记本 id（第一层）或父文档 id */
  key: string;
  box: string;
  /** null 表示父级是笔记本根 */
  parentDoc: DocItem | null;
  title: string;
}

const SORT_ORDER: SortBy[] = [
  "doctree", "nameAsc", "nameDesc", "updatedDesc", "updatedAsc", "createdDesc", "createdAsc", "custom"
];

/** 第二栏（分区栏）滚动位置的保存 key */
const SECTIONS_SCROLL_KEY = "__sections__";

export class ColumnsNavApp {
  private app: App;
  private store: Store;
  private root: HTMLElement;

  private notebooks: NotebookInfo[] = [];
  /** 第二栏：每个笔记本的第一层文档，常驻加载 */
  private rootLists = new Map<string, DocItem[]>();
  /** 第一栏高亮的笔记本（跟随浏览上下文或定位点击） */
  private activeNotebook: string | null = null;
  /** 文档选中链：chain[0] 是第二栏选中的文档 */
  private chain: DocItem[] = [];
  /** childLists[i] = chain[i] 的子文档 */
  private childLists: DocItem[][] = [];

  private dragging: { item: DocItem; fromKey: string } | null = null;
  private destroyed = false;
  private loadSeq = 0;
  private selectionSeq = 0;
  private scrollRaf = 0;
  private refreshing = false;

  constructor(root: HTMLElement, opts: { app: App; store: Store }) {
    this.root = root;
    this.app = opts.app;
    this.store = opts.store;
  }

  mount(): void {
    this.root.classList.add("cnav");
    this.root.innerHTML = `<div class="cnav-loading">加载中…</div>`;
    void this.fullRefresh();
  }

  destroy(): void {
    this.destroyed = true;
    this.selectionSeq += 1;
    window.cancelAnimationFrame(this.scrollRaf);
    this.root.innerHTML = "";
  }

  /** 外部（ws 事件）触发的软刷新：保留选中链与滚动位置。 */
  refreshSoft(): void {
    if (this.destroyed || this.dragging) return;
    void this.fullRefresh();
  }

  // ---------- 数据加载 ----------

  private shownNotebooks(): NotebookInfo[] {
    const picked = this.store.data.settings.notebooks;
    if (!picked.length) return this.notebooks;
    return this.notebooks.filter((nb) => picked.includes(nb.id));
  }

  private async fullRefresh(): Promise<void> {
    const seq = ++this.loadSeq;
    // 正在读取子文档时若发生全量刷新，让旧请求失效，避免旧结果覆盖新界面。
    this.selectionSeq += 1;
    try {
      this.notebooks = await api.lsNotebooks();
      if (seq !== this.loadSeq || this.destroyed) return;
      const shown = this.shownNotebooks();

      // 常驻加载全部显示笔记本的第一层文档
      const lists = await Promise.all(shown.map((nb) => api.listDocs(nb.id, "/")));
      if (seq !== this.loadSeq || this.destroyed) return;
      this.rootLists = new Map(shown.map((nb, i) => [nb.id, lists[i]]));

      if (!shown.some((nb) => nb.id === this.activeNotebook)) {
        const remembered = this.store.data.state.lastNotebook;
        this.activeNotebook = shown.some((nb) => nb.id === remembered)
          ? remembered!
          : (shown[0]?.id ?? null);
      }

      // 重新解析文档选中链：某级消失则从该级截断
      const newChain: DocItem[] = [];
      const newChildLists: DocItem[][] = [];
      for (let i = 0; i < this.chain.length; i++) {
        const prevSel = this.chain[i];
        const pool = i === 0
          ? (this.rootLists.get(prevSel.box) || [])
          : newChildLists[i - 1];
        const hit = pool.find((d) => d.id === prevSel.id);
        if (!hit) break;
        newChain.push(hit);
        if (hit.subFileCount > 0) {
          const children = await api.listDocs(hit.box, hit.path);
          if (seq !== this.loadSeq || this.destroyed) return;
          newChildLists.push(children);
        } else {
          break;
        }
      }
      this.chain = newChain.slice(0, newChildLists.length + 1);
      this.childLists = newChildLists;
      this.render();
    } catch (err) {
      if (seq !== this.loadSeq || this.destroyed) return;
      this.root.innerHTML = `<div class="cnav-loading">加载失败：${escapeHTML((err as Error).message)}</div>`;
    }
  }

  // ---------- 渲染 ----------

  private render(): void {
    if (this.destroyed) return;
    const scrollTops = new Map<string, number>();
    this.root.querySelectorAll<HTMLElement>("[data-scroll-key]").forEach((el) => {
      scrollTops.set(el.dataset.scrollKey!, el.scrollTop);
    });
    const wrap = this.root.querySelector<HTMLElement>(".cnav-columns");
    const scrollLeft = wrap ? wrap.scrollLeft : 0;

    this.root.innerHTML = "";
    this.root.appendChild(this.buildToolbar());

    const columns = document.createElement("div");
    columns.className = "cnav-columns";
    columns.appendChild(this.buildNotebookColumn());
    columns.appendChild(this.buildSectionsColumn());
    for (let i = 0; i < this.childLists.length; i++) {
      columns.appendChild(this.buildChildColumn(i));
    }
    this.root.appendChild(columns);

    this.root.querySelectorAll<HTMLElement>("[data-scroll-key]").forEach((el) => {
      const st = scrollTops.get(el.dataset.scrollKey!);
      if (st !== undefined) el.scrollTop = st;
    });
    columns.scrollLeft = scrollLeft;
    if (this.childLists.length && columns.scrollWidth > columns.clientWidth + scrollLeft) {
      columns.scrollLeft = columns.scrollWidth;
    }
  }

  private buildToolbar(): HTMLElement {
    const bar = document.createElement("div");
    bar.className = "cnav-toolbar";

    const crumbs = document.createElement("div");
    crumbs.className = "cnav-crumbs";
    if (this.chain.length) {
      const nb = this.notebooks.find((n) => n.id === this.chain[0].box);
      const parts: string[] = [];
      if (nb) parts.push(escapeHTML(nb.name));
      this.chain.forEach((d) => parts.push(escapeHTML(d.title)));
      crumbs.innerHTML = parts.join(`<span class="cnav-crumb-sep">›</span>`);
    } else {
      crumbs.innerHTML = `<span class="cnav-crumb-hint">点击文档打开，点击 › 仅展开子级</span>`;
    }
    bar.appendChild(crumbs);

    const btns = document.createElement("div");
    btns.className = "cnav-toolbar-btns";
    btns.innerHTML = `
      <span class="cnav-tbtn" data-role="refresh" title="刷新"><svg><use xlink:href="#iconRefresh"></use></svg></span>
      <span class="cnav-tbtn" data-role="settings" title="设置"><svg><use xlink:href="#iconSettings"></use></svg></span>`;
    btns.querySelector("[data-role=refresh]")!.addEventListener("click", async (e) => {
      if (this.refreshing) return;
      this.refreshing = true;
      const icon = (e.currentTarget as HTMLElement).querySelector("svg");
      icon?.classList.add("cnav-spin");
      try {
        await this.fullRefresh();
        showMessage("分栏导航已刷新", 2500, "info");
      } finally {
        this.refreshing = false;
        icon?.classList.remove("cnav-spin");
      }
    });
    btns.querySelector("[data-role=settings]")!.addEventListener("click", () => {
      openSettingsDialog(this.notebooks, this.store.data.settings, (patch) => {
        this.store.updateSettings(patch);
        void this.fullRefresh();
      });
    });
    bar.appendChild(btns);
    return bar;
  }

  /** 第一栏：笔记本列表，点击定位第二栏对应分区。 */
  private buildNotebookColumn(): HTMLElement {
    const col = document.createElement("div");
    col.className = "cnav-col cnav-col--notebooks";
    const shown = this.shownNotebooks();

    const header = document.createElement("div");
    header.className = "cnav-header";
    header.innerHTML = `
      <span class="cnav-icon">🗄️</span>
      <span class="cnav-header-title">笔记本</span>
      <span class="cnav-header-count">${shown.length}</span>`;
    col.appendChild(header);

    const list = document.createElement("div");
    list.className = "cnav-list";
    list.dataset.scrollKey = NOTEBOOKS_KEY;
    if (!shown.length) {
      list.innerHTML = `<div class="cnav-empty">没有可显示的笔记本，请在设置中勾选</div>`;
    }
    const pref = this.store.sortPref(NOTEBOOKS_KEY);
    for (const nb of sortNotebooks(shown, pref.by)) {
      list.appendChild(this.buildNotebookItem(nb));
    }
    col.appendChild(list);
    col.appendChild(this.buildNotebookFooter());
    return col;
  }

  private buildNotebookItem(nb: NotebookInfo): HTMLElement {
    const el = document.createElement("div");
    el.className = "cnav-item";
    if (nb.id === this.activeNotebook) el.classList.add("cnav-item--active");
    el.innerHTML = `
      ${notebookIconHTML(nb)}
      <span class="cnav-item-title" title="${escapeHTML(nb.name)}">${escapeHTML(nb.name)}</span>
      <span class="cnav-item-count">${(this.rootLists.get(nb.id) || []).length}</span>`;
    el.addEventListener("click", () => this.locateNotebook(nb.id));
    // 拖文档到笔记本上 = 移动到该笔记本根部
    this.bindDropTarget(el, { key: nb.id, box: nb.id, parentDoc: null, title: nb.name }, null);
    return el;
  }

  private buildNotebookFooter(): HTMLElement {
    const footer = document.createElement("div");
    footer.className = "cnav-footer";
    const pref = this.store.sortPref(NOTEBOOKS_KEY);
    const label = NOTEBOOK_SORTS.find((s) => s.by === pref.by)?.label || "默认顺序";
    footer.innerHTML = `
      <button class="b3-button b3-button--outline cnav-fbtn${pref.by === "doctree" ? "" : " cnav-fbtn--on"}" data-role="sort" title="笔记本排序">
        <svg><use xlink:href="#iconSort"></use></svg><span>${label}</span>
      </button>`;
    footer.querySelector("[data-role=sort]")!.addEventListener("click", (e) => {
      e.stopPropagation();
      const menu = new Menu();
      for (const s of NOTEBOOK_SORTS) {
        menu.addItem({
          icon: pref.by === s.by ? "iconSelect" : undefined,
          label: s.label,
          click: () => {
            this.store.setSortBy(NOTEBOOKS_KEY, s.by as SortBy);
            this.render();
          }
        });
      }
      const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
      menu.open({ x: rect.left, y: rect.top, isLeft: false });
    });
    return footer;
  }

  /** 第二栏：所有显示笔记本的第一层文档，按笔记本分区常驻展开。 */
  private buildSectionsColumn(): HTMLElement {
    const col = document.createElement("div");
    col.className = "cnav-col cnav-col--sections";
    const shown = this.shownNotebooks();
    const pref = this.store.sortPref(NOTEBOOKS_KEY);

    const scroller = document.createElement("div");
    scroller.className = "cnav-sections";
    scroller.dataset.scrollKey = SECTIONS_SCROLL_KEY;
    if (!shown.length) {
      scroller.innerHTML = `<div class="cnav-empty">没有可显示的笔记本</div>`;
    }
    for (const nb of sortNotebooks(shown, pref.by)) {
      const ctx: ColumnCtx = { key: nb.id, box: nb.id, parentDoc: null, title: nb.name };
      const items = this.rootLists.get(nb.id) || [];
      const section = document.createElement("div");
      section.className = "cnav-section";
      section.dataset.nb = nb.id;
      section.appendChild(this.buildSectionHeader(ctx, nb, items.length));
      section.appendChild(this.buildList(ctx, items, 0));
      scroller.appendChild(section);
    }
    col.appendChild(scroller);
    return col;
  }

  /** 分区头：笔记本名 + 计数 + 常驻的排序/新建小按钮（常驻渲染，不搞悬停出现）。 */
  private buildSectionHeader(ctx: ColumnCtx, nb: NotebookInfo, count: number): HTMLElement {
    const header = document.createElement("div");
    header.className = "cnav-header cnav-header--section";
    const pref = this.store.sortPref(ctx.key);
    header.innerHTML = `
      ${notebookIconHTML(nb)}
      <span class="cnav-header-title" title="${escapeHTML(nb.name)}">${escapeHTML(nb.name)}</span>
      <span class="cnav-header-count">${count}</span>
      <span class="cnav-hbtn${pref.by === "doctree" ? "" : " cnav-hbtn--on"}" data-role="sort" title="本区排序：${SORT_LABELS[pref.by]}"><svg><use xlink:href="#iconSort"></use></svg></span>
      <span class="cnav-hbtn" data-role="add" title="在「${escapeHTML(nb.name)}」根部新建文档"><svg><use xlink:href="#iconAdd"></use></svg></span>`;
    header.querySelector("[data-role=sort]")!.addEventListener("click", (e) => {
      // 阻止冒泡：思源在 document 上有“点击菜单外即关闭菜单”的全局监听
      e.stopPropagation();
      this.openSortMenu(ctx, e.currentTarget as HTMLElement);
    });
    header.querySelector("[data-role=add]")!.addEventListener("click", (e) => {
      e.stopPropagation();
      void this.createDocIn(ctx);
    });
    this.bindDropTarget(header, ctx, null);
    return header;
  }

  private buildChildColumn(level: number): HTMLElement {
    const parent = this.chain[level];
    const ctx: ColumnCtx = { key: parent.id, box: parent.box, parentDoc: parent, title: parent.title };
    const col = document.createElement("div");
    col.className = "cnav-col";

    const header = document.createElement("div");
    header.className = "cnav-header";
    header.innerHTML = `
      ${iconHTML(parent)}
      <span class="cnav-header-title" title="${escapeHTML(ctx.title)}">${escapeHTML(ctx.title)}</span>
      <span class="cnav-header-count">${this.childLists[level].length}</span>`;
    this.bindDropTarget(header, ctx, null);
    col.appendChild(header);

    const list = this.buildList(ctx, this.childLists[level], level + 1);
    list.dataset.scrollKey = ctx.key;
    col.appendChild(list);
    col.appendChild(this.buildFooter(ctx));
    return col;
  }

  private buildFooter(ctx: ColumnCtx): HTMLElement {
    const footer = document.createElement("div");
    footer.className = "cnav-footer";
    const pref = this.store.sortPref(ctx.key);
    footer.innerHTML = `
      <button class="b3-button b3-button--outline cnav-fbtn${pref.by === "doctree" ? "" : " cnav-fbtn--on"}" data-role="sort" title="本栏排序（每一栏可分别设置并记忆）">
        <svg><use xlink:href="#iconSort"></use></svg><span>${SORT_LABELS[pref.by]}</span>
      </button>
      <button class="b3-button b3-button--outline cnav-fbtn cnav-fbtn--sq" data-role="add" title="在本栏新建文档">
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

  private buildList(ctx: ColumnCtx, items: DocItem[], level: number): HTMLElement {
    const list = document.createElement("div");
    list.className = "cnav-list";
    const sorted = sortItems(items, this.store.sortPref(ctx.key));
    if (!sorted.length) {
      const empty = document.createElement("div");
      empty.className = "cnav-empty";
      empty.textContent = "（空）";
      list.appendChild(empty);
    }
    for (const item of sorted) {
      list.appendChild(this.buildItem(ctx, item, level));
    }
    this.bindDropTarget(list, ctx, null);
    return list;
  }

  private buildItem(ctx: ColumnCtx, item: DocItem, level: number): HTMLElement {
    const el = document.createElement("div");
    el.className = "cnav-item";
    const sel = this.chain[level];
    if (sel && sel.id === item.id) {
      el.classList.add(level === this.chain.length - 1 ? "cnav-item--active" : "cnav-item--selected");
    }
    el.draggable = true;
    el.dataset.id = item.id;
    el.innerHTML = `
      ${iconHTML(item)}
      <span class="cnav-item-title" title="${escapeHTML(item.title)}">${escapeHTML(item.title)}</span>
      ${item.subFileCount > 0
        ? `<span class="cnav-item-sub"><span class="cnav-item-count">${item.subFileCount}</span><svg class="cnav-chevron"><use xlink:href="#iconRight"></use></svg></span>`
        : ""}`;

    el.addEventListener("click", (e) => {
      const expandOnly = !!(e.target as HTMLElement).closest(".cnav-item-sub");
      void this.selectItem(level, item, expandOnly);
    });
    el.addEventListener("dblclick", () => {
      if (!this.store.data.settings.clickOpensDoc) api.openDoc(this.app, item.id);
    });
    el.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.openItemMenu(ctx, item, e);
    });

    el.addEventListener("dragstart", (e) => {
      this.dragging = { item, fromKey: ctx.key };
      el.classList.add("cnav-item--dragging");
      e.dataTransfer!.effectAllowed = "move";
      e.dataTransfer!.setData("text/plain", item.id);
    });
    el.addEventListener("dragend", () => {
      this.dragging = null;
      this.clearDropMarks();
      el.classList.remove("cnav-item--dragging");
    });
    this.bindDropTarget(el, ctx, item);
    return el;
  }

  private clearDropMarks(): void {
    this.root.querySelectorAll(".cnav-drop-before,.cnav-drop-after,.cnav-drop-into").forEach((el) => {
      el.classList.remove("cnav-drop-before", "cnav-drop-after", "cnav-drop-into");
    });
  }

  // ---------- 交互 ----------

  /** 点击第一栏笔记本：定位（滚动）到第二栏对应分区并高亮。 */
  private locateNotebook(id: string): void {
    this.activeNotebook = id;
    this.store.setLastNotebook(id);
    // 只更新第一栏高亮，不重建整个面板，避免打断第二栏滚动动画
    this.root.querySelectorAll(".cnav-col--notebooks .cnav-item").forEach((el) => {
      el.classList.remove("cnav-item--active");
    });
    const items = Array.from(this.root.querySelectorAll<HTMLElement>(".cnav-col--notebooks .cnav-item"));
    const shown = sortNotebooks(this.shownNotebooks(), this.store.sortPref(NOTEBOOKS_KEY).by);
    const idx = shown.findIndex((nb) => nb.id === id);
    if (idx >= 0 && items[idx]) items[idx].classList.add("cnav-item--active");

    const scroller = this.root.querySelector<HTMLElement>(".cnav-sections");
    const section = this.root.querySelector<HTMLElement>(`.cnav-section[data-nb="${id}"]`);
    if (scroller && section) {
      // Electron 中 smooth scroll 会被滚动锚定或 ws 刷新打断；同步定位最可靠。
      // 同时在下一帧重算一次，覆盖字体/图标刚完成布局时产生的少量偏差。
      window.cancelAnimationFrame(this.scrollRaf);
      const applyScroll = () => {
        const target = calculateScrollTarget({
          sectionTop: section.getBoundingClientRect().top,
          scrollerTop: scroller.getBoundingClientRect().top,
          currentScrollTop: scroller.scrollTop,
          scrollHeight: scroller.scrollHeight,
          clientHeight: scroller.clientHeight
        });
        scroller.scrollTop = target;
      };
      applyScroll();
      this.scrollRaf = window.requestAnimationFrame(applyScroll);
      const header = section.querySelector(".cnav-header--section");
      header?.classList.add("cnav-header--flash");
      window.setTimeout(() => header?.classList.remove("cnav-header--flash"), 1200);
    }
  }

  private async selectItem(level: number, item: DocItem, expandOnly: boolean): Promise<void> {
    const seq = ++this.selectionSeq;
    this.chain = [...this.chain.slice(0, level), item];
    this.childLists = this.childLists.slice(0, level);
    this.activeNotebook = item.box;
    this.store.setLastNotebook(item.box);
    // 先反馈选中状态并打开文档，不让子文档接口的耗时拖慢点击响应。
    this.render();
    if (!expandOnly && this.store.data.settings.clickOpensDoc) {
      api.openDoc(this.app, item.id);
    }
    if (item.subFileCount > 0) {
      try {
        const children = await api.listDocs(item.box, item.path);
        if (seq !== this.selectionSeq || this.destroyed) return;
        this.childLists.push(children);
      } catch (err) {
        if (seq !== this.selectionSeq || this.destroyed) return;
        showMessage(`读取子文档失败：${(err as Error).message}`, 6000, "error");
      }
      this.render();
    }
  }

  private openSortMenu(ctx: ColumnCtx, anchor: HTMLElement): void {
    const menu = new Menu();
    const pref = this.store.sortPref(ctx.key);
    for (const by of SORT_ORDER) {
      menu.addItem({
        icon: pref.by === by ? "iconSelect" : undefined,
        label: SORT_LABELS[by],
        click: () => {
          if (by === "custom" && !(this.store.sortPref(ctx.key).manual || []).length) {
            // 首次切自定义：以当前显示顺序为基准
            const items = this.itemsOf(ctx);
            const displayed = sortItems(items, pref).map((d) => d.id);
            this.store.setManualOrder(ctx.key, displayed);
          } else {
            this.store.setSortBy(ctx.key, by);
          }
          this.render();
        }
      });
    }
    const rect = anchor.getBoundingClientRect();
    menu.open({ x: rect.left, y: rect.bottom + 4, isLeft: false });
  }

  private itemsOf(ctx: ColumnCtx): DocItem[] {
    if (!ctx.parentDoc) return this.rootLists.get(ctx.box) || [];
    const level = this.chain.findIndex((d) => d.id === ctx.parentDoc!.id);
    return level >= 0 ? this.childLists[level] || [] : [];
  }

  private openItemMenu(ctx: ColumnCtx, item: DocItem, e: MouseEvent): void {
    const menu = new Menu();
    menu.addItem({
      icon: "iconFile",
      label: "打开",
      click: () => api.openDoc(this.app, item.id)
    });
    menu.addSeparator();
    menu.addItem({
      icon: "iconAdd",
      label: "新建子文档",
      click: () => void this.createDocIn({ key: item.id, box: item.box, parentDoc: item, title: item.title })
    });
    menu.addItem({
      icon: "iconAdd",
      label: "新建同级文档",
      click: () => void this.createDocIn(ctx)
    });
    menu.addSeparator();
    menu.addItem({
      icon: "iconEdit",
      label: "重命名",
      click: () => void this.renameDoc(ctx, item)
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
              .then(() => this.fullRefresh())
              .catch((err) => showMessage(`删除失败：${(err as Error).message}`, 6000, "error"));
          }
        );
      }
    });
    menu.open({ x: e.clientX, y: e.clientY });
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
      const pref = this.store.sortPref(ctx.key);
      if (pref.by === "custom") {
        this.store.setManualOrder(ctx.key, [...(pref.manual || []), id]);
      }
      await this.fullRefresh();
    } catch (err) {
      showMessage(`新建失败：${(err as Error).message}`, 6000, "error");
    }
  }

  private async renameDoc(ctx: ColumnCtx, item: DocItem): Promise<void> {
    const title = await textPrompt("重命名", item.title);
    if (!title || title === item.title) return;
    const titleError = validateDocTitle(title);
    if (titleError) {
      showMessage(titleError, 5000, "error");
      return;
    }
    try {
      await api.renameDocByID(item.id, title);
      await this.fullRefresh();
    } catch (err) {
      showMessage(`重命名失败：${(err as Error).message}`, 6000, "error");
    }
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

  // ---------- 拖拽 ----------

  /**
   * 绑定拖放目标。
   * item 非空：目标是文档条目，上/下 30% 为排到其前/后，中间为移入其内。
   * item 为空：目标是列头/分区头/列表空白/笔记本条目，落下 = 移动到 ctx 父级末尾。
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
      const src = this.dragging;
      if (!src) return false;
      if (item) {
        if (item.id === src.item.id) return false;
        // 不能移到自己的后代里（路径中含自身 id 即为后代）
        if (item.path.includes(src.item.id)) return false;
        if (zone === "into") return true;
        if (ctx.parentDoc && ctx.parentDoc.path.includes(src.item.id)) return false;
        return true;
      }
      if (ctx.parentDoc && (ctx.parentDoc.id === src.item.id || ctx.parentDoc.path.includes(src.item.id))) return false;
      return true;
    };

    el.addEventListener("dragover", (e) => {
      const zone = zoneOf(e);
      if (!valid(zone)) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer!.dropEffect = "move";
      this.clearDropMarks();
      el.classList.add(zone === "before" ? "cnav-drop-before" : zone === "after" ? "cnav-drop-after" : "cnav-drop-into");
    });
    el.addEventListener("dragleave", () => {
      el.classList.remove("cnav-drop-before", "cnav-drop-after", "cnav-drop-into");
    });
    el.addEventListener("drop", (e) => {
      const zone = zoneOf(e);
      if (!valid(zone)) return;
      e.preventDefault();
      e.stopPropagation();
      this.clearDropMarks();
      const src = this.dragging!.item;
      const fromKey = this.dragging!.fromKey;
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

  /** 移入某父级（列头/分区头/空白/条目中部/笔记本），跨父级时需确认。 */
  private async dropInto(src: DocItem, dest: ColumnCtx, position: string[] | null): Promise<void> {
    const sameParent = this.parentKeyOfPath(src) === dest.key;
    if (sameParent) {
      const displayed = sortItems(this.itemsOf(dest), this.store.sortPref(dest.key)).map((d) => d.id);
      this.store.setManualOrder(dest.key, position ?? moveIdToEnd(displayed, src.id));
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
          if (position) this.store.setManualOrder(dest.key, position);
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
    const displayed = sortItems(this.itemsOf(ctx), this.store.sortPref(ctx.key)).map((d) => d.id);
    const rest = displayed.filter((id) => id !== src.id);
    let idx = rest.indexOf(target.id);
    if (idx < 0) idx = rest.length - 1;
    if (zone === "after") idx += 1;
    rest.splice(idx, 0, src.id);

    if (fromKey === ctx.key) {
      this.store.setManualOrder(ctx.key, rest);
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
