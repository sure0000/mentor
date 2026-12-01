// AI 伴读 v3 K-A：知识优先通道的纯逻辑（无 DOM / 无 IPC，便于单测）。
// 模型认识的书，不再逐章读原文，而是凭模型对这本书的了解一次生成「书籍档案」：
// K1 书籍识别 + 熟悉度校验（探针关键词在本地原文中核对，不采信模型自述）；
// K2 书籍档案（全书导读与每章条目），其中 guide 与原文路径的 BookGuide 同构，现有组件直接复用。
// 设计见 docs/ai-reading/proactive-companion-design.md §4。
import type { BookIndex, IndexChapter } from "./indexText";
import {
  BOOK_GUIDE_VERSION,
  BookGuide,
  GuideConcept,
  GuideChapterEntry,
  analyzableChapters,
  entryForDoc,
} from "./bookGuide";
import { normalizeForMatch } from "./chapterPoints";
import { groupChapters } from "./chapterGroups";
import { PredictSeed, QuizItem, toPredictSeed, toQuizItems } from "./interactions";

export const BOOK_PROFILE_VERSION = 1;

export type BookGenre = "argument" | "narrative" | "textbook" | "reference" | "other";
export const BOOK_GENRES: BookGenre[] = ["argument", "narrative", "textbook", "reference", "other"];

/** familiar = 走知识模式；partial = 走知识模式但提示可能不准确；unfamiliar = 退回原文路径 */
export type Familiarity = "familiar" | "partial" | "unfamiliar";

/** 探针命中率阈值（初值，需用真书校准，见设计 §10） */
export const FAMILIAR_THRESHOLD = 0.6;
export const PARTIAL_THRESHOLD = 0.3;
/** 探针章节数与每章关键词数上限 */
const MAX_PROBES = 5;
const MAX_PROBE_TERMS = 5;
/** 规范化后短于此长度的关键词不计入（任何文本都可能包含） */
const MIN_TERM_CHARS = 2;
/** 英文关键词规范化后至少这么长才计入（「the」「and」这类词无区分度） */
const MIN_LATIN_TERM_CHARS = 4;

export interface ProbeResult {
  docIndex: number;
  terms: { term: string; hit: boolean }[];
}

export interface BookIdentity {
  recognized: boolean;
  /** 识别出的作品（书名 + 作者） */
  work: string;
  /** 版本 / 译本判断，不确定为空 */
  edition: string;
  genre: BookGenre;
  probes: ProbeResult[];
  /** 有效关键词的命中率（0–1）；没有有效关键词时为 0 */
  hitRate: number;
  familiarity: Familiarity;
}

export interface ProfileChapter {
  docIndex: number;
  /** 本章要回答的问题 */
  question: string;
  /** 本章核心观点（模型表述，非原文） */
  ideas: string[];
  /** 读者容易卡住的地方 */
  hardSpots: string[];
  /** 本章关键术语（用本书语言） */
  keyTerms: string[];
  /** v3 I-A：章末小测（旧档案没有） */
  quiz?: QuizItem[];
  /** v3 I-A：进章时的预测题（旧档案、前言附录等没有） */
  predict?: PredictSeed | null;
}

export interface BookContext {
  background: string;
  influences: string[];
  critiques: string[];
  related: string[];
}

export interface BookProfile {
  version: number;
  bookKey: string;
  /** 生成时索引的指纹（bookMd5 + 章节数），索引重建后章节切分可能变化 */
  indexHash: string;
  identity: BookIdentity;
  /** 与原文路径的 BookGuide 同构（source = "knowledge"），写入 guide.json 供现有组件使用 */
  guide: BookGuide;
  chapters: ProfileChapter[];
  context: BookContext;
  costUsd: number;
  durationMs: number;
  createdAt: number;
}

// ---------- 输入整理 ----------

/** 识别 / 档案里的一章：相邻同名文档合并（PDF 按页切分），docIndex 取第一页 */
export type ProfileInputChapter = Pick<IndexChapter, "docIndex" | "title" | "text">;

/**
 * 参与识别 / 档案的章节：有正文、提取无错误的文档，相邻同名的合并为一章。
 * 不合并时，一本按页切分的 849 页 PDF 会变成 849 个「章节」。
 */
