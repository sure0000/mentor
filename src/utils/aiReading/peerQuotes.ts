// AI 伴读 v2 阶段 E2：读者摘录上书页（F13）的纯逻辑。无 DOM / 无 IPC，便于单测。
// 把豆瓣「原文摘录」拆成片段，在全书原文里定位（逐字 → 近似），得到章节 + 段落 + 原文句子。
// 不调用 AI。设计见 docs/ai-reading/deep-reading-design.md §3.5 / §5.4。
import type { PeerQuote } from "../request/doubanPeers";
import type { BookIndex } from "./indexText";
import {
  MAX_CHAPTER_CHARS,
  hashText,
  normalizeForMatch,
} from "./chapterPoints";
import { splitParagraphs } from "./readingMarks";

export const PEER_QUOTES_VERSION = 1;

/** 片段最短长度（规范化后）：太短的句子在任何书里都可能出现 */
const MIN_PIECE = 12;
/**
 * 近似匹配的窗口长度（规范化字符）与步长。6 字窗口能容忍摘录里常见的错字、
 * 异体（「看做 / 看作」）与漏字；12 字窗口遇到两三处差异就一个都对不上。
 */
const WINDOW = 6;
const STEP = 3;
/** 近似命中：至少这么多比例的窗口能在同一段落里找到 */
const FUZZY_RATIO = 0.6;

export interface LocatedQuote {
  docIndex: number;
  /** 段落编号（1 起，与伴读标注的段落切分一致） */
  para: number;
  /** 书中对应的原文：逐字命中时为摘录片段，近似命中时为书中对应位置的规范化文本（用于书页高亮与跳转） */
  text: string;
  /** 摘录过这一处的读者人数（同一处的多条摘录合并） */
  readers: number;
  /** 合并后的点赞总数 */
  likes: number;
  exact: boolean;
}

export interface PeerQuotesResult {
  version: number;
  bookKey: string;
  subjectId: string;
  /** 生成时的索引指纹：书籍文本变化后需重新定位 */
  indexHash: string;
  located: LocatedQuote[];
  /** 统计：抓到多少条、多少条与书语言不同、多少条定位成功 */
  stats: {
    total: number;
    otherLanguage: number;
    tooShort: number;
    located: number;
  };
  createdAt: number;
}

/**
 * 粗略判断语言，口径与 detectBookLanguage 一致：汉字数 ≥ 拉丁字母数的 20% 视为中文
 * （中文摘录常夹英文术语，如「效用层叠（availability cascade）」）。
 */
export const textLanguage = (text: string): "zh" | "other" => {
  const cjk = (text.match(/[一-鿿]/g) || []).length;
  const latin = (text.match(/[a-zA-Z]/g) || []).length;
  return cjk > 0 && cjk >= latin * 0.2 ? "zh" : "other";
};

/**
 * 把一条摘录拆成可定位的片段：按换行与省略号（…… / ...）切开，丢掉过短的。
 * 摘录者常把相隔很远的几句拼在一起，整条匹配必然失败。
 */
export const splitQuotePieces = (text: string): string[] =>
  text
    .split(/\n+|…+|\.{3,}/)
    .map((p) => p.trim().replace(/^[“"「『]+|[”"」』]+$/g, ""))
    .filter((p) => normalizeForMatch(p).length >= MIN_PIECE);

interface ParaEntry {
  docIndex: number;
  para: number;
  raw: string;
  norm: string;
}

interface ChapterEntry {
  docIndex: number;
  /** 整章规范化文本（段落直接相连） */
  norm: string;
  paras: ParaEntry[];
  /** 各段在 norm 中的起点 */
  starts: number[];
}

/**
 * 全书查找表：每章的规范化全文 + 段落切分（与伴读标注一致）。
 * 在整章文本里查找，而不是逐段查找：部分书（如 Gutenberg 的 EPUB）在句子中间硬换行，
 * 段落切分会把一句话切成几行，摘录跨行时逐段查找必然失败。
 */
export const buildParagraphTable = (index: BookIndex): ChapterEntry[] =>
  index.chapters
    .filter((c) => !c.error)
    .map((c) => {
      const paras = splitParagraphs(c.text, MAX_CHAPTER_CHARS).paragraphs.map(
        (raw, i) => ({
          docIndex: c.docIndex,
          para: i + 1,
          raw,
          norm: normalizeForMatch(raw),
        })
      );
      const starts: number[] = [];
      let pos = 0;
      for (const p of paras) {
        starts.push(pos);
        pos += p.norm.length;
      }
      return {
        docIndex: c.docIndex,
        norm: paras.map((p) => p.norm).join(""),
        paras,
        starts,
      };
    });

/** 整章坐标 → 所在段落 */
const paraAt = (ch: ChapterEntry, offset: number): ParaEntry => {
  let i = ch.starts.length - 1;
  while (i > 0 && ch.starts[i] > offset) i--;
  return ch.paras[i];
};

/**
 * 在全书中定位一个片段：先逐字（规范化后包含），再按 6 字窗口近似匹配。
 * 近似匹配要求命中的窗口集中在一处（跨度不超过片段长度的 1.5 倍），避免把散落各处的常见短语拼成「命中」。
 * 返回片段起点所在的段落、书中对应的规范化原文与是否逐字命中；找不到返回 null。
 */
