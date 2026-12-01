/** 设置项：读完一章时提示「看看本章要点？」（FR-SUM-08，默认关闭） */
export const CHAPTER_END_PROMPT_KEY = "isAiChapterEndPrompt";

/** 设置项：进入新章节时显示预读卡（默认开启，值为 "no" 时关闭） */
export const CHAPTER_PREVIEW_KEY = "isAiChapterPreview";

// AI 伴读：从面板外部（如读完一章的提示）请求在伴读面板中打开某一章。
// 伴读面板在挂载/更新时消费该请求；模块内状态，不持久化。
type Listener = (docIndex: number) => void;

let pending: number | null = null;
const listeners = new Set<Listener>();

export const requestOpenChapterPoints = (docIndex: number) => {
  pending = docIndex;
  listeners.forEach((l) => l(docIndex));
};

/** 取走待处理的请求（只消费一次） */
export const takePendingChapter = () => {
  const v = pending;
  pending = null;
  return v;
};

export const subscribeOpenChapter = (listener: Listener) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const hasPendingChapter = () => pending !== null;

// AI 伴读 v2：「没看懂」分层解释的请求（选中菜单、难点注脚卡片发起，ExplainPanel 消费）
export type ExplainRequest = { text: string; docIndex: number };
type ExplainListener = (req: ExplainRequest) => void;
const explainListeners = new Set<ExplainListener>();

export const requestExplain = (req: ExplainRequest) => {
  explainListeners.forEach((l) => l(req));
};

export const subscribeExplain = (listener: ExplainListener) => {
  explainListeners.add(listener);
  return () => {
    explainListeners.delete(listener);
  };
};

// AI 伴读 v2：从读完一章的提示进入「复述本章」。ChapterCompanion 挂载时消费（只消费一次）
let pendingRecap: number | null = null;

export const requestChapterRecap = (docIndex: number) => {
  pendingRecap = docIndex;
  requestOpenChapterPoints(docIndex);
};

export const takePendingRecap = (docIndex: number) => {
  if (pendingRecap !== docIndex) return false;
  pendingRecap = null;
  return true;
};

// 书页上划选文字后的伴读功能（辅助阅读 / 知识关联 / 拓展阅读），SelectionCompanion 消费。
// 与「没看懂」共用书页右侧的浮动位置：打开一个时关掉另一个
export type SelectionCompanionRequest = {
  text: string;
  docIndex: number;
  action: "assist" | "relate" | "further";
};
type SelectionListener = (req: SelectionCompanionRequest) => void;
const selectionListeners = new Set<SelectionListener>();

export const requestSelectionCompanion = (req: SelectionCompanionRequest) => {
  selectionListeners.forEach((l) => l(req));
};

export const subscribeSelectionCompanion = (listener: SelectionListener) => {
  selectionListeners.add(listener);
  return () => {
    selectionListeners.delete(listener);
  };
};

/** 设置项：在书页的章节标题旁显示「本章伴读」入口（默认开启，值为 "no" 时关闭） */
export const HEADING_HINT_KEY = "isAiHeadingHint";

// v3 I-A：章末卡片（小测、预测对照）打开时，下一章的预读卡等它关闭后再出现，避免两张卡叠在一起
let chapterEndOpen = false;
const chapterEndListeners = new Set<(open: boolean) => void>();

export const setChapterEndOpen = (open: boolean) => {
  if (chapterEndOpen === open) return;
  chapterEndOpen = open;
  chapterEndListeners.forEach((l) => l(open));
};

export const isChapterEndOpen = () => chapterEndOpen;

export const subscribeChapterEndOpen = (listener: (open: boolean) => void) => {
  chapterEndListeners.add(listener);
  return () => {
    chapterEndListeners.delete(listener);
  };
};

// v3 I-C：问作者 / 观点交锋（核心观点的注脚卡片、伴读面板发起，AuthorCard 消费）。
// 与「没看懂」、划选伴读共用书页右侧的浮动位置：打开一个时关掉其他
export type AuthorRequest = {
  claim: string;
  docIndex: number;
  chapterTitle: string;
  mode: "ask" | "debate";
};
type AuthorListener = (req: AuthorRequest) => void;
const authorListeners = new Set<AuthorListener>();

export const requestAuthor = (req: AuthorRequest) => {
  authorListeners.forEach((l) => l(req));
};

export const subscribeAuthor = (listener: AuthorListener) => {
  authorListeners.add(listener);
  return () => {
    authorListeners.delete(listener);
  };
};