export const profileChapters = (index: Pick<BookIndex, "chapters">): ProfileInputChapter[] => {
  const docs = analyzableChapters(index as BookIndex);
  const byDoc = new Map(docs.map((c) => [c.docIndex, c]));
  return groupChapters(docs).map((g) => ({
    docIndex: g.key,
    title: g.title,
    text: g.docIndexes.map((d) => byDoc.get(d)?.text || "").join("\n"),
  }));
};

/** 一次档案调用最多写的章节数；超出时分批（后续批次只写章节条目） */
export const PROFILE_BATCH_SIZE = 40;

export const indexFingerprint = (index: Pick<BookIndex, "bookMd5" | "chapters">) =>
  `${index.bookMd5}:${index.chapters.length}`;

const clip = (s: string, n: number) => {
  const t = (s || "").replace(/\s+/g, " ").trim();
  return t.length > n ? t.slice(0, n) + "…" : t;
};

const attr = (s: string) => s.replace(/"/g, "'");

// ---------- K1 书籍识别 ----------

export const BOOK_IDENTITY_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["recognized", "work", "edition", "genre", "probes"],
  properties: {
    recognized: { type: "boolean", description: "你是否了解这本书的具体内容（不只是听说过书名）" },
    work: { type: "string", description: "识别出的作品：书名（原名）+ 作者；不认识时留空" },
    edition: { type: "string", description: "版本或译本判断，例如「中译本」「修订版」；不确定留空" },
    genre: {
      type: "string",
      enum: BOOK_GENRES,
      description: "argument=论证型非虚构，narrative=小说 / 叙事，textbook=教材，reference=工具书，other=其他",
    },
    probes: {
      type: "array",
      maxItems: MAX_PROBES,
      description: "recognized 为 true 时必填：挑 3–5 个章节，写出凭你对本书的了解该章正文一定会出现的关键词",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "terms"],
        properties: {
          id: { type: "integer", description: "章节 id，必须是输入中给出的 id" },
          terms: {
            type: "array",
            maxItems: MAX_PROBE_TERMS,
            items: { type: "string" },
            description: "3–5 个关键词：人名、术语、专有说法，用本书正文的语言，不要用章节标题里已有的词",
          },
        },
      },
    },
  },
} as const;

export const buildBookIdentityPrompt = (params: {
  bookTitle: string;
  author: string;
  publisher: string;
  chapters: ProfileInputChapter[];
}) => {
  const first = params.chapters[0];
  return [
    `书名：《${params.bookTitle}》`,
    ...(params.author ? [`作者：${params.author}`] : []),
    ...(params.publisher ? [`出版社：${params.publisher}`] : []),
    "",
    "目录（章节 id 与标题）：",
    ...params.chapters.map((c) => `<chapter id="${c.docIndex}" title="${attr(clip(c.title, 60))}"/>`),
    "",
    first ? `正文开头：\n${clip(first.text, 500)}` : "",
    "",
    "请判断你是否了解这本书的具体内容，并按 Schema 输出。",
    "注意：探针关键词只能凭你对这本书内容的了解写，不要从上面的标题里抄；不了解就把 recognized 设为 false、probes 留空，不要猜。",
  ].join("\n");
};

const s = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const strList = (v: unknown, max: number) =>
  (Array.isArray(v) ? v : [])
    .map(s)
    .filter(Boolean)
    .slice(0, max);

/** 关键词是否有区分度：去掉标点空白后足够长；纯英文时要求更长 */
const isUsefulTerm = (term: string) => {
  const n = normalizeForMatch(term);
  if (n.length < MIN_TERM_CHARS) return false;
  if (/^[a-z0-9]+$/.test(n) && n.length < MIN_LATIN_TERM_CHARS) return false;
  return true;
};

export const judgeFamiliarity = (recognized: boolean, hitRate: number, usefulTerms: number): Familiarity => {
  if (!recognized || usefulTerms === 0) return "unfamiliar";
  if (hitRate >= FAMILIAR_THRESHOLD) return "familiar";
  if (hitRate >= PARTIAL_THRESHOLD) return "partial";
  return "unfamiliar";
};

/**
 * 整理识别结果并在本地原文中核对探针：
 * 只认输入里的章节 id；关键词出现在标题里的不计（模型可能照抄标题）；
 * 命中率 = 命中的有效关键词 / 全部有效关键词。
 */
