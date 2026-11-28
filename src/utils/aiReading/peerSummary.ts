// AI 伴读 v2 阶段 E1：读者视角摘要（F12）的纯逻辑。无 DOM / 无 IPC，便于单测。
// 把豆瓣短评与书评归纳为：共识收获 / 常见难点 / 主要争议 / 常见误读，每条附代表性原评论。
// 设计见 docs/ai-reading/deep-reading-design.md §3.5。
import type { PeerComment, PeerReview } from "../request/doubanPeers";
import type { DoubanBook } from "../request/douban";
import type { BookGuide } from "./bookGuide";
import { normalizeForMatch } from "./chapterPoints";

export const PEER_SUMMARY_VERSION = 1;

export type PeerCategory =
  "gains" | "difficulties" | "controversies" | "misreadings";
export const PEER_CATEGORIES: PeerCategory[] = [
  "gains",
  "difficulties",
  "controversies",
  "misreadings",
];

export interface PeerPoint {
  point: string;
  /** 代表性原评论（逐字摘自输入，已核对） */
  examples: string[];
  /** 相关章节（docIndex，均存在于导读中）；评论未指向具体章节时为空 */
  docIndexes: number[];
}

/** 用户确认的豆瓣条目 */
export interface PeerSource {
  subjectId: string;
  title: string;
  abstract: string;
  confirmedAt: number;
}

export interface PeerSummary {
  version: number;
  bookKey: string;
  source: PeerSource;
  gains: PeerPoint[];
  difficulties: PeerPoint[];
  controversies: PeerPoint[];
  misreadings: PeerPoint[];
  /** 一句话：读者整体怎么看 */
  overall: string;
  commentCount: number;
  reviewCount: number;
  durationMs: number;
  createdAt: number;
}

// ---------- 豆瓣条目匹配 ----------

const normTitle = (s: string) =>
  normalizeForMatch(
    s.replace(/[（(【[].*?[）)】\]]/g, "").replace(/[:：].*$/, "")
  );

/**
 * 为本书的豆瓣搜索结果排序：书名相同 > 包含；作者出现在摘要里加分；评价人数多的靠前。
 * 只给候选排序，最终由用户确认（版本 / 译本无法可靠自动判断）。
 */
export const rankDoubanCandidates = (
  book: { name: string; author: string },
  candidates: DoubanBook[]
): DoubanBook[] => {
  const title = normTitle(book.name);
  const authors = (book.author || "")
    .split(/[,，、;；&/]| and /)
    .map((a) => normalizeForMatch(a))
    .filter((a) => a.length >= 2);
  const score = (c: DoubanBook) => {
    const t = normTitle(c.title);
    let s = 0;
    if (t && title) {
      if (t === title) s += 100;
      else if (t.includes(title) || title.includes(t)) s += 40;
    }
    const abs = normalizeForMatch(c.abstract);
    if (authors.some((a) => abs.includes(a))) s += 30;
    s += Math.min(20, Math.log10(1 + c.votes) * 5);
    return s;
  };
  return candidates
    .map((c, i) => ({ c, i, s: score(c) }))
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map((x) => x.c);
};

// ---------- 归纳 ----------

/** 交给模型的评论总字数上限（控制花费） */
export const PEER_INPUT_BUDGET = 24000;
const COMMENT_MAX = 300;

/** 把评论编号后拼进提示词，按「有用」数从高到低，控制总长度 */
export const formatPeerInput = (
  comments: PeerComment[],
  reviews: PeerReview[],
  budget = PEER_INPUT_BUDGET
): { text: string; used: { comments: number; reviews: number } } => {
  const stars = (n: number) => (n ? `${n}星` : "未评分");
  const lines: string[] = [];
  let used = 0;
  let nr = 0;
  let nc = 0;
  // 书评信息量大，先放；每篇限长，给短评留出空间
  const reviewBudget = Math.floor(budget * 0.6);
  for (const r of [...reviews].sort((a, b) => b.votes - a.votes)) {
    const body = `[R${nr + 1}] 《${r.title}》（${stars(r.stars)}，${r.votes} 人觉得有用）\n${r.text.slice(0, 2000)}`;
    if (used + body.length > reviewBudget) break;
    lines.push(body);
    used += body.length;
    nr++;
  }
  for (const c of [...comments].sort((a, b) => b.votes - a.votes)) {
    const body = `[C${nc + 1}]（${stars(c.stars)}，${c.votes}）${c.text.slice(0, COMMENT_MAX)}`;
    if (used + body.length > budget) break;
    lines.push(body);
    used += body.length;
    nc++;
  }
  return { text: lines.join("\n\n"), used: { comments: nc, reviews: nr } };
};

const pointArray = (description: string) =>
  ({
    type: "array",
    maxItems: 5,
    description,
    items: {
      type: "object",
      additionalProperties: false,
      required: ["point", "examples", "chapterIds"],
      properties: {
        point: { type: "string", description: "归纳出的一条观点，一两句话" },
        examples: {
          type: "array",
          maxItems: 2,
          items: { type: "string" },
          description:
            "1–2 句代表性原评论，从输入中逐字摘录（每句 10–80 字），不得改写",
        },
        chapterIds: {
          type: "array",
          items: { type: "integer" },
          description:
            "评论明确指向的章节 id（必须是输入中给出的）；没有就留空",
        },
      },
    },
  }) as const;

