import { Dialog } from "siyuan";
import { listDocs, lsNotebooks } from "./api";
import type { NotebookInfo, Settings } from "./types";
import { escapeHTML, iconHTML, notebookIconHTML } from "./render";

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
        <div class="b3-dialog__content cnav-picker">
          <div class="cnav-picker-tree"><div class="cnav-picker-loading">加载中…</div></div>
        </div>
        <div class="b3-dialog__action">
          <button class="b3-button b3-button--cancel">取消</button>
          <div class="fn__space"></div>
          <button class="b3-button b3-button--text" disabled>移动到此处</button>
        </div>`,
      destroyCallback: () => done(null)
    });

    const tree = dialog.element.querySelector(".cnav-picker-tree") as HTMLElement;
    const [cancelBtn, okBtn] = Array.from(
      dialog.element.querySelectorAll(".b3-dialog__action .b3-button")
    ) as HTMLButtonElement[];

    cancelBtn.addEventListener("click", () => dialog.destroy());
    okBtn.addEventListener("click", () => {
      done(selected);
      dialog.destroy();
    });

    const select = (row: HTMLElement, target: MoveTarget) => {
      tree.querySelectorAll(".cnav-picker-row--selected").forEach((el) =>
        el.classList.remove("cnav-picker-row--selected"));
      row.classList.add("cnav-picker-row--selected");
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
      wrap.className = "cnav-picker-node";
      const row = document.createElement("div");
      row.className = "cnav-picker-row" + (opts.target ? "" : " cnav-picker-row--disabled");
      row.innerHTML = `
        <span class="cnav-picker-arrow${opts.hasChildren ? "" : " fn__hidden"}"><svg><use xlink:href="#iconRight"></use></svg></span>
        ${opts.icon}
        <span class="cnav-picker-title">${escapeHTML(opts.title)}</span>`;
      wrap.appendChild(row);
      const childBox = document.createElement("div");
      childBox.className = "cnav-picker-children fn__none";
      wrap.appendChild(childBox);

      let loaded = false;
      const arrow = row.querySelector(".cnav-picker-arrow") as HTMLElement;
      arrow.addEventListener("click", async (e) => {
        e.stopPropagation();
        const open = childBox.classList.contains("fn__none");
        childBox.classList.toggle("fn__none", !open);
        arrow.classList.toggle("cnav-picker-arrow--open", open);
        if (open && !loaded && opts.loadChildren) {
          loaded = true;
          childBox.innerHTML = `<div class="cnav-picker-loading">加载中…</div>`;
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
          container.innerHTML = `<div class="cnav-picker-loading">（无子文档）</div>`;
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
        container.innerHTML = `<div class="cnav-picker-loading">${escapeHTML((err as Error).message)}</div>`;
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
      tree.innerHTML = `<div class="cnav-picker-loading">${escapeHTML((err as Error).message)}</div>`;
    });
  });
}

/** 设置对话框：显示哪些笔记本、单击行为。保存后回调。 */
export function openSettingsDialog(
  notebooks: NotebookInfo[],
  settings: Settings,
  onSave: (patch: Partial<Settings>) => void
): void {
  const showAll = settings.notebooks.length === 0;
  const rows = notebooks.map((nb) => `
    <label class="fn__flex b3-label cnav-settings-row">
      <input type="checkbox" class="b3-switch fn__flex-center" data-id="${nb.id}"
        ${showAll || settings.notebooks.includes(nb.id) ? "checked" : ""}>
      <span class="fn__space"></span>
      ${notebookIconHTML(nb)}
      <span class="fn__space"></span>
      <span>${escapeHTML(nb.name)}</span>
    </label>`).join("");

  const dialog = new Dialog({
    title: "分栏导航设置",
    width: "420px",
    content: `
      <div class="b3-dialog__content">
        <div class="cnav-settings-caption">显示的笔记本</div>
        <div class="cnav-settings-list">${rows}</div>
        <div class="fn__hr--b"></div>
        <label class="fn__flex b3-label cnav-settings-row">
          <input type="checkbox" class="b3-switch fn__flex-center" data-role="clickOpens"
            ${settings.clickOpensDoc ? "checked" : ""}>
          <span class="fn__space"></span>
          <span>单击文档时在编辑器中打开<div class="b3-label__text">关闭后单击仅展开子级，双击才打开文档</div></span>
        </label>
      </div>
      <div class="b3-dialog__action">
        <button class="b3-button b3-button--cancel">取消</button>
        <div class="fn__space"></div>
        <button class="b3-button b3-button--text">保存</button>
      </div>`
  });

  const [cancelBtn, okBtn] = Array.from(dialog.element.querySelectorAll(".b3-dialog__action .b3-button"));
  cancelBtn.addEventListener("click", () => dialog.destroy());
  okBtn.addEventListener("click", () => {
    const checked = Array.from(
      dialog.element.querySelectorAll<HTMLInputElement>("input[data-id]:checked")
    ).map((el) => el.dataset.id!);
    const clickOpensDoc = (dialog.element.querySelector("input[data-role=clickOpens]") as HTMLInputElement).checked;
    onSave({
      // 全选视为“显示全部”，这样以后新建的笔记本会自动出现
      notebooks: checked.length === notebooks.length ? [] : checked,
      clickOpensDoc
    });
    dialog.destroy();
  });
}