export const toBookIdentity = (
  raw: unknown,
  chapters: ProfileInputChapter[]
): BookIdentity => {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const recognized = r.recognized === true;
  const genre = BOOK_GENRES.includes(r.genre as BookGenre) ? (r.genre as BookGenre) : "other";
  const byId = new Map(chapters.map((c) => [c.docIndex, c]));
  const seen = new Set<number>();
  const probes: ProbeResult[] = [];
  let useful = 0;
  let hits = 0;
  for (const item of Array.isArray(r.probes) ? r.probes : []) {
    if (probes.length >= MAX_PROBES) break;
    const o = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
    const id = Number(o.id);
    const chapter = byId.get(id);
    if (!chapter || seen.has(id)) continue;
    seen.add(id);
    const text = normalizeForMatch(chapter.text);
    const title = normalizeForMatch(chapter.title);
    const terms = strList(o.terms, MAX_PROBE_TERMS)
      .filter((term) => isUsefulTerm(term) && !title.includes(normalizeForMatch(term)))
      .map((term) => ({ term, hit: text.includes(normalizeForMatch(term)) }));
    useful += terms.length;
    hits += terms.filter((x) => x.hit).length;
    probes.push({ docIndex: id, terms });
  }
  const hitRate = useful ? hits / useful : 0;
  return {
    recognized,
    work: recognized ? s(r.work) : "",
    edition: recognized ? s(r.edition) : "",
    genre,
    probes,
    hitRate,
    familiarity: judgeFamiliarity(recognized, hitRate, useful),
  };
};

// ---------- K2 书籍档案 ----------

/** 每章开头发给模型的字数：用于把模型记忆对齐到本书的实际切分 */
const CHAPTER_HEAD_CHARS = 200;

export const BOOK_PROFILE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["mainline", "chapters", "concepts", "readingOrder", "context"],
  properties: {
    mainline: { type: "string", description: "全书主线，一段话（3–6 句）" },
    chapters: {
      type: "array",
      description: "按给出的章节顺序，每章一项",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "summary", "question", "ideas", "hardSpots", "keyTerms", "advice", "reason", "quiz", "predict"],
        properties: {
          id: { type: "integer", description: "章节编号，必须是输入中给出的 id" },
          summary: { type: "string", description: "这一章一句话讲了什么" },
          question: { type: "string", description: "这一章要回答的问题；前言、附录等没有明确问题时留空" },
          ideas: { type: "array", maxItems: 4, items: { type: "string" }, description: "本章核心观点，1–4 条" },
          hardSpots: {
            type: "array",
            maxItems: 3,
            items: { type: "string" },
            description: "读者容易卡住或误解的地方，0–3 条；没有就留空",
          },
          keyTerms: {
            type: "array",
            maxItems: 6,
            items: { type: "string" },
            description: "本章关键术语，用本书正文的语言，0–6 个",
          },
          advice: {
            type: "string",
            enum: ["", "core", "skim"],
            description: "core=核心必读，skim=可略读，无明确依据时留空",
          },
          reason: { type: "string", description: "给出 core/skim 的依据；advice 为空时留空" },
          quiz: {
            type: "array",
            maxItems: 3,
            description:
              "章末小测 0–3 题（单选或判断）：考本章核心观点和容易误解的地方，不考人名、数字、细节记忆；前言、附录等留空",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["stem", "options", "answer", "explain", "quote"],
              properties: {
                stem: { type: "string", description: "题干" },
                options: {
                  type: "array",
                  minItems: 2,
                  maxItems: 4,
                  items: { type: "string" },
                  description: "选项；判断题为两个选项（对 / 错）。干扰项要是读者真可能有的误解",
                },
                answer: { type: "integer", description: "正确选项的下标（从 0 开始）" },
                explain: { type: "string", description: "以补充视角解释为什么，1–2 句，不要用「你答错了」的语气" },
                quote: { type: "string", description: "本章原文中能支撑答案的一句短引（逐字）；记不准就留空" },
              },
            },
          },
          predict: {
            type: "object",
            additionalProperties: false,
            required: ["question", "options", "answer"],
            description:
              "进章前的预测题：本章要回答的问题，请读者先猜作者的答案。没有明确问题的章节三个字段都留空",
            properties: {
              question: { type: "string", description: "「本章要回答……，你觉得作者会怎么回答？」" },
              options: {
                type: "array",
                maxItems: 3,
                items: { type: "string" },
                description: "2–3 个读者可能的猜测，其中一个接近作者的观点，其余是合理但不同的看法",
              },
              answer: { type: "string", description: "作者在本章给出的回答，2–3 句" },
            },
          },
        },
      },
    },
    concepts: {
      type: "array",
      maxItems: 20,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["term", "explanation", "firstId"],
        properties: {
          term: { type: "string", description: "用本书正文的语言" },
          explanation: { type: "string", description: "按本书的用法，一句话" },
          firstId: { type: "integer", description: "该概念首次出现的章节 id" },
        },
      },
    },
    readingOrder: { type: "string", description: "建议的阅读顺序或略读策略；没有充分依据就留空字符串" },
    context: {
      type: "object",
      additionalProperties: false,
      required: ["background", "influences", "critiques", "related"],
      properties: {
        background: { type: "string", description: "写作背景与作者意图，2–4 句" },
        influences: { type: "array", maxItems: 5, items: { type: "string" }, description: "思想渊源" },
        critiques: { type: "array", maxItems: 5, items: { type: "string" }, description: "学界 / 评论界的主要批评与争议" },
        related: { type: "array", maxItems: 6, items: { type: "string" }, description: "相关书目：书名 + 作者，不确定存在的不要列" },
      },
    },
  },
} as const;

