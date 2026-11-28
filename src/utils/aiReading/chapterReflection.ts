// AI 伴读 v2 阶段 C：章末复述反馈（F7）、引导问题进度（F8）、高亮对比（F9）的纯逻辑。
// 无 DOM / 无 IPC，便于单测。设计见 docs/ai-reading/deep-reading-design.md §3.3。
import type { ChapterMarks } from "./readingMarks";
import type { GuidingQuestion, ReadingGoals } from "./readingGoals";
import { hashText, normalizeForMatch } from "./chapterPoints";

export const REFLECTION_VERSION = 1;

export type GoalLevel = "none" | "partial" | "answered";

export interface GoalProgress {
  goalId: string;
  level: GoalLevel;
  /** 本章对该问题给出了什么回答（一句话）；level 为 none 时为空 */
  note: string;
  /** 支撑回答的原文短引 */
  quote: string;
  verified: boolean;
}

export interface FeedbackItem {
  text: string;
  /** 对应的原文短引（可为空） */
  quote: string;
  verified: boolean;
}

export interface ChapterReflection {
  version: number;
  docIndex: number;
  chapterTitle: string;
  textHash: string;
  /** 读者的复述原文 */
  summary: string;
  /** 说对了的部分 */
  covered: FeedbackItem[];
  /** 遗漏的核心内容 */
  missed: FeedbackItem[];
  /** 理解有偏差的地方 */
  misread: FeedbackItem[];
  /** 一句鼓励性的总结（不打分） */
  comment: string;
  goalProgress: GoalProgress[];
  durationMs: number;
  createdAt: number;
}

/** 复述过短时不调用 AI（至少写一句完整的话） */
export const MIN_SUMMARY_CHARS = 8;

const feedbackItems = {
  type: "array",
  maxItems: 4,
  items: {
    type: "object",
    additionalProperties: false,
    required: ["text", "quote"],
    properties: {
      text: { type: "string", description: "一句话" },
      quote: {
        type: "string",
        description:
          "从本章原文中逐字复制的相关短句（10–40 字），没有合适的留空",
      },
    },
  },
} as const;

export const REFLECTION_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["covered", "missed", "misread", "comment", "goals"],
  properties: {
    covered: { ...feedbackItems, description: "读者复述中说对了的核心内容" },
    missed: {
      ...feedbackItems,
      description: "读者遗漏的核心观点或关键论证；不要列细枝末节",
    },
    misread: {
      ...feedbackItems,
      description: "读者理解有偏差或说错的地方；没有就留空数组",
    },
    comment: {
      type: "string",
      description: "一两句话的总结，语气是同伴而非考官，不打分",
    },
    goals: {
      type: "array",
      description:
        "对每个给出的引导问题，判断本章对它的回答程度；没有引导问题时为空数组",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "level", "note", "quote"],
        properties: {
          id: {
            type: "string",
            description: "引导问题的 id，必须是输入中给出的",
          },
          level: { type: "string", enum: ["none", "partial", "answered"] },
          note: {
            type: "string",
            description: "本章对该问题的回答，一句话；level 为 none 时留空",
          },
          quote: {
            type: "string",
            description: "支撑回答的原文短句（10–40 字），逐字复制；没有留空",
          },
        },
      },
    },
  },
} as const;

/** 复述反馈的用户提示词（系统提示词见 prompts.ts 的 chapterReflection） */
export const buildReflectionPrompt = (params: {
  bookTitle: string;
  chapterTitle: string;
  chapterText: string;
  marks: ChapterMarks | null;
  questions: GuidingQuestion[];
  summary: string;
  maxChars: number;
  languageLine?: string;
}) => {
  const { marks } = params;
  const text =
    params.chapterText.length > params.maxChars
      ? params.chapterText.slice(0, params.maxChars) + "\n…（本章后文略）"
      : params.chapterText;
  const ideas = (marks?.annotations || []).filter((a) => a.kind === "idea");
  return [
    `书名：《${params.bookTitle}》`,
    `本章：${params.chapterTitle}`,
    marks?.overview ? `本章核心主张（伴读已生成）：${marks.overview}` : "",
    ideas.length
      ? "本章核心观点（伴读已生成）：\n" +
        ideas.map((a) => `- ${a.quote}`).join("\n")
      : "",
    params.questions.length
      ? "读者的引导问题：\n" +
        params.questions.map((q) => `[${q.id}] ${q.text}`).join("\n")
      : "读者没有设置引导问题，goals 输出空数组。",
    "",
    `<chapter>\n${text}\n</chapter>`,
    "",
    `<reader_summary>\n${params.summary.trim()}\n</reader_summary>`,
    "",
    "请按 Schema 输出反馈。quote 保持原文语言、逐字复制。",
    params.languageLine || "",
  ]
    .filter((l) => l !== "")
    .join("\n");
};

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

const verify = (quote: string, normalizedSource: string) => {
  const q = normalizeForMatch(quote);
  return q.length >= 4 && normalizedSource.includes(q);
};

const toItems = (raw: unknown, source: string): FeedbackItem[] =>
  (Array.isArray(raw) ? raw : [])
    .map((x) =>
      x && typeof x === "object" ? (x as Record<string, unknown>) : {}
    )
    .map((x) => {
      const quote = str(x.quote);
      return { text: str(x.text), quote, verified: verify(quote, source) };
    })
    .filter((x) => x.text)
    .slice(0, 4);

