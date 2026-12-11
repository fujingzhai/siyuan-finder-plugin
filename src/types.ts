export interface NotebookInfo {
  id: string;
  name: string;
  icon: string;
  sort: number;
  closed: boolean;
}

/** 一条文档（来自 /api/filetree/listDocsByPath 的 files 项） */
export interface DocItem {
  id: string;
  title: string;
  icon: string;
  /** 存储路径，如 /20230101xxx/20230202yyy.sy，天然包含祖先 id 链 */
  path: string;
  /** 所属笔记本 id */
  box: string;
  ctime: number;
  mtime: number;
  subFileCount: number;
  /** 在思源文档树原生顺序中的下标 */
  nativeIndex: number;
  /** 文档根块的原生 tags 属性；不包含正文中的 #标签#。 */
  tags: string[];
}

/** 文档正文中的标题块；多级标题始终在同一栏以缩进树呈现。 */
export interface HeadingItem {
  id: string;
  title: string;
  level: number;
}

/** 思源原生文档标签及访达为它补充的显示颜色。 */
export interface FinderTag {
  id: string;
  name: string;
  color: string;
  sort: number;
}

export type SortBy =
  | "doctree"
  | "nameAsc"
  | "nameDesc"
  | "updatedDesc"
  | "updatedAsc"
  | "createdDesc"
  | "createdAsc"
  | "custom";

export interface SortPref {
  by: SortBy;
  /** custom 模式下的手动顺序（id 列表，文档或笔记本） */
  manual?: string[];
}

export interface Settings {
  /** 面板显示哪些笔记本；空数组 = 显示全部打开的笔记本 */
  notebooks: string[];
  /** 每次启动思源时自动打开一次访达；用户本次手动关闭后不再重开 */
  autoOpen: boolean;
  /** 顶层栏位：默认只常驻笔记本栏；persistentRoots 让一级笔记也共同常驻 */
  rootMode: "persistentRoots" | "finder";
  /** 浏览方式：逐栏展开、在一栏中以树形原地展开，或 Yazi 模式（固定三栏随层级平移）。 */
  columnMode: "all" | "tree" | "slide";
  /** Yazi 模式上一级、当前级、下一级与预览四栏的宽度比。 */
  slideRatio: number[];
  /** 树形模式展开一行时收起同级的其他分支，只保留当前路径。 */
  autoCollapseSiblings: boolean;
  /** 展开模式是否把全部导航栏与预览压入面板；关闭时导航区横向滚动。 */
  fitAllColumns: boolean;
  /** 在预览正文左侧显示当前文档的标题大纲；默认关闭。 */
  showHeadings: boolean;
  /** 预览正文相对编辑器字号的比例；auto 会按正文实际宽度在 72%–85% 间调整。 */
  previewFontScale: "auto" | number;
}

export interface StoreData {
  settings: Settings;
  /** key = 笔记本 id（第一层）、父文档 id（更深层）或 NOTEBOOKS_KEY（笔记本栏） */
  sortPrefs: Record<string, SortPref>;
  /** 思源原生标签没有颜色；这里只保存访达补充的“标签名 → 颜色”。 */
  tagColors: Record<string, string>;
  /** 尚未绑定文档的待用标签；首次分配后即转为思源原生文档标签。 */
  pendingTags: string[];
  /** 面板运行状态（上次定位的笔记本等） */
  state: {
    lastNotebook?: string;
    /** 预览下方的信息面板是否收起；分界线中央的按钮始终保留用于恢复。 */
    infoCollapsed?: boolean;
    /** Yazi 模式叶子文档第三栏中，信息区最多占的高度比例；未设置时为一半。 */
    slideInfoShare?: number;
    /** 用户拖动后的栏宽偏好；key 区分模式、层级和栏位角色。 */
    columnWidths?: Record<string, number>;
  };
}

/** 笔记本栏排序偏好的 key */
export const NOTEBOOKS_KEY = "__notebooks__";

/** 第二栏（全部一级笔记）整栏排序依据的 key；自定义手动顺序仍按各笔记本分别存 */
export const ROOT_DOCS_KEY = "__root_docs__";

/** 笔记本栏可用的排序方式（lsNotebooks 无时间字段） */
export const NOTEBOOK_SORTS: Array<{ by: SortBy; label: string }> = [
  { by: "doctree", label: "跟随文档树" },
  { by: "nameAsc", label: "名称 A→Z" },
  { by: "nameDesc", label: "名称 Z→A" },
  { by: "custom", label: "自定义（拖拽排序）" }
];

export const SORT_LABELS: Record<SortBy, string> = {
  doctree: "跟随文档树",
  nameAsc: "名称 A→Z",
  nameDesc: "名称 Z→A",
  updatedDesc: "更新时间 新→旧",
  updatedAsc: "更新时间 旧→新",
  createdDesc: "创建时间 新→旧",
  createdAsc: "创建时间 旧→新",
  custom: "自定义（拖拽排序）"
};

/** 每一种排序依据都有自己的图形，按钮和菜单共用同一套语义。 */
export const SORT_ICONS: Record<SortBy, string> = {
  doctree: "iconSySortTree",
  nameAsc: "iconSySortNameAsc",
  nameDesc: "iconSySortNameDesc",
  updatedDesc: "iconSySortUpdatedDesc",
  updatedAsc: "iconSySortUpdatedAsc",
  createdDesc: "iconSySortCreatedDesc",
  createdAsc: "iconSySortCreatedAsc",
  custom: "iconSySortCustom"
};