/** 章节多于 PROFILE_BATCH_SIZE 时，第 2 批起只写章节条目与新出现的概念 */
export const BOOK_PROFILE_BATCH_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["chapters", "concepts"],
  properties: {
    chapters: BOOK_PROFILE_SCHEMA.properties.chapters,
    concepts: BOOK_PROFILE_SCHEMA.properties.concepts,
  },
} as const;

/** 把章节按批切分（每批不超过 PROFILE_BATCH_SIZE，尽量均匀） */
export const splitProfileBatches = <T>(chapters: T[], size = PROFILE_BATCH_SIZE): T[][] => {
  if (chapters.length <= size) return [chapters];
  const parts = Math.ceil(chapters.length / size);
  const per = Math.ceil(chapters.length / parts);
  const out: T[][] = [];
  for (let i = 0; i < chapters.length; i += per) out.push(chapters.slice(i, i + per));
  return out;
};

export const buildBookProfilePrompt = (params: {
  bookTitle: string;
  author: string;
  identity: Pick<BookIdentity, "work" | "edition" | "genre" | "familiarity">;
  chapters: ProfileInputChapter[];
  languageLine: string;
  /** 分批时的位置；第 2 批起带上第 1 批写出的主线作为上下文 */
  batch?: { part: number; parts: number; total: number; mainline: string };
}) =>
  [
    `书名：《${params.bookTitle}》` + (params.author ? `，作者：${params.author}` : ""),
    params.identity.work ? `识别为：${params.identity.work}` : "",
    params.identity.edition ? `版本：${params.identity.edition}` : "",
    `类型：${params.identity.genre}`,
    "",
    params.batch
      ? `读者手中这一版共 ${params.batch.total} 个章节，分 ${params.batch.parts} 批处理，这是第 ${params.batch.part} 批（${params.chapters.length} 章）。` +
        (params.batch.mainline ? `\n全书主线（第 1 批已写）：${params.batch.mainline}` : "") +
        "\n下面给出本批每章的 id、标题、字数和开头，请按这些 id 逐章输出；concepts 只写本批章节中首次出现的概念："
      : `读者手中这一版共 ${params.chapters.length} 个章节，下面给出每章的 id、标题、字数和开头。章节切分以这里为准（可能与你记忆中的不同：前言、译序、拆分或合并的章节），请按这些 id 逐章输出：`,
    "",
    ...params.chapters.map(
      (c) =>
        `<chapter id="${c.docIndex}" title="${attr(clip(c.title, 60))}" chars="${c.text.length}">\n${clip(
          c.text,
          CHAPTER_HEAD_CHARS
        )}\n</chapter>`
    ),
    "",
    params.identity.familiarity === "partial"
      ? "你对这本书的了解可能不完整：没有把握的章节，summary 依据章节开头写，question / ideas / hardSpots 留空，不要编造。"
      : "",
    params.identity.genre === "narrative"
      ? "这是叙事类作品：每章的内容只写到该章为止的情节，不要透露后续章节的发展；mainline 只写开篇设定与核心冲突，不写结局。小测只考该章及之前的情节；预测题问本章情节走向，answer 只写本章发生了什么。"
      : "",
    params.identity.genre === "reference" ? "这是工具书：quiz 与 predict 一律留空。" : "",
    params.languageLine,
  ]
    .filter(Boolean)
    .join("\n");

