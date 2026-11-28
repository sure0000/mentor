// AI 伴读 v2 阶段 E2：在书页上渲染「读者摘录过」的句子（F13）。
// 与伴读标注（marksRenderer）独立：数据来源、开关、样式都不同；同样用 CSS Custom Highlight API，不改书籍 DOM。
import { normalizeForMatch } from "./chapterPoints";
import {
  HighlightWindow,
  buildTextMap,
  makeRange,
  rectHit,
} from "./marksRenderer";
import type { LocatedQuote } from "./peerQuotes";

const STYLE_ID = "mentor-ai-peer-quotes-v1";
const NAME = "mentor-ai-peer";

// 只画淡色虚线下划线：与术语（蓝实线）、核心观点（橙实线）、难点（紫波浪线）区分；不改文字颜色（PDF 透明文字层安全）
const STYLE = `
::highlight(${NAME}) {
  text-decoration: underline dashed rgba(0, 150, 160, 0.75);
  text-decoration-thickness: 1.5px;
  text-underline-offset: 5px;
}`;

export type RenderedPeerQuote = { item: LocatedQuote; ranges: Range[] };

const rendered = new WeakMap<
  Document,
  { docIndex: number; stamp: string; quotes: RenderedPeerQuote[] }
>();

export const clearPeerQuotes = (doc: Document | null) => {
  if (!doc) return;
  (doc.defaultView as HighlightWindow | null)?.CSS?.highlights?.delete(NAME);
  rendered.delete(doc);
};

const ensureStyle = (doc: Document) => {
  if (doc.getElementById(STYLE_ID)) return;
  const style = doc.createElement("style");
  style.id = STYLE_ID;
  style.textContent = STYLE;
  (doc.head || doc.documentElement).appendChild(style);
};

/** 渲染一章的读者摘录；同一文档、同一份数据已渲染过时跳过。返回定位成功的条数 */
export const renderPeerQuotes = (
  doc: Document,
  docIndex: number,
  quotes: LocatedQuote[],
  stampKey: string
) => {
  const stamp = `${docIndex}:${stampKey}:${doc.body?.textContent?.length || 0}`;
  if (rendered.get(doc)?.stamp === stamp) return -1;
  const win = doc.defaultView as HighlightWindow | null;
  if (!win || !win.Highlight || !win.CSS?.highlights) return 0;
  ensureStyle(doc);
  const map = buildTextMap(doc);
  const ranges: Range[] = [];
  const out: RenderedPeerQuote[] = [];
  for (const q of quotes) {
    const nq = normalizeForMatch(q.text);
    if (nq.length < 6) continue;
    const at = map.norm.indexOf(nq);
    const r = at >= 0 ? makeRange(doc, map, [at, at + nq.length]) : null;
    if (!r) continue;
    ranges.push(r);
    out.push({ item: q, ranges: [r] });
  }
  win.CSS.highlights.set(NAME, new win.Highlight(...ranges));
  rendered.set(doc, { docIndex, stamp, quotes: out });
  return out.length;
};

/** 点击位置命中的读者摘录 */
export const hitPeerQuote = (doc: Document, x: number, y: number) => {
  const info = rendered.get(doc);
  const hit = info?.quotes.find((q) => q.ranges.some((r) => rectHit(r, x, y)));
  return info && hit ? { docIndex: info.docIndex, quote: hit } : null;
};
