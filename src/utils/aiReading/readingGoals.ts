// AI 伴读 v2 阶段 A：阅读目标、引导问题、章节预读卡、概念演变的纯逻辑。无 DOM / 无 IPC，便于单测。
// 设计见 docs/ai-reading/deep-reading-design.md §3.1（F1 / F2 / F6）。
import { BookGuide, guideEntryFor } from "./bookGuide";
import type { ChapterPoints } from "./chapterPoints";
import type { ChapterMarks } from "./readingMarks";
import { normalizeForMatch } from "./chapterPoints";

export const READING_GOALS_VERSION = 1;

/** overview = 快速了解；master = 深入掌握；solve = 解决具体问题 */
export type ReadingPurpose = "overview" | "master" | "solve";
export const READING_PURPOSES: ReadingPurpose[] = [
  "overview",
  "master",
  "solve",
];

export interface GuidingQuestion {
  id: string;
  text: string;
  /** 回答该问题主要依靠的章节（docIndex，均存在于导读中） */
  docIndexes: number[];
}

/** 按阅读目标重新评估后的章节建议；无依据时 advice 为空 */
export interface GoalChapterAdvice {
  docIndex: number;
  advice: "" | "core" | "skim";
  reason: string;
}

export interface ReadingGoals {
  version: number;
  bookKey: string;
  purpose: ReadingPurpose;
  userQuestion: string;
  questions: GuidingQuestion[];
  chapterAdvice: GoalChapterAdvice[];
  /** 生成时所依据的导读（createdAt），导读重新生成后提示更新 */
  guideCreatedAt: number;
  durationMs: number;
  createdAt: number;
}

const PURPOSE_TEXT: Record<ReadingPurpose, string> = {
  overview: "快速了解：只想掌握全书主线和最重要的结论，愿意略过案例与细节",
  master: "深入掌握：希望真正理解核心概念和论证，能复述、能应用",
  solve: "解决具体问题：带着一个具体问题来读，只关心与之相关的部分",
};

export const READING_GOALS_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["questions", "chapters"],
  properties: {
    questions: {
      type: "array",
      minItems: 3,
      maxItems: 5,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["question", "chapterIds"],
        properties: {
          question: {
            type: "string",
            description: "引导问题，一句话，读者读完相关章节后应能回答",
          },
          chapterIds: {
            type: "array",
            items: { type: "integer" },
            description:
              "回答该问题主要依靠的章节 id（必须是输入中给出的 id），1–4 个",
          },
        },
      },
    },
    chapters: {
      type: "array",
      description: "按读者目标重新评估的章节建议；只列出有明确建议的章节",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "advice", "reason"],
        properties: {
          id: { type: "integer" },
          advice: { type: "string", enum: ["core", "skim"] },
          reason: {
            type: "string",
            description: "结合读者目标给出的依据，一句话",
          },
        },
      },
    },
  },
} as const;