export const locatePiece = (
  piece: string,
  table: ChapterEntry[]
): { entry: ParaEntry; exact: boolean; normText: string } | null => {
  const p = normalizeForMatch(piece);
  if (p.length < MIN_PIECE) return null;
  for (const ch of table) {
    const at = ch.norm.indexOf(p);
    if (at >= 0) return { entry: paraAt(ch, at), exact: true, normText: p };
  }
  const windows: { w: string; off: number }[] = [];
  for (let i = 0; i + WINDOW <= p.length; i += STEP)
    windows.push({ w: p.slice(i, i + WINDOW), off: i });
  if (windows.length < 2) return null;
  const need = Math.ceil(windows.length * FUZZY_RATIO);
  let best: {
    ch: ChapterEntry;
    hits: number;
    start: number;
    end: number;
  } | null = null;
  for (const ch of table) {
    // 以某个窗口的出现位置为锚点，统计片段长度范围内其余窗口的命中；本章找到候选后不再换锚点窗口
    let foundInChapter = false;
    for (let k = 0; k < windows.length - need + 1 && !foundInChapter; k++) {
      let from = ch.norm.indexOf(windows[k].w);
      while (from >= 0) {
        const anchor = from - windows[k].off;
        const limit = anchor + Math.ceil(p.length * 1.5);
        let hits = 0;
        let end = from + WINDOW;
        for (const { w } of windows) {
          const at = ch.norm.indexOf(w, Math.max(0, anchor - WINDOW));
          if (at >= 0 && at + WINDOW <= limit) {
            hits++;
            end = Math.max(end, at + WINDOW);
          }
        }
        if (hits >= need) {
          foundInChapter = true;
          if (!best || hits > best.hits)
            best = { ch, hits, start: Math.max(0, anchor), end };
          if (hits === windows.length) break;
        }
        from = ch.norm.indexOf(windows[k].w, from + 1);
      }
    }
    if (best && best.hits === windows.length) break;
  }
  return best
    ? {
        entry: paraAt(best.ch, best.start),
        exact: false,
        normText: best.ch.norm.slice(best.start, best.end),
      }
    : null;
};

/** 索引指纹：章节数 + 各章文本指纹 */
export const indexFingerprint = (index: BookIndex) =>
  hashText(index.chapters.map((c) => hashText(c.text)).join(","));

/**
 * 定位全部摘录。与书语言不同的摘录（如英文原版书上的中文译文摘录）直接跳过，不做 AI 翻译映射。
 * 同一段落的多条摘录合并为一处，读者数与点赞累加；按点赞、读者数排序。
 */
export const locatePeerQuotes = (params: {
  bookKey: string;
  subjectId: string;
  index: BookIndex;
  quotes: PeerQuote[];
  bookLanguage: "zh" | "en";
}): PeerQuotesResult => {
  const table = buildParagraphTable(params.index);
  const byPara = new Map<string, LocatedQuote>();
  const stats = {
    total: params.quotes.length,
    otherLanguage: 0,
    tooShort: 0,
    located: 0,
  };
  for (const q of params.quotes) {
    const lang = textLanguage(q.text);
    if ((params.bookLanguage === "zh") !== (lang === "zh")) {
      stats.otherLanguage++;
      continue;
    }
    const pieces = splitQuotePieces(q.text);
    if (pieces.length === 0) {
      stats.tooShort++;
      continue;
    }
    // 一条摘录的多个片段可能落在不同段落；同一条摘录对同一段只计一次
    const seen = new Set<string>();
    let any = false;
    for (const piece of pieces) {
      const hit = locatePiece(piece, table);
      if (!hit) continue;
      any = true;
      const key = `${hit.entry.docIndex}:${hit.entry.para}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const prev = byPara.get(key);
      if (prev) {
        prev.readers += 1;
        prev.likes += q.likes;
        // 记录更长的那段原文，书页上划得更完整
        if (hit.exact && piece.length > prev.text.length) prev.text = piece;
        prev.exact = prev.exact || hit.exact;
      } else {
        byPara.set(key, {
          docIndex: hit.entry.docIndex,
          para: hit.entry.para,
          // 近似命中时用书中对应位置的原文（规范化后的片段；书页渲染同样按规范化文本定位）
          text: hit.exact ? piece : hit.normText,
          readers: 1,
          likes: q.likes,
          exact: hit.exact,
        });
      }
    }
    if (any) stats.located++;
  }
  const located = Array.from(byPara.values()).sort(
    (a, b) =>
      b.likes - a.likes ||
      b.readers - a.readers ||
      a.docIndex - b.docIndex ||
      a.para - b.para
  );
  return {
    version: PEER_QUOTES_VERSION,
    bookKey: params.bookKey,
    subjectId: params.subjectId,
    indexHash: indexFingerprint(params.index),
    located,
    stats,
    createdAt: Date.now(),
  };
};

export const isPeerQuotesValid = (
  r: Partial<PeerQuotesResult> | null | undefined,
  index: BookIndex
): r is PeerQuotesResult =>
  !!r &&
  r.version === PEER_QUOTES_VERSION &&
  r.bookKey === index.bookKey &&
  r.indexHash === indexFingerprint(index) &&
  Array.isArray(r.located);

/** 某章的读者摘录（书页渲染与面板用），按段落顺序 */
export const quotesForChapter = (
  result: PeerQuotesResult | null,
  docIndex: number
) =>
  (result?.located || [])
    .filter((q) => q.docIndex === docIndex)
    .sort((a, b) => a.para - b.para);
