// AI 伴读 v3 I-C：问作者（I4）与观点交锋（I5）的纯逻辑（无 DOM / 无 IPC，便于单测）。
// 问作者：以作者的立场、依据书中论证回答读者的质疑，走全书问答的流式与出处核对；界面标注「模型模拟的作者观点」。
// 观点交锋：针对一条核心观点，列出 1–3 位其他思想家 / 学派的反驳（来自书籍档案的批评与模型知识），
// 每条可再问「作者会怎么回应」。设计见 docs/ai-reading/proactive-companion-design.md §6 I4 / I5。
import { hashText, normalizeForMatch } from "./chapterPoints";
import type { BookGenre } from "./bookProfile";
import type { ActionResult } from "./readingMarks";

export const DEBATE_VERSION = 1;
const MAX_COUNTERS = 3;

export interface Counterpoint {
  /** 提出反驳的思想家 / 学派 / 研究传统 */
  who: string;
  point: string;
}

export interface Debate {
  version: number;
  claim: string;
  counters: Counterpoint[];
  /** 「作者会怎么回应」的结果，键为 counters 下标 */
  replies: Record<string, ActionResult>;
  createdAt: number;
}

export interface DebateFile {
  version: number;
  /** 键为 debateKey(claim) */
  items: Record<string, Debate>;
}

export const debateKey = (claim: string) => hashText(normalizeForMatch(claim));

/** 各书类型启用的互动（设计 §6.0）：工具书都不做；问作者不用于教材，交锋不用于叙事 */
export const authorFeaturesFor = (genre: BookGenre | null | undefined) => ({
  ask: genre !== "reference" && genre !== "textbook",
  debate: genre !== "reference" && genre !== "narrative",
});

export const DEBATE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["counters"],
  properties: {
    counters: {
      type: "array",
      maxItems: MAX_COUNTERS,
      description: "1–3 条来自学界 / 思想史的有分量的反驳；找不到真实存在的反驳就返回空数组",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["who", "point"],
        properties: {
          who: {
            type: "string",
            description: "提出反驳的人、学派或研究传统（必须真实存在），如「卡尔·波普尔」「行为经济学」",
          },
          point: { type: "string", description: "反驳的要点，2–3 句，具体说明它针对这条观点的哪一部分" },
        },
      },
    },
  },
} as const;

const clip = (s: string, n: number) => {
  const t = (s || "").replace(/\s+/g, " ").trim();
  return t.length > n ? t.slice(0, n) + "…" : t;
};

export const buildDebatePrompt = (params: {
  bookTitle: string;
  /** 识别出的作品（书名 + 作者），没有时为空 */
  work: string;
  chapterTitle: string;
  claim: string;
  /** 书籍档案中的主要批评（context.critiques） */
  critiques: string[];
  languageLine: string;
}) =>
  [
    `书名：《${params.bookTitle}》` + (params.work ? `（${params.work}）` : ""),
    params.chapterTitle ? `章节：${params.chapterTitle}` : "",
    "作者的主张：",
    "<claim>",
    clip(params.claim, 600),
    "</claim>",
    params.critiques.length ? "学界 / 评论界对本书的主要批评（可参考，只选与这条主张相关的）：\n" + params.critiques.map((c) => `- ${c}`).join("\n") : "",
    "",
    "请列出针对这条主张的有分量的反驳（counters）。",
    params.languageLine,
  ]
    .filter(Boolean)
    .join("\n");

const s = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/** 整理反驳：去掉缺人或缺要点的、同一人重复的，最多 3 条 */
export const toCounterpoints = (raw: unknown): Counterpoint[] => {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const seen = new Set<string>();
  const out: Counterpoint[] = [];
  for (const item of Array.isArray(r.counters) ? r.counters : []) {
    const o = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
    const who = s(o.who);
    const point = s(o.point);
    const key = normalizeForMatch(who);
    if (!who || !point || seen.has(key)) continue;
    seen.add(key);
    out.push({ who, point });
    if (out.length >= MAX_COUNTERS) break;
  }
  return out;
};

export const isDebateFileValid = (v: unknown): v is DebateFile => {
  const o = (v && typeof v === "object" ? v : {}) as Partial<DebateFile>;
  return o.version === DEBATE_VERSION && !!o.items && typeof o.items === "object";
};

/** 问作者：把读者的问题与所针对的主张拼成给问答的提问 */
export const authorQuestion = (claim: string, question: string) =>
  [`针对作者的这条主张：「${clip(claim, 300)}」`, `读者的问题或质疑：${question.trim()}`].join("\n");

/** 交锋：请作者回应某条反驳 */
export const authorReplyQuestion = (claim: string, counter: Counterpoint) =>
  authorQuestion(claim, `${counter.who}反驳说：${counter.point} 你会怎么回应？`);
