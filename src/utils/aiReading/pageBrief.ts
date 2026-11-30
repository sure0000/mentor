// AI 伴读 v3 K-B：按页伴读（page brief）的纯逻辑（无 DOM / 无 IPC，便于单测）。
// 只把「当前可见页」的段落发给模型，配合书籍档案作为背景，得到这一页的位置说明与页边注；
// 原文由程序在本页段落中核对，未定位的丢弃（页边注不能挂在不存在的位置上）。
// 设计见 docs/ai-reading/proactive-companion-design.md §4 K3。
import { hashText, normalizeForMatch } from "./chapterPoints";
import type { Annotation, AnnotationKind } from "./readingMarks";
import type { ProfileChapter } from "./bookProfile";
import type { GuideConcept } from "./bookGuide";

export const PAGE_BRIEF_VERSION = 1;

/** 页边注的类型：在章节标注的三类之外，增加 callback（回指前文概念） */
export type PageMarkKind = AnnotationKind | "callback";
export const PAGE_MARK_KINDS: PageMarkKind[] = ["idea", "hard", "term", "callback"];

const MAX_PER_KIND: Record<PageMarkKind, number> = { idea: 3, hard: 2, term: 5, callback: 3 };
/** 一屏最多发送的字数：双页排版一屏约 6–7 千字（实测《物种起源》约 6,700），按双页取 */
export const MAX_PAGE_CHARS = 7000;
/** 可见文字少于此字数的页（插图页、章节标题页）不生成 */
export const MIN_PAGE_CHARS = 120;
/** 一章缓存的页数上限，超出时丢弃最早生成的 */
const MAX_PAGES_PER_CHAPTER = 60;

export interface PageMark extends Omit<Annotation, "kind"> {
  kind: PageMarkKind;
  /** callback：所指前文概念首次出现的章节；无法确定时为 -1 */
  callbackDocIndex?: number;
}

export interface PageBrief {
  version: number;
  /** 页文本指纹：同一页（相同可见文字）复用 */
  key: string;
  docIndex: number;
  /** 这一页在本章 / 全书论证中的位置，一句话 */
  role: string;
  /** 本页是否为可略读的案例、铺垫、枝节 */
  skimmable: boolean;
  marks: PageMark[];
  createdAt: number;
}

export interface ChapterPageBriefs {
  version: number;
  docIndex: number;
  pages: PageBrief[];
}

/** 页面段落：规范化后去重、去过短的（页眉页脚、页码），总长不超过 MAX_PAGE_CHARS */
/** 过长的段（PDF 整页无换行）按句子切成约 400 字，便于模型按段编号 */
const PAGE_PARA_TARGET = 400;
const splitLong = (p: string): string[] => {
  if (p.length <= PAGE_PARA_TARGET * 2) return [p];
  const out: string[] = [];
  let buf = "";
  for (const s of p.split(/(?<=[。！？!?.;；])\s+/)) {
    if (buf && buf.length + s.length > PAGE_PARA_TARGET) {
      out.push(buf);
      buf = "";
    }
    buf += (buf ? " " : "") + s;
  }
  if (buf) out.push(buf);
  return out;
};

export const preparePageParagraphs = (raw: string[]): string[] => {
  const out: string[] = [];
  const seen = new Set<string>();
  let used = 0;
  for (const line of raw.flatMap((l) => splitLong((l || "").replace(/\s+/g, " ").trim()))) {
    const p = (line || "").replace(/\s+/g, " ").trim();
    const n = normalizeForMatch(p);
    if (n.length < 4 || seen.has(n)) continue;
    if (out.length && used + p.length > MAX_PAGE_CHARS) break;
    seen.add(n);
    out.push(p.length > MAX_PAGE_CHARS ? p.slice(0, MAX_PAGE_CHARS) : p);
    used += p.length;
  }
  return out;
};

