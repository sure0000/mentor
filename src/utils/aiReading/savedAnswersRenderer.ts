// AI 伴读：在书页上为「问 AI / 没看懂 / 问作者」的已保存回答画定位标记。
// 用 CSS Custom Highlight API，不改书籍 DOM；样式只加一层很淡的点线，不换颜色、不加底色，
// 尽量不干扰阅读。点标记由 readingMarksLayer 命中后弹出已保存的回答。
import { HighlightWindow, buildTextMap, makeRange, rectHit } from "./marksRenderer";
import { SavedAnswer, anchorProbe } from "./savedAnswers";

const STYLE_ID = "mentor-ai-saved-answers-v1";
const NAME = "mentor-ai-saved";

// 比章节标注更轻：1px 点线、低透明度，只提示「这里有存下来的回答」
const STYLE = `
::highlight(${NAME}) {
  text-decoration: underline dotted rgba(110, 130, 160, 0.45);
  text-decoration-thickness: 1px;
  text-underline-offset: 3px;
}`;

type Rendered = { docIndex: number; stamp: string; items: { entry: SavedAnswer; ranges: Range[] }[] };
const rendered = new WeakMap<Document, Rendered>();

export const clearSavedAnswerMarks = (doc: Document | null) => {
  if (!doc) return;
  const win = doc.defaultView as HighlightWindow | null;
  win?.CSS?.highlights?.delete(NAME);
  rendered.delete(doc);
};

const ensureStyle = (doc: Document) => {
  if (doc.getElementById(STYLE_ID)) return;
  const style = doc.createElement("style");
  style.id = STYLE_ID;
  style.textContent = STYLE;
  (doc.head || doc.documentElement).appendChild(style);
};

/** 画一章里所有已保存回答的锚点；同一份数据重复调用直接跳过 */
export const renderSavedAnswerMarks = (doc: Document, docIndex: number, entries: SavedAnswer[]) => {
  const stamp = `${docIndex}:${doc.body?.textContent?.length || 0}:${entries
    .map((e) => e.id + e.turns.length)
    .join(",")}`;
  if (rendered.get(doc)?.stamp === stamp) return -1;
  const win = doc.defaultView as HighlightWindow | null;
  if (!win || !win.Highlight || !win.CSS?.highlights) return 0;
  ensureStyle(doc);
  const map = buildTextMap(doc);
  const ranges: Range[] = [];
  const items: { entry: SavedAnswer; ranges: Range[] }[] = [];
  entries.forEach((entry) => {
    const probe = anchorProbe(entry.anchor);
    if (probe.length < 4) return;
    const at = map.norm.indexOf(probe);
    if (at < 0) return;
    const r = makeRange(doc, map, [at, at + probe.length]);
    if (!r) return;
    ranges.push(r);
    items.push({ entry, ranges: [r] });
  });
  const H = win.Highlight;
  // 优先级低于章节标注：与标注重叠时以标注的样式为准
  const h = new H(...ranges) as { priority?: number };
  h.priority = -1;
  win.CSS!.highlights!.set(NAME, h);
  rendered.set(doc, { docIndex, stamp, items });
  return items.length;
};

/** 点击位置命中的已保存回答 */
export const hitSavedAnswer = (doc: Document, x: number, y: number) => {
  const info = rendered.get(doc);
  if (!info) return null;
  const hit = info.items.find((m) => m.ranges.some((r) => rectHit(r, x, y)));
  return hit ? { docIndex: info.docIndex, entry: hit.entry } : null;
};
