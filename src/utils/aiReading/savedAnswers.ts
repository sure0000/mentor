// AI 伴读：问 AI / 没看懂 / 问作者三类生成内容的保存模型（纯逻辑，无 DOM / 无 IPC，便于单测）。
// 一条记录 = 一段生成依据（anchor，通常是原文短引）+ 针对它的一轮或多轮问答。
// 「没看懂」的每一层、「问作者」的每一次追问、「问 AI」的一次提问都作为一轮存进同一条记录。
import type { QaSource } from "./bookQa";
import { normalizeForMatch } from "./chapterPoints";

export type SavedAnswerKind = "ask" | "explain" | "author";
export const SAVED_ANSWER_KINDS: SavedAnswerKind[] = ["ask", "explain", "author"];

export interface SavedTurn {
  /** 问 AI / 问作者：读者的问题；没看懂：层的 id（rephrase / example / steps / context） */
  question: string;
  content: string;
  sources?: QaSource[];
  usage?: string;
  createdAt: number;
}

export interface SavedAnswer {
  id: string;
  kind: SavedAnswerKind;
  /** 生成时所在的文档；-1 表示针对整本书（没有具体章节） */
  docIndex: number;
  /** 生成依据的原文；空串表示针对整本书提问，不在书页上标记 */
  anchor: string;
  turns: SavedTurn[];
  createdAt: number;
  updatedAt: number;
}

export interface SavedAnswersFile {
  version: number;
  items: SavedAnswer[];
}

export const SAVED_ANSWERS_VERSION = 1;

/** 标记定位用：锚点过长时只取前 40 个规范字；太短（< 4）不画标记 */
export const ANCHOR_MARK_MAX = 40;
export const ANCHOR_MARK_MIN = 4;

/** FNV-1a：只用于生成稳定的 id，不做安全用途 */
const hash = (text: string) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36);
};

/** 规范化的锚点：用于 id 与书页定位（去空白、小写、全半角统一） */
export const anchorKey = (anchor: string) => normalizeForMatch(anchor).slice(0, 300);

export const savedAnswerId = (
  kind: SavedAnswerKind,
  docIndex: number,
  anchor: string
) => `${kind}:${docIndex}:${hash(anchorKey(anchor))}`;

export const emptySavedAnswers = (): SavedAnswersFile => ({
  version: SAVED_ANSWERS_VERSION,
  items: [],
});

export const isSavedAnswersValid = (v: unknown): v is SavedAnswersFile => {
  const o = v as SavedAnswersFile | null;
  return (
    !!o &&
    o.version === SAVED_ANSWERS_VERSION &&
    Array.isArray(o.items) &&
    o.items.every(
      (item) =>
        !!item &&
        typeof item.id === "string" &&
        SAVED_ANSWER_KINDS.includes(item.kind) &&
        typeof item.docIndex === "number" &&
        typeof item.anchor === "string" &&
        Array.isArray(item.turns)
    )
  );
};

/** 追加一轮；同一条记录（kind + docIndex + anchor）不存在时新建 */
export const appendTurn = (
  file: SavedAnswersFile,
  params: {
    kind: SavedAnswerKind;
    docIndex: number;
    anchor: string;
    turn: SavedTurn;
  }
): SavedAnswersFile => {
  const id = savedAnswerId(params.kind, params.docIndex, params.anchor);
  const now = params.turn.createdAt || Date.now();
  const items = [...file.items];
  const at = items.findIndex((i) => i.id === id);
  if (at >= 0) {
    const item = items[at];
    items[at] = {
      ...item,
      turns: [...item.turns, params.turn],
      updatedAt: now,
    };
  } else {
    items.push({
      id,
      kind: params.kind,
      docIndex: params.docIndex,
      anchor: params.anchor,
      turns: [params.turn],
      createdAt: now,
      updatedAt: now,
    });
  }
  return { ...file, items };
};

/** 替换某一轮（重新生成）；找不到时原样返回 */
export const replaceTurn = (
  file: SavedAnswersFile,
  id: string,
  turnIndex: number,
  turn: SavedTurn
): SavedAnswersFile => ({
  ...file,
  items: file.items.map((item) =>
    item.id === id && item.turns[turnIndex]
      ? {
          ...item,
          turns: item.turns.map((t, i) => (i === turnIndex ? turn : t)),
          updatedAt: turn.createdAt || Date.now(),
        }
      : item
  ),
});

export const removeSavedAnswer = (
  file: SavedAnswersFile,
  id: string
): SavedAnswersFile => ({
  ...file,
  items: file.items.filter((item) => item.id !== id),
});

/** 某条记录（kind + docIndex + anchor） */
export const findSavedAnswer = (
  file: SavedAnswersFile,
  kind: SavedAnswerKind,
  docIndex: number,
  anchor: string
) => {
  const id = savedAnswerId(kind, docIndex, anchor);
  return file.items.find((i) => i.id === id) || null;
};

/** 某一章里可以画标记的记录：有锚点且够长 */
export const markableAnswers = (
  file: SavedAnswersFile,
  docIndex: number
): SavedAnswer[] =>
  file.items.filter(
    (i) =>
      i.docIndex === docIndex &&
      i.turns.length > 0 &&
      anchorKey(i.anchor).length >= ANCHOR_MARK_MIN
  );

/** 书页标记的定位串：取规范化锚点的前 40 字，避免长段落搜不到 */
export const anchorProbe = (anchor: string) =>
  anchorKey(anchor).slice(0, ANCHOR_MARK_MAX);