/** 合并分批输出：主线、阅读建议、背景取第 1 批；章节与概念拼接（概念按名称去重） */
export const mergeProfileBatches = (raws: unknown[]): Record<string, unknown> => {
  const objs = raws.map((r) => (r && typeof r === "object" ? r : {}) as Record<string, unknown>);
  const list = (o: Record<string, unknown>, k: string) => (Array.isArray(o[k]) ? (o[k] as unknown[]) : []);
  const seenTerms = new Set<string>();
  const concepts = objs.flatMap((o) => list(o, "concepts")).filter((c) => {
    const term = normalizeForMatch(s((c as Record<string, unknown> | null)?.term));
    if (!term || seenTerms.has(term)) return false;
    seenTerms.add(term);
    return true;
  });
  return { ...(objs[0] || {}), chapters: objs.flatMap((o) => list(o, "chapters")), concepts };
};

/** 整理模型输出：只保留输入中存在的章节 id；漏掉的章节补空条目；未知 id 的概念首次出现记为 -1 */
export const toBookProfile = (
  raw: unknown,
  ctx: {
    index: Pick<BookIndex, "bookKey" | "bookMd5" | "chapters">;
    /** 带 text 时用于核对小测短引 */
    chapters: (Pick<IndexChapter, "docIndex" | "title"> & { text?: string })[];
    identity: BookIdentity;
    costUsd: number;
    durationMs: number;
  }
): BookProfile => {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const mainline = s(r.mainline);
  if (!mainline) throw new Error("empty-profile");
  const byId = new Map(ctx.chapters.map((c) => [c.docIndex, c]));
  const seen = new Set<number>();
  const entries: GuideChapterEntry[] = [];
  const profileChaptersOut: ProfileChapter[] = [];
  for (const item of Array.isArray(r.chapters) ? r.chapters : []) {
    const o = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
    const id = Number(o.id);
    const chapter = byId.get(id);
    if (!chapter || seen.has(id)) continue;
    seen.add(id);
    const advice = o.advice === "core" || o.advice === "skim" ? o.advice : "";
    entries.push({
      docIndex: id,
      title: chapter.title,
      summary: s(o.summary),
      advice,
      reason: advice ? s(o.reason) : "",
    });
    profileChaptersOut.push({
      docIndex: id,
      question: s(o.question),
      ideas: strList(o.ideas, 4),
      hardSpots: strList(o.hardSpots, 3),
      keyTerms: strList(o.keyTerms, 6),
      quiz: toQuizItems(o.quiz, chapter.text || ""),
      predict: toPredictSeed(o.predict),
    });
  }
  ctx.chapters.forEach((c) => {
    if (seen.has(c.docIndex)) return;
    entries.push({ docIndex: c.docIndex, title: c.title, summary: "", advice: "", reason: "" });
    profileChaptersOut.push({ docIndex: c.docIndex, question: "", ideas: [], hardSpots: [], keyTerms: [] });
  });
  entries.sort((a, b) => a.docIndex - b.docIndex);
  profileChaptersOut.sort((a, b) => a.docIndex - b.docIndex);
  const concepts: GuideConcept[] = (Array.isArray(r.concepts) ? r.concepts : [])
    .map((c) => (c && typeof c === "object" ? c : {}) as Record<string, unknown>)
    .map((c) => {
      const id = Number(c.firstId);
      return { term: s(c.term), explanation: s(c.explanation), firstDocIndex: byId.has(id) ? id : -1 };
    })
    .filter((c) => c.term)
    .slice(0, 20);
  const rc = (r.context && typeof r.context === "object" ? r.context : {}) as Record<string, unknown>;
  const createdAt = Date.now();
  const guide: BookGuide = {
    version: BOOK_GUIDE_VERSION,
    bookKey: ctx.index.bookKey,
    sourceHash: "",
    source: "knowledge",
    mainline,
    chapters: entries,
    concepts,
    readingOrder: s(r.readingOrder),
    costUsd: ctx.costUsd,
    durationMs: ctx.durationMs,
    createdAt,
  };
  return {
    version: BOOK_PROFILE_VERSION,
    bookKey: ctx.index.bookKey,
    indexHash: indexFingerprint(ctx.index),
    identity: ctx.identity,
    guide,
    chapters: profileChaptersOut,
    context: {
      background: s(rc.background),
      influences: strList(rc.influences, 5),
      critiques: strList(rc.critiques, 5),
      related: strList(rc.related, 6),
    },
    costUsd: ctx.costUsd,
    durationMs: ctx.durationMs,
    createdAt,
  };
};

