import { Dialog } from "siyuan";
import { listDocs, lsNotebooks } from "./api";
import type { FinderTag, NotebookInfo, Settings } from "./types";
import { escapeHTML, iconHTML, notebookIconHTML } from "./render";
import { DEFAULT_SLIDE_RATIO, normalizeSlideRatio } from "./helpers";

const SLIDE_RATIO_LABELS = ["上一级", "当前级", "下一级", "预览"];

/** 简单文本输入对话框，取消返回 null。 */
export function textPrompt(title: string, value = "", placeholder = ""): Promise<string | null> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (v: string | null) => {
      if (settled) return;
      settled = true;
      resolve(v);
    };
    const dialog = new Dialog({
      title,
      width: "380px",
      content: `
        <div class="b3-dialog__content">
          <input class="b3-text-field fn__block" placeholder="${escapeHTML(placeholder)}" value="${escapeHTML(value)}">
        </div>
        <div class="b3-dialog__action">
          <button class="b3-button b3-button--cancel">取消</button>
          <div class="fn__space"></div>
          <button class="b3-button b3-button--text">确定</button>
        </div>`,
      destroyCallback: () => done(null)
    });
    const input = dialog.element.querySelector("input") as HTMLInputElement;
    const [cancelBtn, okBtn] = Array.from(dialog.element.querySelectorAll(".b3-dialog__action .b3-button"));
    const submit = () => {
      const v = input.value.trim();
      done(v || null);
      dialog.destroy();
    };
    okBtn.addEventListener("click", submit);
    cancelBtn.addEventListener("click", () => dialog.destroy());
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        submit();
      }
    });
    setTimeout(() => {
      input.focus();
      input.select();
    }, 80);
  });
}

export const TAG_COLORS = [
  "#d23f31", "#e77b24", "#d5a800", "#4e9a51",
  "#348c8c", "#3478c5", "#7867c7", "#b34f87", "#777777"
];

/** 新建或修改插件标签；颜色来自固定色板，避免任意样式注入。 */
export function editTagDialog(
  title: string,
  initial?: Pick<FinderTag, "name" | "color">
): Promise<{ name: string; color: string } | null> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (value: { name: string; color: string } | null) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    let color = TAG_COLORS.includes(initial?.color || "") ? initial!.color : TAG_COLORS[0];
    const dialog = new Dialog({
      title,
      width: "390px",
      content: `
        <div class="b3-dialog__content zj-tag-editor">
          <input class="b3-text-field fn__block" data-role="tag-name" placeholder="标签名称" value="${escapeHTML(initial?.name || "")}">
          <div class="zj-tag-palette" aria-label="标签颜色">
            ${TAG_COLORS.map((item) => `<button type="button" class="zj-tag-swatch${item === color ? " zj-tag-swatch--active" : ""}" data-color="${item}" style="--zj-tag-color:${item}" title="选择颜色"></button>`).join("")}
          </div>
        </div>
        <div class="b3-dialog__action">
          <button class="b3-button b3-button--cancel">取消</button>
          <div class="fn__space"></div>
          <button class="b3-button b3-button--text">确定</button>
        </div>`,
      destroyCallback: () => done(null)
    });
    const input = dialog.element.querySelector<HTMLInputElement>("[data-role=tag-name]")!;
    const [cancel, ok] = Array.from(dialog.element.querySelectorAll<HTMLButtonElement>(".b3-dialog__action .b3-button"));
    dialog.element.querySelectorAll<HTMLElement>("[data-color]").forEach((swatch) => {
      swatch.addEventListener("click", () => {
        color = swatch.dataset.color!;
        dialog.element.querySelectorAll(".zj-tag-swatch--active").forEach((item) => item.classList.remove("zj-tag-swatch--active"));
        swatch.classList.add("zj-tag-swatch--active");
      });
    });
    const submit = () => {
      const name = input.value.trim();
      if (!name) return;
      done({ name, color });
      dialog.destroy();
    };
    cancel.addEventListener("click", () => dialog.destroy());
    ok.addEventListener("click", submit);
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        submit();
      }
    });
    window.setTimeout(() => {
      input.focus();
      input.select();
    }, 80);
  });
}

/**
 * 给文档选择已有的原生文档标签。
 * 交互采用访达式“标签行 + 勾号”，避免把多选误画成系统开关。
 */