/** 整理模型输出并核对引文；只保留输入中存在的引导问题 */
export const toChapterReflection = (
  raw: unknown,
  ctx: {
    docIndex: number;
    chapterTitle: string;
    chapterText: string;
    summary: string;
    questions: GuidingQuestion[];
    durationMs: number;
  }
): ChapterReflection => {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<
    string,
    unknown
  >;
  const source = normalizeForMatch(ctx.chapterText);
  const covered = toItems(r.covered, source);
  const missed = toItems(r.missed, source);
  const misread = toItems(r.misread, source);
  const comment = str(r.comment);
  if (!covered.length && !missed.length && !misread.length && !comment)
    throw new Error("empty-reflection");
  const valid = new Set(ctx.questions.map((q) => q.id));
  const seen = new Set<string>();
  const goalProgress: GoalProgress[] = [];
  for (const item of Array.isArray(r.goals) ? r.goals : []) {
    const o = (item && typeof item === "object" ? item : {}) as Record<
      string,
      unknown
    >;
    const id = str(o.id).replace(/^\[|\]$/g, "");
    if (!valid.has(id) || seen.has(id)) continue;
    seen.add(id);
    const level: GoalLevel =
      o.level === "answered" || o.level === "partial" ? o.level : "none";
    const quote = level === "none" ? "" : str(o.quote);
    goalProgress.push({
      goalId: id,
      level,
      note: level === "none" ? "" : str(o.note),
      quote,
      verified: verify(quote, source),
    });
  }
  return {
    version: REFLECTION_VERSION,
    docIndex: ctx.docIndex,
    chapterTitle: ctx.chapterTitle,
    textHash: hashText(ctx.chapterText),
    summary: ctx.summary.trim(),
    covered,
    missed,
    misread,
    comment,
    goalProgress,
    durationMs: ctx.durationMs,
    createdAt: Date.now(),
  };
};

export const isReflectionValid = (
  r: Partial<ChapterReflection> | null | undefined,
  chapter: { docIndex: number; text: string }
): r is ChapterReflection =>
  !!r &&
  r.version === REFLECTION_VERSION &&
  r.docIndex === chapter.docIndex &&
  r.textHash === hashText(chapter.text) &&
  Array.isArray(r.goalProgress);

// ---------- F8 引导问题进度（汇总各章复述） ----------

const LEVEL_RANK: Record<GoalLevel, number> = {
  none: 0,
  partial: 1,
  answered: 2,
};

export interface GoalStatus {
  question: GuidingQuestion;
  /** 各章中最高的回答程度 */
  level: GoalLevel;
  /** 有回答（partial / answered）的章节，按章节顺序 */
  answers: {
    docIndex: number;
    chapterTitle: string;
    level: GoalLevel;
    note: string;
    quote: string;
    verified: boolean;
  }[];
}

/** 把各章复述里的引导问题进度汇总到每个问题上 */
export const summarizeGoalProgress = (
  goals: ReadingGoals,
  reflections: ChapterReflection[]
): GoalStatus[] =>
  goals.questions.map((question) => {
    const answers = reflections
      .flatMap((r) =>
        r.goalProgress
          .filter((g) => g.goalId === question.id && g.level !== "none")
          .map((g) => ({
            docIndex: r.docIndex,
            chapterTitle: r.chapterTitle,
            level: g.level,
            note: g.note,
            quote: g.quote,
            verified: g.verified,
          }))
      )
      .sort((a, b) => a.docIndex - b.docIndex);
    const level = answers.reduce<GoalLevel>(
      (best, a) => (LEVEL_RANK[a.level] > LEVEL_RANK[best] ? a.level : best),
      "none"
    );
    return { question, level, answers };
  });

// ---------- F9 高亮对比 ----------

export interface HighlightComparison {
  /** 用户高亮覆盖到的核心观点 */
  matchedIdeas: string[];
  /** 用户没有高亮的核心观点（只含能在原文中定位的） */
  missedIdeas: string[];
  /** 本章用户高亮数 */
  highlightCount: number;
}

/**
 * 判断两段文字是否「对应同一处」：一方包含另一方，或共享一段足够长的连续文字。
 * 用户高亮常只划半句，核心观点原句也可能比高亮短。
 */
export const overlaps = (a: string, b: string, minShared = 8) => {
  const x = normalizeForMatch(a);
  const y = normalizeForMatch(b);
  if (!x || !y) return false;
  if (x.includes(y) || y.includes(x)) return true;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  const k = Math.min(minShared, short.length);
  if (k < 4) return false;
  for (let i = 0; i + k <= short.length; i++) {
    if (long.includes(short.slice(i, i + k))) return true;
  }
  return false;
};

/** 对比本章用户高亮与 AI 识别的核心观点（只用已定位的核心观点） */
export const compareHighlights = (
  highlights: string[],
  marks: ChapterMarks | null
): HighlightComparison => {
  const ideas = (marks?.annotations || [])
    .filter((a) => a.kind === "idea" && a.verified)
    .map((a) => a.quote);
  const texts = highlights.map((h) => h.trim()).filter(Boolean);
  const matchedIdeas: string[] = [];
  const missedIdeas: string[] = [];
  ideas.forEach((idea) =>
    (texts.some((h) => overlaps(h, idea)) ? matchedIdeas : missedIdeas).push(
      idea
    )
  );
  return { matchedIdeas, missedIdeas, highlightCount: texts.length };
};