export const isProfileValid = (
  p: Partial<BookProfile> | null | undefined,
  index: Pick<BookIndex, "bookKey" | "bookMd5" | "chapters">
): p is BookProfile =>
  !!p &&
  p.version === BOOK_PROFILE_VERSION &&
  p.bookKey === index.bookKey &&
  p.indexHash === indexFingerprint(index) &&
  !!p.guide &&
  Array.isArray(p.chapters);

/**
 * 知识模式下本章要回答的问题（供预读卡 / 本章标签在没有原文要点时使用）。
 * 原文路径生成过本章要点时，调用方应优先用要点里的问题。
 */
export const profileChapterOf = (profile: BookProfile | null, docIndex: number) =>
  entryForDoc(profile?.chapters, docIndex, true);

// ---------- 花费预估 ----------

/** 粗估：识别 1 次短调用 + 档案 1 次调用（输入随章节数线性增长） */
export const estimateProfileCost = (chapterCount: number) => {
  const inputK = (chapterCount * (CHAPTER_HEAD_CHARS + 60)) / 1000;
  // 每章约 0.25k 条目 + 0.2k 小测与预测（v3 I-A）
  const outputK = chapterCount * 0.45 + 1.5;
  return {
    calls: 2,
    chars: Math.round(inputK * 1000),
    costLow: 0.001 + inputK * 0.0001 + outputK * 0.0005,
    costHigh: 0.01 + inputK * 0.004 + outputK * 0.015,
  };
};

// ---------- 问答 / 没看懂的背景（v3 K-B） ----------

const MAX_BACKGROUND_CONCEPTS = 8;

/**
 * 知识模式下给全书问答与「没看懂」的背景：全书主线、本章要点、前文概念。
 * 这是模型对本书的了解（不是原文），提示词中单独成块，回答引用时按书外补充处理。
 */
export const buildProfileBackground = (params: {
  guide: Pick<BookGuide, "mainline" | "concepts" | "chapters" | "source"> | null;
  chapter: ProfileChapter | null;
  /** 本章第一页的 docIndex（知识导读按章） */
  chapterStart: number;
}) => {
  const { guide, chapter } = params;
  if (!guide) return "";
  const concepts = guide.concepts
    .filter((c) => c.firstDocIndex >= 0 && c.firstDocIndex < params.chapterStart)
    .slice(0, MAX_BACKGROUND_CONCEPTS);
  const titleOf = (docIndex: number) => guide.chapters.find((c) => c.docIndex === docIndex)?.title || "";
  return [
    guide.mainline ? `全书主线：${guide.mainline}` : "",
    chapter?.question ? `本章要回答：${chapter.question}` : "",
    chapter?.ideas.length ? `本章核心观点：${chapter.ideas.join("；")}` : "",
    chapter?.hardSpots.length ? `本章读者容易卡住的地方：${chapter.hardSpots.join("；")}` : "",
    concepts.length
      ? "前文已出现的概念：\n" +
        concepts.map((c) => `- ${c.term}（首次出现：${titleOf(c.firstDocIndex)}）：${c.explanation}`).join("\n")
      : "",
  ]
    .filter(Boolean)
    .join("\n");
};

/**
 * 「回到前文」时，选中文字可能依赖的前文概念：选中文字里出现的（优先），
 * 其次本章关键术语中属于前文概念的。用于补充检索词与提示。
 */
export const dependentConcepts = <T extends Pick<GuideConcept, "term" | "firstDocIndex">>(
  concepts: T[],
  chapterStart: number,
  selection: string,
  keyTerms: string[] = []
): T[] => {
  const earlier = concepts.filter((c) => c.firstDocIndex >= 0 && c.firstDocIndex < chapterStart);
  const sel = normalizeForMatch(selection);
  const inSelection = earlier.filter((c) => {
    const t = normalizeForMatch(c.term);
    return t.length >= 2 && sel.includes(t);
  });
  if (inSelection.length) return inSelection.slice(0, 4);
  const keys = new Set(keyTerms.map(normalizeForMatch));
  return earlier.filter((c) => keys.has(normalizeForMatch(c.term))).slice(0, 4);
};
