// AI 伴读 v3 K-B：在书页上渲染按页伴读的页边注（核心 / 难点 / 术语 / 回指前文）。
// 与原文路径的章节标注（marksRenderer）共用样式语言，另加「回指前文」的绿色点线；
// 本章已有原文标注时由调用方跳过（原文标注优先）。同样用 CSS Custom Highlight API，不改书籍 DOM。
import { normalizeForMatch } from "./chapterPoints";
import { HighlightWindow, buildTextMap, makeRange, rectHit } from "./marksRenderer";
import type { PageMark, PageMarkKind } from "./pageBrief";

const STYLE_ID = "mentor-ai-page-marks-v1";
const NAMES: Record<PageMarkKind, string> = {
  idea: "mentor-ai-page-idea",
  hard: "mentor-ai-page-hard",
  term: "mentor-ai-page-term",
  callback: "mentor-ai-page-callback",
};

// 颜色与章节标注一致（读者只需记一套），回指前文用绿色点线
const STYLE = `
::highlight(${NAMES.term}) {
  text-decoration: underline solid rgb(40, 120, 220);
  text-decoration-thickness: 2px;
  text-underline-offset: 3px;
}
::highlight(${NAMES.idea}) {
  text-decoration: underline solid rgb(230, 120, 20);
  text-decoration-thickness: 2px;
  text-underline-offset: 3px;
}
::highlight(${NAMES.hard}) {
  text-decoration: underline wavy rgb(140, 70, 200);
  text-decoration-thickness: 1.5px;
  text-underline-offset: 3px;
}
::highlight(${NAMES.callback}) {
  text-decoration: underline dotted rgb(40, 150, 90);
  text-decoration-thickness: 2px;
  text-underline-offset: 4px;
}`;

export type RenderedPageMark = { index: number; item: PageMark; ranges: Range[] };

const rendered = new WeakMap<Document, { docIndex: number; stamp: string; marks: RenderedPageMark[] }>();

export const clearPageMarks = (doc: Document | null) => {
  if (!doc) return;
  const win = doc.defaultView as HighlightWindow | null;
  Object.values(NAMES).forEach((n) => win?.CSS?.highlights?.delete(n));
  rendered.delete(doc);
};

const ensureStyle = (doc: Document) => {
  if (doc.getElementById(STYLE_ID)) return;
  const style = doc.createElement("style");
  style.id = STYLE_ID;
  style.textContent = STYLE;
  (doc.head || doc.documentElement).appendChild(style);
};

/**
 * 渲染一章已生成的页边注。文档中找不到的（其他页的内容不在这个文档里）跳过。
 * 同一文档、同一份数据已渲染过时直接返回。
 */
export const renderPageMarks = (doc: Document, docIndex: number, marks: PageMark[], stampKey: string) => {
  const stamp = `${docIndex}:${stampKey}:${doc.body?.textContent?.length || 0}`;
  if (rendered.get(doc)?.stamp === stamp) return -1;
  const win = doc.defaultView as HighlightWindow | null;
  if (!win || !win.Highlight || !win.CSS?.highlights) return 0;
  ensureStyle(doc);
  const map = buildTextMap(doc);
  const byKind: Record<PageMarkKind, Range[]> = { idea: [], hard: [], term: [], callback: [] };
  const out: RenderedPageMark[] = [];
  marks.forEach((m, index) => {
    const nq = normalizeForMatch(m.quote);
    if (nq.length < 2) return;
    const at = map.norm.indexOf(nq);
    const r = at >= 0 ? makeRange(doc, map, [at, at + nq.length]) : null;
    if (!r) return;
    byKind[m.kind].push(r);
    out.push({ index, item: m, ranges: [r] });
  });
  const H = win.Highlight;
  (Object.keys(NAMES) as PageMarkKind[]).forEach((k) => {
    const h = new H(...byKind[k]) as { priority?: number };
    // 术语与回指常落在核心观点句内，画在其上
    if (k === "term" || k === "callback") h.priority = 1;
    win.CSS!.highlights!.set(NAMES[k], h);
  });
  rendered.set(doc, { docIndex, stamp, marks: out });
  return out.length;
};

/** 点击位置命中的页边注；短的（术语、回指）优先 */
export const hitPageMark = (doc: Document, x: number, y: number) => {
  const info = rendered.get(doc);
  if (!info) return null;
  const hits = info.marks.filter((m) => m.ranges.some((r) => rectHit(r, x, y)));
  const hit = hits.find((m) => m.item.kind === "term" || m.item.kind === "callback") || hits[0];
  return hit ? { docIndex: info.docIndex, mark: hit } : null;
};