export const PEER_SUMMARY_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [
    "overall",
    "gains",
    "difficulties",
    "controversies",
    "misreadings",
  ],
  properties: {
    overall: { type: "string", description: "一句话：读者整体怎么看这本书" },
    gains: pointArray("共识收获：多位读者认为最有价值的观点、章节或启发"),
    difficulties: pointArray(
      "常见难点：读者反映读不懂、读不下去、需要反复读的地方"
    ),
    controversies: pointArray(
      "主要争议：读者对论证、证据、观点、翻译或写法的批评与分歧"
    ),
    misreadings: pointArray(
      "常见误读：评论中出现的、与书中实际观点不符的理解；不确定时不要列"
    ),
  },
} as const;

export const buildPeerSummaryPrompt = (params: {
  bookTitle: string;
  guide: BookGuide | null;
  peerInput: string;
  languageLine?: string;
}) =>
  [
    `书名：《${params.bookTitle}》`,
    params.guide
      ? "本书章节（id、标题、一句话内容），用于把评论对应到章节：\n" +
        params.guide.chapters
          .map(
            (c) =>
              `<chapter id="${c.docIndex}" title="${c.title.replace(/"/g, "'")}">${c.summary}</chapter>`
          )
          .join("\n")
      : "（没有章节信息，chapterIds 一律留空。）",
    params.guide ? `本书主线（用于判断误读）：${params.guide.mainline}` : "",
    "",
    "以下是豆瓣读者的书评 [R…] 与短评 [C…]：",
    "<reviews>",
    params.peerInput,
    "</reviews>",
    "",
    "请按 Schema 输出。examples 必须逐字摘自上面的评论。",
    params.languageLine || "",
  ]
    .filter((l) => l !== "")
    .join("\n");

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/** 例句必须能在原评论中找到（规范化后包含），防止模型编造「读者说」 */
const verifyExample = (example: string, normalizedCorpus: string) => {
  const e = normalizeForMatch(example.replace(/^[“"「]|[”"」]$/g, ""));
  return e.length >= 6 && normalizedCorpus.includes(e);
};

const toPoints = (
  raw: unknown,
  corpus: string,
  validIds: Set<number>
): PeerPoint[] =>
  (Array.isArray(raw) ? raw : [])
    .map((x) =>
      x && typeof x === "object" ? (x as Record<string, unknown>) : {}
    )
    .map((x) => ({
      point: str(x.point),
      examples: (Array.isArray(x.examples) ? x.examples : [])
        .map(str)
        .map((e) => e.replace(/^[“"「]|[”"」]$/g, ""))
        .filter((e) => verifyExample(e, corpus))
        .slice(0, 2),
      docIndexes: Array.from(
        new Set(
          (Array.isArray(x.chapterIds) ? x.chapterIds : [])
            .map(Number)
            .filter((n) => validIds.has(n))
        )
      ).sort((a, b) => a - b),
    }))
    .filter((p) => p.point)
    .slice(0, 5);

export const toPeerSummary = (
  raw: unknown,
  ctx: {
    bookKey: string;
    source: PeerSource;
    guide: BookGuide | null;
    comments: PeerComment[];
    reviews: PeerReview[];
    durationMs: number;
  }
): PeerSummary => {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<
    string,
    unknown
  >;
  const corpus = normalizeForMatch(
    [
      ...ctx.comments.map((c) => c.text),
      ...ctx.reviews.map((x) => x.title + " " + x.text),
    ].join("\n")
  );
  const valid = new Set((ctx.guide?.chapters || []).map((c) => c.docIndex));
  const out = {
    gains: toPoints(r.gains, corpus, valid),
    difficulties: toPoints(r.difficulties, corpus, valid),
    controversies: toPoints(r.controversies, corpus, valid),
    misreadings: toPoints(r.misreadings, corpus, valid),
  };
  const overall = str(r.overall);
  if (!overall && PEER_CATEGORIES.every((k) => out[k].length === 0))
    throw new Error("empty-peer-summary");
  return {
    version: PEER_SUMMARY_VERSION,
    bookKey: ctx.bookKey,
    source: ctx.source,
    ...out,
    overall,
    commentCount: ctx.comments.length,
    reviewCount: ctx.reviews.length,
    durationMs: ctx.durationMs,
    createdAt: Date.now(),
  };
};

export const isPeerSummaryValid = (
  s: Partial<PeerSummary> | null | undefined,
  bookKey: string
): s is PeerSummary =>
  !!s &&
  s.version === PEER_SUMMARY_VERSION &&
  s.bookKey === bookKey &&
  !!s.source?.subjectId &&
  PEER_CATEGORIES.every((k) => Array.isArray(s[k]));

/** 某章相关的读者观点（E3：接入难点标注、预读卡、没看懂、章节伴读） */
export const peerPointsForChapter = (
  summary: PeerSummary | null,
  docIndex: number,
  category: PeerCategory
) => (summary?.[category] || []).filter((p) => p.docIndexes.includes(docIndex));

/** 某章相关的读者难点 */
export const difficultiesForChapter = (
  summary: PeerSummary | null,
  docIndex: number
) => peerPointsForChapter(summary, docIndex, "difficulties");

/**
 * 交给伴读标注（readingMarks）的提示：本章读者反映的难点与常见误读。
 * 只作为「哪里可能难」的线索，标注仍须以原文为准；没有相关内容时为空字符串。
 */
export const peerHintForMarks = (
  summary: PeerSummary | null,
  docIndex: number
) => {
  const difficulties = peerPointsForChapter(summary, docIndex, "difficulties");
  const misreadings = peerPointsForChapter(summary, docIndex, "misreadings");
  if (!difficulties.length && !misreadings.length) return "";
  return [
    "豆瓣读者对本章的反馈（仅供判断哪里可能难懂；标注与注脚仍须以原文为准，不要引用这些评论）：",
    ...difficulties.map((p) => `- 读者觉得难：${p.point}`),
    ...misreadings.map((p) => `- 读者常见误读：${p.point}`),
  ].join("\n");
};