/** 生成引导问题的用户提示词（系统提示词见 prompts.ts 的 readingGoals） */
export const buildReadingGoalsPrompt = (
  bookTitle: string,
  guide: BookGuide,
  purpose: ReadingPurpose,
  userQuestion: string,
  languageLine = ""
) =>
  [
    `书名：《${bookTitle}》`,
    "",
    `读者的阅读目标：${PURPOSE_TEXT[purpose]}`,
    userQuestion.trim()
      ? `读者自己的问题：${userQuestion.trim()}`
      : "读者没有写具体问题。",
    "",
    `全书主线：${guide.mainline}`,
    "",
    "章节（id、标题、一句话内容、原导读建议）：",
    ...guide.chapters.map(
      (c) =>
        `<chapter id="${c.docIndex}" title="${c.title.replace(/"/g, "'")}">${c.summary}` +
        (c.advice
          ? `（原建议：${c.advice === "core" ? "核心必读" : "可略读"}）`
          : "") +
        "</chapter>"
    ),
    guide.concepts.length
      ? "\n核心概念：" +
        guide.concepts.map((c) => `${c.term}（${c.explanation}）`).join("；")
      : "",
    "",
    "请按 Schema 输出。所有文字使用同一种语言，以下面的语言要求为准。",
    languageLine,
  ]
    .filter((l) => l !== "")
    .join("\n");

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/** 整理模型输出：只保留导读中存在的章节 id；没有有效问题时抛错 */
export const toReadingGoals = (
  raw: unknown,
  ctx: {
    bookKey: string;
    guide: BookGuide;
    purpose: ReadingPurpose;
    userQuestion: string;
    durationMs: number;
  }
): ReadingGoals => {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<
    string,
    unknown
  >;
  const valid = new Set(ctx.guide.chapters.map((c) => c.docIndex));
  const questions: GuidingQuestion[] = [];
  for (const item of Array.isArray(r.questions) ? r.questions : []) {
    const o = (item && typeof item === "object" ? item : {}) as Record<
      string,
      unknown
    >;
    const text = str(o.question);
    if (!text) continue;
    const ids = (Array.isArray(o.chapterIds) ? o.chapterIds : [])
      .map((x) => Number(x))
      .filter((x) => valid.has(x));
    questions.push({
      id: `q${questions.length + 1}`,
      text,
      docIndexes: Array.from(new Set(ids)).sort((a, b) => a - b),
    });
    if (questions.length >= 5) break;
  }
  if (questions.length === 0) throw new Error("empty-goals");
  const seen = new Set<number>();
  const chapterAdvice: GoalChapterAdvice[] = [];
  for (const item of Array.isArray(r.chapters) ? r.chapters : []) {
    const o = (item && typeof item === "object" ? item : {}) as Record<
      string,
      unknown
    >;
    const id = Number(o.id);
    if (!valid.has(id) || seen.has(id)) continue;
    const advice = o.advice === "core" || o.advice === "skim" ? o.advice : "";
    if (!advice) continue;
    seen.add(id);
    chapterAdvice.push({ docIndex: id, advice, reason: str(o.reason) });
  }
  chapterAdvice.sort((a, b) => a.docIndex - b.docIndex);
  return {
    version: READING_GOALS_VERSION,
    bookKey: ctx.bookKey,
    purpose: ctx.purpose,
    userQuestion: ctx.userQuestion.trim(),
    questions,
    chapterAdvice,
    guideCreatedAt: ctx.guide.createdAt,
    durationMs: ctx.durationMs,
    createdAt: Date.now(),
  };
};

export const isGoalsValid = (
  g: Partial<ReadingGoals> | null | undefined,
  bookKey: string
): g is ReadingGoals =>
  !!g &&
  g.version === READING_GOALS_VERSION &&
  g.bookKey === bookKey &&
  Array.isArray(g.questions) &&
  Array.isArray(g.chapterAdvice);

/** 某章的建议：阅读目标的建议优先，其次是原导读 */
export const effectiveAdvice = (
  docIndex: number,
  guide: BookGuide | null,
  goals: ReadingGoals | null
): { advice: "" | "core" | "skim"; reason: string; fromGoal: boolean } => {
  // 知识导读按章生成：先把文档（如 PDF 的某一页）映射到它所属的导读条目
  const c = guideEntryFor(guide, docIndex);
  const key = c?.docIndex ?? docIndex;
  const g = goals?.chapterAdvice.find((x) => x.docIndex === key);
  if (g) return { advice: g.advice, reason: g.reason, fromGoal: true };
  return { advice: c?.advice || "", reason: c?.reason || "", fromGoal: false };
};

// ---------- F2 章节预读卡 ----------

export interface PrerequisiteConcept {
  term: string;
  explanation: string;
  firstDocIndex: number;
}

export interface ChapterPreview {
  docIndex: number;
  /** 本章要回答的问题；来自本章要点，其次书籍档案，没有则用导读的一句话 */
  question: string;
  advice: "" | "core" | "skim";
  adviceReason: string;
  /** 本章用到、但在前文首次出现的核心概念 */
  prerequisites: PrerequisiteConcept[];
  /** 与本章相关的引导问题 */
  questions: GuidingQuestion[];
  /** E3：豆瓣读者反映本章难懂的地方（提前提醒，不含剧透性质的争议与误读） */
  peerDifficulties: string[];
  /** v3 K-A：书籍档案里本章容易卡住的地方（据模型了解） */
  hardSpots: string[];
}