export function assignTagsDialog(
  docTitle: string,
  tags: FinderTag[],
  selectedIds: string[]
): Promise<string[] | null> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (value: string[] | null) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const selected = new Set(selectedIds);
    const dialog = new Dialog({
      title: `设置标签 · ${docTitle}`,
      width: "420px",
      content: `
        <div class="b3-dialog__content zj-tag-assign-list">
          ${tags.map((tag) => `
            <button type="button" class="zj-tag-assign-row${selected.has(tag.id) ? " zj-tag-assign-row--selected" : ""}" data-tag-id="${escapeHTML(tag.id)}" aria-pressed="${selected.has(tag.id)}">
              <span class="zj-tag-dot" style="--zj-tag-color:${tag.color}"></span>
              <span class="zj-tag-assign-name">${escapeHTML(tag.name)}</span>
              <span class="zj-tag-check" aria-hidden="true">✓</span>
            </button>`).join("") || `<div class="zj-picker-loading">还没有文档标签，可从右键菜单新建</div>`}
        </div>
        <div class="b3-dialog__action">
          <button class="b3-button b3-button--cancel">取消</button>
          <div class="fn__space"></div>
          <button class="b3-button b3-button--text">保存</button>
        </div>`,
      destroyCallback: () => done(null)
    });
    const [cancel, ok] = Array.from(dialog.element.querySelectorAll<HTMLButtonElement>(".b3-dialog__action .b3-button"));
    dialog.element.querySelectorAll<HTMLButtonElement>("[data-tag-id]").forEach((row) => {
      row.addEventListener("click", () => {
        const id = row.dataset.tagId!;
        if (selected.has(id)) selected.delete(id);
        else selected.add(id);
        const on = selected.has(id);
        row.classList.toggle("zj-tag-assign-row--selected", on);
        row.setAttribute("aria-pressed", String(on));
      });
    });
    cancel.addEventListener("click", () => dialog.destroy());
    ok.addEventListener("click", () => {
      done([...selected]);
      dialog.destroy();
    });
  });
}

export interface MoveTarget {
  kind: "doc" | "notebook";
  id: string;
  title: string;
}

/**
 * 移动目标选择器：懒加载的笔记本/文档树。
 * excludeId 指定被移动的文档，本体及其后代不可选（路径含其 id 即为后代）。
 */
