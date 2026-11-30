// AI 伴读：书页（阅读器 iframe）文档与主窗口坐标的换算，供书页上的标注、标题提示等浮层共用
import type Book from "../../models/Book";
import { isPaginatedBook } from "../common";
import { getIframeDoc } from "../reader/docUtil";
import { getCurrentDocIndex } from "./readerAdapter";

type PositionRendition = Parameters<typeof getCurrentDocIndex>[0];

/** 当前显示的文档 → 它对应的章节（分页格式的子 iframe id 末尾为 chapterDocIndex） */
export const getRenderedDocs = (
  book: Book,
  rendition: PositionRendition
): { doc: Document; docIndex: number }[] => {
  const docs = getIframeDoc(book).filter((d): d is Document => !!d);
  if (isPaginatedBook(book)) {
    return docs
      .map((doc) => {
        const id = doc.defaultView?.frameElement?.getAttribute("id") || "";
        const n = parseInt(id.split("-").reverse()[0]);
        return { doc, docIndex: Number.isFinite(n) ? n : -1 };
      })
      .filter((d) => d.docIndex >= 0);
  }
  return docs.slice(0, 1).map((doc) => ({ doc, docIndex: getCurrentDocIndex(rendition) }));
};

/** iframe 内坐标 → 主窗口坐标：章节 iframe 可能嵌在引擎的外层 iframe 里，逐层累加偏移 */
export const frameOffset = (doc: Document) => {
  let x = 0;
  let y = 0;
  for (let w: Window | null = doc.defaultView; w && w !== window; w = w.parent === w ? null : w.parent) {
    const frame = w.frameElement?.getBoundingClientRect();
    if (!frame) break;
    x += frame.left;
    y += frame.top;
  }
  return { x, y };
};

export type MainRect = { left: number; top: number; right: number; bottom: number };

export const toMainRect = (doc: Document, rect: DOMRect | DOMRectReadOnly): MainRect => {
  const { x, y } = frameOffset(doc);
  return { left: rect.left + x, top: rect.top + y, right: rect.right + x, bottom: rect.bottom + y };
};

/** 矩形是否落在文档所在 iframe 的可见区域内（分页排版下其他页的内容在 iframe 外） */
export const isRectVisible = (doc: Document, rect: MainRect) => {
  const frame = doc.defaultView?.frameElement?.getBoundingClientRect();
  const { x, y } = frameOffset(doc);
  const view = frame
    ? { left: x, top: y, right: x + frame.width, bottom: y + frame.height }
    : { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight };
  return (
    rect.right > view.left &&
    rect.left < view.right &&
    rect.bottom > view.top &&
    rect.top < view.bottom &&
    rect.right > 0 &&
    rect.left < window.innerWidth &&
    rect.bottom > 0 &&
    rect.top < window.innerHeight
  );
};

/**
 * pdf.js 文字层的文本：每个 span 是一行中的一段，行与行之间是 <br>（同一行的 span 之间也可能直接相邻）。
 * textContent 会把上一行的末尾和下一行的开头直接拼在一起（「IntroductionRecurrent」），这里在 <br> 处补空格；
 * 行尾连字符（「transduc-」+「tion」）接回原词。
 */
export const textLayerText = (layer: HTMLElement) => {
  const parts: string[] = [];
  const walker = layer.ownerDocument.createTreeWalker(layer, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  let node: Node | null;
  while ((node = walker.nextNode())) {
    if (node.nodeType === Node.TEXT_NODE) parts.push((node as Text).data);
    else if ((node as Element).tagName === "BR") parts.push("\n");
  }
  return parts
    .join("")
    .replace(/([A-Za-z])-\n(?=[a-z])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
};

/** 段落级块元素：取其可见文字作为一段 */
const BLOCK_SELECTOR = "p, li, blockquote, h1, h2, h3, h4, h5, h6, dd, dt, pre, td, figcaption";

/**
 * 当前可见的段落文字（按阅读顺序），供按页伴读（v3 K-B）使用。
 * 流式与分页排版：取与可见区域相交的块元素；PDF 等固定版式没有块元素时取整页正文。
 * 只用 DOM 的只读接口，不改动书页。
 */
export const getVisibleParagraphs = (
  book: Book,
  rendition: PositionRendition
): { docIndex: number; paragraphs: string[] } | null => {
  const docs = getRenderedDocs(book, rendition);
  if (docs.length === 0) return null;
  const visible: { docIndex: number; text: string }[] = [];
  for (const { doc, docIndex } of docs) {
    if (!doc.body) continue;
    // PDF：pdf.js 文字层是逐行绝对定位的 span，没有段落元素；
    // 取可见页（iframe 与可见区域相交）的文字层文本，整页作为一段，交给 preparePageParagraphs 切分
    const textLayer = doc.body.querySelector<HTMLElement>(".textLayer");
    if (textLayer) {
      const frame = doc.defaultView?.frameElement?.getBoundingClientRect();
      if (!frame || !isRectVisible(doc, toMainRect(doc, new DOMRect(0, 0, frame.width, frame.height)))) continue;
      const text = textLayerText(textLayer);
      if (text) visible.push({ docIndex, text });
      continue;
    }
    const blocks = Array.from(doc.body.querySelectorAll<HTMLElement>(BLOCK_SELECTOR)).filter(
      // 嵌套块（li 里的 p）只取最内层，避免重复
      (el) => !el.querySelector(BLOCK_SELECTOR)
    );
    if (blocks.length === 0) {
      // 不取 <style>/<script> 的文字
      const text = Array.from(doc.body.childNodes)
        .filter((n) => !(n instanceof HTMLStyleElement) && !(n instanceof HTMLScriptElement))
        .map((n) => (n as HTMLElement).innerText ?? n.textContent ?? "")
        .join("\n")
        .trim();
      if (text) visible.push({ docIndex, text });
      continue;
    }
    for (const el of blocks) {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) continue;
      if (!isRectVisible(doc, toMainRect(doc, rect))) continue;
      const text = (el.innerText || el.textContent || "").trim();
      if (text) visible.push({ docIndex, text });
    }
  }
  if (visible.length === 0) return null;
  // 双页 / 跨章时以可见文字最多的文档为准（PDF 每页是一个文档：滚动时取占屏最多的那一页）
  const chars = new Map<number, number>();
  visible.forEach((v) => chars.set(v.docIndex, (chars.get(v.docIndex) || 0) + v.text.length));
  const docIndex = [...chars.entries()].sort((a, b) => b[1] - a[1])[0][0];
  return {
    docIndex,
    paragraphs: visible.filter((v) => v.docIndex === docIndex).flatMap((v) => v.text.split(/\n+/)),
  };
};