export const pageKey = (docIndex: number, paragraphs: string[]) =>
  `${docIndex}:${hashText(normalizeForMatch(paragraphs.join("")))}`;

export const pageChars = (paragraphs: string[]) => paragraphs.reduce((n, p) => n + p.length, 0);

export const PAGE_BRIEF_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["role", "skimmable", "marks"],
  properties: {
    role: {
      type: "string",
      description: "这一页在本章论证（或情节）中的位置与作用，一句话，具体到这一页在讲什么",
    },
    skimmable: { type: "boolean", description: "这一页是否主要是案例、铺垫、枝节，读者可以略读" },
    marks: {
      type: "array",
      maxItems: 10,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["kind", "para", "quote", "footnote", "concept"],
        properties: {
          kind: {
            type: "string",
            enum: PAGE_MARK_KINDS,
            description:
              "idea = 核心观点，hard = 难点，term = 术语，callback = 这里用到了前文定义的概念",
          },
          para: { type: "integer", description: "原文所在段落编号" },
          quote: {
            type: "string",
            description:
              "从该段落中逐字复制：术语与 callback 只写词语本身；核心观点与难点写一句原文（10–80 字）。不得改写、拼接或省略",
          },
          footnote: { type: "string", description: "页边注：帮助读者理解的解释" },
          concept: {
            type: "string",
            description: "callback 所指的前文概念，必须是给出的前文概念之一；其他类型留空",
          },
        },
      },
    },
  },
} as const;

export const buildPageBriefPrompt = (params: {
  bookTitle: string;
  chapterTitle: string;
  mainline: string;
  chapter: ProfileChapter | null;
  /** 前文已出现的核心概念（首次出现章节早于本章） */
  earlierConcepts: Pick<GuideConcept, "term" | "explanation">[];
  paragraphs: string[];
  languageLine: string;
}) => {
  const c = params.chapter;
  return [
    `书名：《${params.bookTitle}》`,
    params.mainline ? `全书主线：${params.mainline}` : "",
    `本章：${params.chapterTitle}`,
    c?.question ? `本章要回答：${c.question}` : "",
    c?.ideas.length ? `本章核心观点：${c.ideas.join("；")}` : "",
    c?.hardSpots.length ? `本章读者容易卡住的地方：${c.hardSpots.join("；")}` : "",
    params.earlierConcepts.length
      ? "前文概念（callback 只能指向这些）：\n" +
        params.earlierConcepts.map((x) => `- ${x.term}：${x.explanation}`).join("\n")
      : "（没有需要回指的前文概念，不要输出 callback。）",
    "",
    `读者当前这一页共 ${params.paragraphs.length} 段：`,
    "<page>",
    params.paragraphs.map((p, i) => `[${i + 1}] ${p}`).join("\n"),
    "</page>",
    "",
    "请给出：role（这一页的位置与作用）、skimmable、marks（这一页的页边注，quote 保持原文语言）。",
    params.languageLine,
  ]
    .filter(Boolean)
    .join("\n");
};

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const int = (v: unknown) => {
  const n = typeof v === "number" ? v : parseInt(String(v));
  return Number.isFinite(n) ? Math.round(n) : NaN;
};
const isKind = (v: unknown): v is PageMarkKind => PAGE_MARK_KINDS.includes(v as PageMarkKind);

/**
 * 整理并核对页边注：quote 必须出现在本页段落中（先查模型给的段落，再查全页），
 * 未定位的直接丢弃；callback 必须指向给出的前文概念；去重、按类型限量、按原文位置排序。
 */