export function pickMoveTarget(excludeId: string): Promise<MoveTarget | null> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (v: MoveTarget | null) => {
      if (settled) return;
      settled = true;
      resolve(v);
    };
    let selected: MoveTarget | null = null;

    const dialog = new Dialog({
      title: "移动到…",
      width: "420px",
      content: `
        <div class="b3-dialog__content zj-picker">
          <div class="zj-picker-tree"><div class="zj-picker-loading">加载中…</div></div>
        </div>
        <div class="b3-dialog__action">
          <button class="b3-button b3-button--cancel">取消</button>
          <div class="fn__space"></div>
          <button class="b3-button b3-button--text" disabled>移动到此处</button>
        </div>`,
      destroyCallback: () => done(null)
    });

    const tree = dialog.element.querySelector(".zj-picker-tree") as HTMLElement;
    const [cancelBtn, okBtn] = Array.from(
      dialog.element.querySelectorAll(".b3-dialog__action .b3-button")
    ) as HTMLButtonElement[];

    cancelBtn.addEventListener("click", () => dialog.destroy());
    okBtn.addEventListener("click", () => {
      done(selected);
      dialog.destroy();
    });

    const select = (row: HTMLElement, target: MoveTarget) => {
      tree.querySelectorAll(".zj-picker-row--selected").forEach((el) =>
        el.classList.remove("zj-picker-row--selected"));
      row.classList.add("zj-picker-row--selected");
      selected = target;
      okBtn.disabled = false;
    };

    const makeRow = (opts: {
      icon: string;
      title: string;
      target: MoveTarget | null;
      hasChildren: boolean;
      loadChildren?: (container: HTMLElement) => Promise<void>;
    }): HTMLElement => {
      const wrap = document.createElement("div");
      wrap.className = "zj-picker-node";
      const row = document.createElement("div");
      row.className = "zj-picker-row" + (opts.target ? "" : " zj-picker-row--disabled");
      row.innerHTML = `
        <span class="zj-picker-arrow${opts.hasChildren ? "" : " fn__hidden"}"><svg><use xlink:href="#iconRight"></use></svg></span>
        ${opts.icon}
        <span class="zj-picker-title">${escapeHTML(opts.title)}</span>`;
      wrap.appendChild(row);
      const childBox = document.createElement("div");
      childBox.className = "zj-picker-children fn__none";
      wrap.appendChild(childBox);

      let loaded = false;
      const arrow = row.querySelector(".zj-picker-arrow") as HTMLElement;
      arrow.addEventListener("click", async (e) => {
        e.stopPropagation();
        const open = childBox.classList.contains("fn__none");
        childBox.classList.toggle("fn__none", !open);
        arrow.classList.toggle("zj-picker-arrow--open", open);
        if (open && !loaded && opts.loadChildren) {
          loaded = true;
          childBox.innerHTML = `<div class="zj-picker-loading">加载中…</div>`;
          await opts.loadChildren(childBox);
        }
      });
      if (opts.target) {
        row.addEventListener("click", () => select(row, opts.target!));
      }
      return wrap;
    };

    const renderDocs = async (container: HTMLElement, notebook: string, path: string): Promise<void> => {
      try {
        const docs = await listDocs(notebook, path);
        container.innerHTML = "";
        if (!docs.length) {
          container.innerHTML = `<div class="zj-picker-loading">（无子文档）</div>`;
          return;
        }
        for (const doc of docs) {
          const excluded = doc.id === excludeId || doc.path.includes(excludeId);
          container.appendChild(makeRow({
            icon: iconHTML(doc),
            title: doc.title,
            target: excluded ? null : { kind: "doc", id: doc.id, title: doc.title },
            hasChildren: !excluded && doc.subFileCount > 0,
            loadChildren: (box) => renderDocs(box, notebook, doc.path)
          }));
        }
      } catch (err) {
        container.innerHTML = `<div class="zj-picker-loading">${escapeHTML((err as Error).message)}</div>`;
      }
    };

    void lsNotebooks().then((notebooks: NotebookInfo[]) => {
      tree.innerHTML = "";
      for (const nb of notebooks) {
        tree.appendChild(makeRow({
          icon: notebookIconHTML(nb),
          title: nb.name,
          target: { kind: "notebook", id: nb.id, title: nb.name },
          hasChildren: true,
          loadChildren: (box) => renderDocs(box, nb.id, "/")
        }));
      }
    }).catch((err) => {
      tree.innerHTML = `<div class="zj-picker-loading">${escapeHTML((err as Error).message)}</div>`;
    });
  });
}

