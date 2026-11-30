import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { isElectron } from "react-device-detect";
import { ConfigService } from "../../../assets/lib/kookit-extra-browser.min";
import { useAppStore } from "../../../store/useAppStore";
import { loadCachedIndex } from "../../../utils/aiReading/bookIndex";
import { MIN_ANALYZE_CHARS } from "../../../utils/aiReading/bookGuide";
import { onReaderPositionChange } from "../../../utils/aiReading/readerAdapter";
import {
  HEADING_HINT_KEY,
  requestOpenChapterPoints,
} from "../../../utils/aiReading/guideNav";
import {
  MainRect,
  getRenderedDocs,
  isRectVisible,
  toMainRect,
} from "../../../utils/aiReading/pageDocs";
import { loadChapterMarks, subscribeMarksChanged } from "../../../utils/aiReading/readingMarksService";
import { countByKind } from "../../../utils/aiReading/readingMarks";
import type { BookIndex } from "../../../utils/aiReading/indexText";
import "./headingHint.css";

type Hint = { docIndex: number; rect: MainRect; ideas: number; ready: boolean };

const normalize = (s: string) => s.replace(/\s+/g, "").toLowerCase();

/** 在文档里找本章标题元素：优先 h1–h3 中文字与章节标题一致的，其次第一个 h1–h3 */
const findHeading = (doc: Document, title: string) => {
  const heads = Array.from(doc.querySelectorAll<HTMLElement>("h1, h2, h3"));
  const want = normalize(title);
  return (
    heads.find((h) => {
      const text = normalize(h.textContent || "");
      return !!text && !!want && (text.includes(want) || want.includes(text));
    }) || heads[0] || null
  );
};

/**
 * AI 伴读：在书页的章节标题旁显示「本章伴读」入口。点击打开伴读面板的本章页。
 * 只在已建过全书索引的书上显示；本章生成过伴读时显示核心观点数。固定版式（PDF 等）没有标题元素，不显示。
 */
const HeadingHint = () => {
  const { t } = useTranslation();
  const htmlBook = useAppStore((s) => s.reader.htmlBook);
  const currentBook = useAppStore((s) => s.book.currentBook);
  const isCompanionOpen = useAppStore((s) => s.reader.isCompanionOpen);
  const handleCompanionPanel = useAppStore((s) => s.handleCompanionPanel);
  const [hint, setHint] = useState<Hint | null>(null);

  useEffect(() => {
    const rendition = htmlBook?.rendition;
    setHint(null);
    if (!isElectron || !rendition || !currentBook?.key) return;
    let index: BookIndex | null | undefined;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const update = () => {
      if (ConfigService.getReaderConfig(HEADING_HINT_KEY) === "no") {
        setHint(null);
        return;
      }
      if (index === undefined) index = loadCachedIndex(currentBook);
      if (!index) {
        setHint(null);
        return;
      }
      for (const { doc, docIndex } of getRenderedDocs(currentBook, rendition)) {
        const chapter = index.chapters.find((c) => c.docIndex === docIndex);
        if (!chapter || chapter.text.length < MIN_ANALYZE_CHARS) continue;
        const heading = findHeading(doc, chapter.title);
        if (!heading) continue;
        const rect = toMainRect(doc, heading.getBoundingClientRect());
        if (rect.bottom - rect.top <= 0 || !isRectVisible(doc, rect)) continue;
        const marks = loadChapterMarks(index.bookKey, chapter);
        setHint({
          docIndex,
          rect,
          ideas: marks ? countByKind(marks.annotations).idea : 0,
          ready: !!marks,
        });
        return;
      }
      setHint(null);
    };
    // 引擎渲染完成后 DOM 才稳定，稍等再定位
    const schedule = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(update, 200);
    };
    schedule();
    const offPos = onReaderPositionChange(rendition, schedule);
    const offMarks = subscribeMarksChanged((key) => {
      if (key && key !== currentBook.key) return;
      // 清除缓存后索引会重建
      index = undefined;
      schedule();
    });
    const onResize = () => schedule();
    window.addEventListener("resize", onResize);
    return () => {
      if (timer) clearTimeout(timer);
      offPos();
      offMarks();
      window.removeEventListener("resize", onResize);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [htmlBook, currentBook?.key, isCompanionOpen]);

  if (!hint) return null;
  // 放在标题上方；标题贴近页顶时放到标题下方，避免盖住标题
  const top = hint.rect.top >= 40 ? hint.rect.top - 30 : hint.rect.bottom + 6;
  const left = Math.min(Math.max(8, hint.rect.left), window.innerWidth - 160);
  return (
    <div
      className="ai-heading-hint"
      style={{ top, left }}
      title={t("Open the companion for this chapter")}
      onClick={() => {
        requestOpenChapterPoints(hint.docIndex);
        handleCompanionPanel(true);
      }}
    >
      <span className="icon-companion"></span>
      <span>{t("Chapter companion")}</span>
      {hint.ready && hint.ideas > 0 && (
        <span className="ai-heading-hint-count">
          {t("AI_HEADING_HINT_IDEAS", { count: hint.ideas })}
        </span>
      )}
    </div>
  );
};

export default HeadingHint;