export const toPageBrief = (
  raw: unknown,
  ctx: {
    docIndex: number;
    paragraphs: string[];
    earlierConcepts: Pick<GuideConcept, "term" | "firstDocIndex">[];
  }
): PageBrief => {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const norm = ctx.paragraphs.map(normalizeForMatch);
  const concepts = new Map(ctx.earlierConcepts.map((c) => [normalizeForMatch(c.term), c]));
  const seen = new Set<string>();
  const count: Record<PageMarkKind, number> = { idea: 0, hard: 0, term: 0, callback: 0 };
  const items: { m: PageMark; pos: number }[] = [];
  for (const item of Array.isArray(r.marks) ? r.marks : []) {
    const o = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
    if (!isKind(o.kind)) continue;
    const kind = o.kind;
    const quote = str(o.quote).replace(/^[“"「『]|[”"」』]$/g, "");
    const nq = normalizeForMatch(quote);
    const footnote = str(o.footnote);
    if (!nq || !footnote || seen.has(kind + nq) || count[kind] >= MAX_PER_KIND[kind]) continue;
    const short = kind === "term" || kind === "callback";
    if (nq.length < (short ? 2 : 4)) continue;
    let para = int(o.para);
    let pos = -1;
    if (para >= 1 && para <= norm.length && norm[para - 1].includes(nq)) {
      pos = (para - 1) * 1e6 + norm[para - 1].indexOf(nq);
    } else {
      const i = norm.findIndex((p) => p.includes(nq));
      if (i < 0) continue;
      para = i + 1;
      pos = i * 1e6 + norm[i].indexOf(nq);
    }
    let callbackDocIndex: number | undefined;
    if (kind === "callback") {
      const concept = concepts.get(normalizeForMatch(str(o.concept))) || concepts.get(nq);
      if (!concept) continue;
      callbackDocIndex = concept.firstDocIndex;
    }
    seen.add(kind + nq);
    count[kind]++;
    items.push({
      m: {
        kind,
        para,
        quote,
        footnote,
        verified: true,
        ...(callbackDocIndex !== undefined ? { callbackDocIndex } : {}),
      },
      pos,
    });
  }
  return {
    version: PAGE_BRIEF_VERSION,
    key: pageKey(ctx.docIndex, ctx.paragraphs),
    docIndex: ctx.docIndex,
    role: str(r.role),
    skimmable: r.skimmable === true,
    marks: items
      .map((x, i) => ({ ...x, i }))
      .sort((a, b) => (a.pos === b.pos ? a.i - b.i : a.pos - b.pos))
      .map((x) => x.m),
    createdAt: Date.now(),
  };
};

/** 某章已有的页边注，按 quote 去重（同一段落在不同分页下会出现在不同的页里） */
export const chapterPageMarks = (briefs: ChapterPageBriefs | null): PageMark[] => {
  if (!briefs) return [];
  const seen = new Set<string>();
  const out: PageMark[] = [];
  for (const page of briefs.pages) {
    for (const m of page.marks) {
      const k = m.kind + normalizeForMatch(m.quote);
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(m);
    }
  }
  return out;
};

/** 把新的一页并入一章的缓存：同 key 替换；超出上限时丢弃最早的 */
export const mergePageBrief = (
  briefs: ChapterPageBriefs | null,
  page: PageBrief
): ChapterPageBriefs => {
  const pages = (briefs?.pages || []).filter((p) => p.key !== page.key);
  pages.push(page);
  return {
    version: PAGE_BRIEF_VERSION,
    docIndex: page.docIndex,
    pages: pages.slice(-MAX_PAGES_PER_CHAPTER),
  };
};

export const isChapterBriefsValid = (
  b: Partial<ChapterPageBriefs> | null | undefined,
  docIndex: number
): b is ChapterPageBriefs =>
  !!b && b.version === PAGE_BRIEF_VERSION && b.docIndex === docIndex && Array.isArray(b.pages);

/** 前文概念：首次出现的章节早于本章（知识导读按章，本章第一页以前） */
export const earlierConceptsFor = <T extends Pick<GuideConcept, "firstDocIndex">>(
  concepts: T[],
  chapterStart: number
): T[] => concepts.filter((c) => c.firstDocIndex >= 0 && c.firstDocIndex < chapterStart).slice(0, 15);