/** 设置对话框：启动行为、栏位模式与显示哪些笔记本。保存后回调。 */
export function openSettingsDialog(
  notebooks: NotebookInfo[],
  settings: Settings,
  onSave: (patch: Partial<Settings>) => void,
  onClose?: () => void
): void {
  const showAll = settings.notebooks.length === 0;
  const rows = notebooks.map((nb) => `
    <label class="fn__flex b3-label zj-settings-row">
      <input type="checkbox" class="b3-switch fn__flex-center" data-id="${nb.id}"
        ${showAll || settings.notebooks.includes(nb.id) ? "checked" : ""}>
      <span class="fn__space"></span>
      ${notebookIconHTML(nb)}
      <span class="fn__space"></span>
      <span>${escapeHTML(nb.name)}</span>
    </label>`).join("");

  const dialog = new Dialog({
    title: "访达设置",
    width: "780px",
    destroyCallback: onClose,
    content: `
      <div class="b3-dialog__content zj-settings-content">
        <div class="zj-settings-layout">
          <section class="zj-settings-main">
            <div class="zj-settings-caption">启动行为</div>
            <label class="b3-label zj-settings-option">
              <input type="checkbox" class="b3-switch fn__flex-center" data-role="auto-open"
                ${settings.autoOpen ? "checked" : ""}>
              <span>
                <strong>始终打开访达面板</strong>
                <small>每次启动思源时自动打开一次；本次使用中手动关闭后不会再次打开。</small>
              </span>
            </label>
            <div class="zj-settings-caption">浏览模式</div>
            <div class="zj-settings-browse-modes">
              <label class="b3-label zj-settings-mode zj-settings-browse-mode">
                <input type="radio" name="zj-column-mode" value="all"
                  ${settings.columnMode === "all" ? "checked" : ""}>
                <span>
                  <strong>展开模式</strong>
                  <small>保留层级上下文，文档逐层向右展开。</small>
                </span>
              </label>
              <label class="b3-label zj-settings-mode zj-settings-browse-mode">
                <input type="radio" name="zj-column-mode" value="tree"
                  ${settings.columnMode === "tree" ? "checked" : ""}>
                <span>
                  <strong>树形模式</strong>
                  <small>在一栏中原地展开各层文档，层级越深，预览越窄。</small>
                </span>
              </label>
              <label class="b3-label zj-settings-mode zj-settings-browse-mode">
                <input type="radio" name="zj-column-mode" value="slide"
                  ${settings.columnMode === "slide" ? "checked" : ""}>
                <span>
                  <strong>Yazi 模式</strong>
                  <small>固定显示上一级、当前级、下一级，进出时整体平移。</small>
                </span>
              </label>
            </div>
            <div class="zj-settings-mode-options${settings.columnMode === "all" ? "" : " zj-settings-mode-options--disabled"}" data-mode-options="all">
              <div class="zj-settings-subcaption">展开模式设置</div>
              <label class="b3-label zj-settings-option">
                <input type="checkbox" class="b3-switch fn__flex-center" data-role="fit-all-columns"
                  ${settings.fitAllColumns ? "checked" : ""} ${settings.columnMode === "all" ? "" : "disabled"}>
                <span>
                  <strong>整面板显示全部栏位</strong>
                  <small>关闭后导航栏保持宽度、可横向滚动，预览始终固定在右侧。</small>
                </span>
              </label>
              <label class="b3-label zj-settings-option">
                <input type="checkbox" class="b3-switch fn__flex-center" data-role="persistent-roots"
                  ${settings.rootMode === "persistentRoots" ? "checked" : ""} ${settings.columnMode === "all" ? "" : "disabled"}>
                <span>
                  <strong>笔记本与一级笔记常驻</strong>
                  <small>关闭时仅常驻笔记本，文档继续逐层展开。</small>
                </span>
              </label>
            </div>
            <div class="zj-settings-mode-options${settings.columnMode === "tree" ? "" : " zj-settings-mode-options--disabled"}" data-mode-options="tree">
              <div class="zj-settings-subcaption">树形模式设置</div>
              <label class="b3-label zj-settings-option">
                <input type="checkbox" class="b3-switch fn__flex-center" data-role="auto-collapse-siblings"
                  ${settings.autoCollapseSiblings ? "checked" : ""} ${settings.columnMode === "tree" ? "" : "disabled"}>
                <span>
                  <strong>自动收起同级分支</strong>
                  <small>展开一篇文档时收起同级的其他分支，只保留当前路径。</small>
                </span>
              </label>
            </div>
            <div class="zj-settings-mode-options${settings.columnMode === "slide" ? "" : " zj-settings-mode-options--disabled"}" data-mode-options="slide">
              <div class="zj-settings-subcaption">Yazi 模式设置</div>
              <div class="b3-label zj-settings-option zj-settings-select-row">
                <span>
                  <strong>栏宽比例</strong>
                  <small>四栏宽度之比，拖动分界线时同步更新；默认 ${DEFAULT_SLIDE_RATIO.join(" : ")}。</small>
                </span>
                <span class="zj-settings-ratio">
                  ${settings.slideRatio.map((part, index) => `${index ? `<span class="zj-settings-ratio-sep">:</span>` : ""}<label class="zj-settings-ratio-part">
                    <input type="number" class="b3-text-field" data-slide-ratio="${index}" min="0.5" max="20" step="0.5" value="${part}"
                      ${settings.columnMode === "slide" ? "" : "disabled"}>
                    <small>${SLIDE_RATIO_LABELS[index]}</small>
                  </label>`).join("")}
                </span>
              </div>
            </div>
            <div class="zj-settings-caption">预览显示</div>
            <label class="b3-label zj-settings-option zj-settings-select-row">
              <span>
                <strong>预览正文字号</strong>
                <small>自动模式随正文宽度在编辑器字号的 72%–85% 间调整。</small>
              </span>
              <select class="b3-select fn__flex-center" data-role="preview-font-scale">
                ${[
                  ["auto", "自动（推荐）"],
                  ["70", "编辑器的 70%"],
                  ["75", "编辑器的 75%"],
                  ["80", "编辑器的 80%"],
                  ["85", "编辑器的 85%"],
                  ["90", "编辑器的 90%"],
                  ["95", "编辑器的 95%"],
                  ["100", "与编辑器一致"]
                ].map(([value, label]) => `<option value="${value}" ${String(settings.previewFontScale) === value ? "selected" : ""}>${label}</option>`).join("")}
              </select>
            </label>
            <label class="b3-label zj-settings-option">
              <input type="checkbox" class="b3-switch fn__flex-center" data-role="show-headings"
                ${settings.showHeadings ? "checked" : ""}>
              <span>
                <strong>标题大纲栏</strong>
                <small>在预览正文左侧显示标题结构；选择标题时只预览该标题范围。默认关闭。</small>
              </span>
            </label>
          </section>
          <section class="zj-settings-notebooks">
            <div class="zj-settings-caption">显示的笔记本</div>
            <div class="zj-settings-list">${rows}</div>
          </section>
        </div>
      </div>
      <div class="b3-dialog__action">
        <button class="b3-button b3-button--cancel">取消</button>
        <div class="fn__space"></div>
        <button class="b3-button b3-button--text">保存</button>
      </div>`
  });

  const syncModeOptions = () => {
    const mode = dialog.element.querySelector<HTMLInputElement>("input[name=zj-column-mode]:checked")?.value || "all";
    dialog.element.querySelectorAll<HTMLElement>("[data-mode-options]").forEach((group) => {
      const disabled = group.dataset.modeOptions !== mode;
      group.classList.toggle("zj-settings-mode-options--disabled", disabled);
      group.querySelectorAll<HTMLInputElement>("input").forEach((input) => {
        input.disabled = disabled;
      });
    });
  };
  dialog.element.querySelectorAll<HTMLInputElement>("input[name=zj-column-mode]").forEach((radio) => {
    radio.addEventListener("change", syncModeOptions);
  });
  syncModeOptions();

  const [cancelBtn, okBtn] = Array.from(dialog.element.querySelectorAll(".b3-dialog__action .b3-button"));
  cancelBtn.addEventListener("click", () => dialog.destroy());
  okBtn.addEventListener("click", () => {
    const checked = Array.from(
      dialog.element.querySelectorAll<HTMLInputElement>("input[data-id]:checked")
    ).map((el) => el.dataset.id!);
    const persistentRoots = dialog.element.querySelector<HTMLInputElement>("input[data-role=persistent-roots]")?.checked ?? false;
    const autoOpen = dialog.element.querySelector<HTMLInputElement>("input[data-role=auto-open]")?.checked ?? true;
    const showHeadings = dialog.element.querySelector<HTMLInputElement>("input[data-role=show-headings]")?.checked ?? false;
    const fitAllColumns = dialog.element.querySelector<HTMLInputElement>("input[data-role=fit-all-columns]")?.checked ?? true;
    const autoCollapseSiblings = dialog.element.querySelector<HTMLInputElement>("input[data-role=auto-collapse-siblings]")?.checked ?? true;
    const previewFontValue = dialog.element.querySelector<HTMLSelectElement>("select[data-role=preview-font-scale]")?.value || "auto";
    // 单项留空或无效时沿用原值，不让一个笔误把整组比例打回默认。
    const slideRatio = normalizeSlideRatio(settings.slideRatio.map((part, index) => {
      const value = Number.parseFloat(
        dialog.element.querySelector<HTMLInputElement>(`input[data-slide-ratio="${index}"]`)?.value || ""
      );
      return Number.isFinite(value) && value > 0 ? value : part;
    }));
    const columnMode = (
      dialog.element.querySelector<HTMLInputElement>("input[name=zj-column-mode]:checked")?.value || "all"
    ) as Settings["columnMode"];
    onSave({
      // 全选视为“显示全部”，这样以后新建的笔记本会自动出现
      notebooks: checked.length === notebooks.length ? [] : checked,
      autoOpen,
      showHeadings,
      fitAllColumns,
      autoCollapseSiblings,
      slideRatio,
      previewFontScale: previewFontValue === "auto" ? "auto" : Number(previewFontValue),
      rootMode: persistentRoots ? "persistentRoots" : "finder",
      columnMode
    });
    dialog.destroy();
  });
}