const MAX_PREREQUISITES = 4;
const MAX_HARD_SPOTS = 2;
const MAX_PEER_DIFFICULTIES = 2;

/** 章节文本中是否出现某个术语（规范化后匹配，忽略大小写与标点） */
export const textMentions = (normalizedText: string, term: string) => {
  const t = normalizeForMatch(term);
  return t.length >= 2 && normalizedText.includes(t);
};

/**
 * 组装章节预读卡。没有任何可展示内容时返回 null（不打扰读者）。
 * 只使用已有缓存：导读、本章要点、阅读目标，不调用 AI。
 */
export const buildChapterPreview = (params: {
  docIndex: number;
  chapterText: string;
  guide: BookGuide | null;
  points: ChapterPoints | null;
  goals: ReadingGoals | null;
  /** 本章相关的读者难点（peerSummary.difficultiesForChapter 的 point） */
  peerDifficulties?: string[];
  /** 知识模式：书籍档案里本章要回答的问题（没有原文要点时使用）与容易卡住的地方 */
  profileQuestion?: string;
  profileHardSpots?: string[];
}): ChapterPreview | null => {
  const { docIndex, chapterText, guide, points, goals } = params;
  const peerDifficulties = (params.peerDifficulties || []).slice(
    0,
    MAX_PEER_DIFFICULTIES
  );
  const entry = guideEntryFor(guide, docIndex);
  const question = points?.question || params.profileQuestion || entry?.summary || "";
  const { advice, reason } = effectiveAdvice(docIndex, guide, goals);
  const normalized = normalizeForMatch(chapterText);
  const prerequisites = (guide?.concepts || [])
    .filter(
      (c) =>
        c.firstDocIndex >= 0 &&
        c.firstDocIndex < docIndex &&
        textMentions(normalized, c.term)
    )
    .slice(0, MAX_PREREQUISITES)
    .map((c) => ({
      term: c.term,
      explanation: c.explanation,
      firstDocIndex: c.firstDocIndex,
    }));
  const hardSpots = (params.profileHardSpots || []).slice(0, MAX_HARD_SPOTS);
  const chapterKey = entry?.docIndex ?? docIndex;
  const questions = (goals?.questions || []).filter((q) =>
    q.docIndexes.includes(chapterKey)
  );
  if (
    !question &&
    !advice &&
    prerequisites.length === 0 &&
    questions.length === 0 &&
    peerDifficulties.length === 0 &&
    hardSpots.length === 0
  )
    return null;
  return {
    docIndex,
    question,
    advice,
    adviceReason: reason,
    prerequisites,
    questions,
    peerDifficulties,
    hardSpots,
  };
};

// ---------- F6 概念演变 ----------

export interface ConceptUsage {
  docIndex: number;
  chapterTitle: string;
  /** 该章对这个概念的解释（本章要点的概念解释或术语注脚） */
  explanation: string;
  source: "points" | "marks";
}

/**
 * 汇总一个概念在各章的解释，按章节顺序排列，同一章只保留一条（优先本章要点）。
 * 只使用已有缓存，不调用 AI。
 */
export const collectConceptUsages = (
  term: string,
  chapters: {
    docIndex: number;
    title: string;
    points: ChapterPoints | null;
    marks: ChapterMarks | null;
  }[]
): ConceptUsage[] => {
  const key = normalizeForMatch(term);
  if (!key) return [];
  const out: ConceptUsage[] = [];
  for (const ch of chapters) {
    const fromPoints = ch.points?.concepts.find(
      (c) => normalizeForMatch(c.term) === key
    );
    if (fromPoints?.explanation) {
      out.push({
        docIndex: ch.docIndex,
        chapterTitle: ch.title,
        explanation: fromPoints.explanation,
        source: "points",
      });
      continue;
    }
    const fromMarks = ch.marks?.annotations.find(
      (a) => a.kind === "term" && normalizeForMatch(a.quote) === key
    );
    if (fromMarks?.footnote) {
      out.push({
        docIndex: ch.docIndex,
        chapterTitle: ch.title,
        explanation: fromMarks.footnote,
        source: "marks",
      });
    }
  }
  return out.sort((a, b) => a.docIndex - b.docIndex);
};
