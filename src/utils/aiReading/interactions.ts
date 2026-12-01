// AI 伴读 v3 I-A：互动种子（章末小测、预测）与读者互动记录的纯逻辑（无 DOM / 无 IPC，便于单测）。
// 种子随书籍档案一次生成（每章附带），展示时不再调用 AI。
// 读者的预测与「小测已看过」存 interactions.json，只用于对照与避免重复弹出，不打分、不统计。
// 设计见 docs/ai-reading/proactive-companion-design.md §6 I1 / I2。
import { normalizeForMatch, verifyQuote } from "./chapterPoints";
import type { BookGenre } from "./bookProfile";

export interface QuizItem {
  stem: string;
  options: string[];
  /** 正确选项的下标 */
  answer: number;
  /** 补充视角的解释（不是「你答错了」） */
  explain: string;
  /** 本章原文中能核对到的短引；核对不到为空 */
  quote: string;
}

export interface PredictSeed {
  /** 进章时的问题：本章要回答 X，你觉得作者会怎么回答？ */
  question: string;
  options: string[];
  /** 作者的回答（章末揭晓） */
  answer: string;
}

const MAX_QUIZ = 3;
const MIN_OPTIONS = 2;
const MAX_OPTIONS = 4;
const MAX_PREDICT_OPTIONS = 3;

const s = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const obj = (v: unknown) => (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
const options = (v: unknown, max: number) => {
  const seen = new Set<string>();
  return (Array.isArray(v) ? v : [])
    .map(s)
    .filter((o) => {
      const n = normalizeForMatch(o);
      if (!n || seen.has(n)) return false;
      seen.add(n);
      return true;
    })
    .slice(0, max);
};

/**
 * 整理模型给出的小测：选项 2–4 个且去重、答案下标有效才保留；
 * 短引必须能在本章原文中核对（没有原文时一律不带短引）。
 */
export const toQuizItems = (raw: unknown, chapterText = ""): QuizItem[] => {
  const source = chapterText ? normalizeForMatch(chapterText) : "";
  const out: QuizItem[] = [];
  for (const item of Array.isArray(raw) ? raw : []) {
    const o = obj(item);
    const stem = s(o.stem);
    const rawOptions = Array.isArray(o.options) ? o.options.map(s) : [];
    const answer = Number(o.answer);
    if (!stem || !Number.isInteger(answer) || answer < 0 || answer >= rawOptions.length) continue;
    // 去重会移动下标：按答案文字重新定位
    const opts = options(rawOptions, MAX_OPTIONS);
    const answerIndex = opts.indexOf(rawOptions[answer]);
    if (opts.length < MIN_OPTIONS || answerIndex < 0) continue;
    const quote = s(o.quote);
    out.push({
      stem,
      options: opts,
      answer: answerIndex,
      explain: s(o.explain),
      quote: source && quote && verifyQuote(quote, source) ? quote : "",
    });
    if (out.length >= MAX_QUIZ) break;
  }
  return out;
};

/** 整理预测种子：需要问题、2–3 个选项和作者的回答，否则视为没有 */
export const toPredictSeed = (raw: unknown): PredictSeed | null => {
  const o = obj(raw);
  const question = s(o.question);
  const answer = s(o.answer);
  const opts = options(o.options, MAX_PREDICT_OPTIONS);
  if (!question || !answer || opts.length < MIN_OPTIONS) return null;
  return { question, options: opts, answer };
};

/** 工具书不做小测与预测（设计 §6.0） */
export const genreAllowsInteractions = (genre: BookGenre | null | undefined) => genre !== "reference";

// ---- 读者互动记录（interactions.json） ----

export const INTERACTIONS_VERSION = 1;

export interface Prediction {
  /** 选了第几个选项；自己写的为 -1 */
  choice: number;
  /** 自己写的预测（choice = -1 时） */
  text: string;
  at: number;
}

export interface BookInteractions {
  version: number;
  /** 按章（档案条目的 docIndex）记录的预测 */
  predictions: Record<string, Prediction>;
  /** 已出现过章末卡片（小测、预测对照）的章：重读时不再弹出 */
  endSeen: number[];
}

export const emptyInteractions = (): BookInteractions => ({
  version: INTERACTIONS_VERSION,
  predictions: {},
  endSeen: [],
});

export const isInteractionsValid = (v: unknown): v is BookInteractions => {
  const o = obj(v);
  return (
    o.version === INTERACTIONS_VERSION &&
    !!o.predictions &&
    typeof o.predictions === "object" &&
    Array.isArray(o.endSeen)
  );
};

export const withPrediction = (
  state: BookInteractions,
  chapterKey: number,
  prediction: Omit<Prediction, "text"> & { text?: string }
): BookInteractions => ({
  ...state,
  predictions: {
    ...state.predictions,
    [chapterKey]: { choice: prediction.choice, text: (prediction.text || "").trim(), at: prediction.at },
  },
});

export const withEndSeen = (state: BookInteractions, chapterKey: number): BookInteractions =>
  state.endSeen.includes(chapterKey) ? state : { ...state, endSeen: [...state.endSeen, chapterKey] };

export const predictionText = (seed: PredictSeed, p: Prediction | null | undefined) =>
  !p ? "" : p.choice >= 0 ? seed.options[p.choice] || "" : p.text;

/**
 * 读完一章时章末卡片的互动内容：小测；读者做过预测时的「你的预测 vs 作者的回答」。
 * 这一章的卡片出现过、或两者都没有时为 null（不弹卡片）。
 */
export const chapterEndInteractions = (params: {
  chapterKey: number;
  quiz?: QuizItem[];
  predict?: PredictSeed | null;
  interactions: BookInteractions;
}) => {
  if (params.interactions.endSeen.includes(params.chapterKey)) return null;
  const quiz = params.quiz || [];
  const seed = params.predict || null;
  const mine = seed ? predictionText(seed, params.interactions.predictions[params.chapterKey]) : "";
  const prediction = seed && mine ? { question: seed.question, mine, author: seed.answer } : null;
  if (quiz.length === 0 && !prediction) return null;
  return { quiz, prediction };
};
