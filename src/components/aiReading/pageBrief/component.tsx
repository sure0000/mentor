import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { isElectron } from "react-device-detect";
import { ConfigService } from "../../../assets/lib/kookit-extra-browser.min";
import { useAppStore } from "../../../store/useAppStore";
import { loadCachedIndex } from "../../../utils/aiReading/bookIndex";
import type { BookIndex } from "../../../utils/aiReading/indexText";
import { getVisibleParagraphs } from "../../../utils/aiReading/pageDocs";
import { onReaderPositionChange } from "../../../utils/aiReading/readerAdapter";
import { hasAiBackend } from "../../../utils/aiReading/chapterPointsService";
import { getCompanionSource } from "../../../utils/aiReading/bookProfileService";
import {
  PAGE_BRIEF_KEY,
  PageInput,
  findPageBrief,
  generatePageBrief,
  isPageBriefRunning,
  subscribePageBriefs,
  toPageInput,
} from "../../../utils/aiReading/pageBriefService";
import type { PageBrief } from "../../../utils/aiReading/pageBrief";
import { subscribeMarksChanged } from "../../../utils/aiReading/readingMarksService";
import { errorText } from "../chapterCompanion/component";
import "../chapterPreview/chapterPreview.css";
import "./pageBrief.css";

/**
 * AI 伴读 v3 K-B：书页左下角的「解读本页」入口。
 * 只在知识模式的书上显示；点一下用当前可见页的文字生成本页伴读（一次短调用），
 * 结果是这一页的位置说明和页边注（画在书页上，点开看注脚）。已生成过的页直接显示。
 */
const PageBriefButton = () => {
  const { t } = useTranslation();
  const htmlBook = useAppStore((s) => s.reader.htmlBook);
  const currentBook = useAppStore((s) => s.book.currentBook);
  const [page, setPage] = useState<PageInput | null>(null);
  const [brief, setBrief] = useState<PageBrief | null>(null);
  const [isRunning, setIsRunning] = useState(false);
  const [error, setError] = useState("");
  const [isOpen, setIsOpen] = useState(false);
  const indexRef = useRef<BookIndex | null>(null);
  const pageRef = useRef<PageInput | null>(null);

  useEffect(() => {
    const rendition = htmlBook?.rendition;
    setPage(null);
    setBrief(null);
    if (!isElectron || !rendition || !currentBook?.key) return;
    indexRef.current = null;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const update = () => {
      if (ConfigService.getReaderConfig(PAGE_BRIEF_KEY) === "no") {
        setPage(null);
        return;
      }
      const index = indexRef.current || (indexRef.current = loadCachedIndex(currentBook));
      // 只在知识模式下提供；原文模式的书用整章标注
      if (!index || getCompanionSource(index) !== "knowledge") {
        setPage(null);
        return;
      }
      const next = toPageInput(getVisibleParagraphs(currentBook, rendition));
      if (pageRef.current?.key === next?.key) return;
      pageRef.current = next;
      setPage(next);
      setError("");
      setIsOpen(false);
      setBrief(next ? findPageBrief(index.bookKey, next) : null);
      setIsRunning(!!next && isPageBriefRunning(index.bookKey, next.key));
    };
    // 引擎渲染完成后 DOM 才稳定，稍等再取可见文字
    const schedule = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(update, 300);
    };
    schedule();
    const offPos = onReaderPositionChange(rendition, schedule);
    const offBriefs = subscribePageBriefs((bookKey) => {
      if (bookKey !== currentBook.key || !pageRef.current) return;
      setBrief(findPageBrief(bookKey, pageRef.current));
    });
    // 清除缓存、切换伴读来源后重新判断
    const offMarks = subscribeMarksChanged((key) => {
      if (key && key !== currentBook.key) return;
      indexRef.current = null;
      pageRef.current = null;
      schedule();
    });
    const onResize = () => schedule();
    window.addEventListener("resize", onResize);
    return () => {
      if (timer) clearTimeout(timer);
      offPos();
      offBriefs();
      offMarks();
      window.removeEventListener("resize", onResize);
      pageRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [htmlBook, currentBook?.key]);

  if (!page) return null;

  const run = () => {
    const index = indexRef.current;
    if (!index || isRunning) return;
    if (!hasAiBackend()) {
      setError(t("AI_GUIDE_NO_SERVICE"));
      setIsOpen(true);
      return;
    }
    const target = page;
    setIsRunning(true);
    setError("");
    setIsOpen(true);
    generatePageBrief({ bookTitle: currentBook.name, index, page: target })
      .then((b) => {
        if (pageRef.current?.key === target.key) setBrief(b);
      })
      .catch((e) => {
        if (pageRef.current?.key === target.key) setError(errorText(t, e));
      })
      .finally(() => {
        if (pageRef.current?.key === target.key) setIsRunning(false);
      });
  };

  const onClick = () => {
    if (brief) setIsOpen(!isOpen);
    else run();
  };

  const counts = brief
    ? brief.marks.reduce<Record<string, number>>((acc, m) => ({ ...acc, [m.kind]: (acc[m.kind] || 0) + 1 }), {})
    : {};

  return (
    <div className="ai-page-brief">
      {isOpen && (brief || error || isRunning) && (
        <div className="ai-page-brief-card" role="dialog" aria-label={t("Explain this page")}>
          <div className="ai-preview-head">
            <span className="ai-preview-title">{t("This page")}</span>
            {brief?.skimmable && <span className="ai-overview-badge ai-overview-badge-skim">{t("Skimmable")}</span>}
            <span className="ai-knowledge-badge">{t("From model knowledge")}</span>
            <span className="ai-preview-spacer"></span>
            <span
              className="icon-close ai-preview-close"
              title={t("Close")}
              aria-label={t("Close")}
              onClick={() => setIsOpen(false)}
            ></span>
          </div>
          {isRunning && !brief && (
            <div className="ai-guide-hint">
              <span className="icon-loading ai-guide-spin"></span> {t("Reading this page...")}
            </div>
          )}
          {error && <div className="ai-points-error">{error}</div>}
          {brief && (
            <>
              {brief.role && <div className="ai-page-brief-role">{brief.role}</div>}
              {brief.marks.length > 0 ? (
                <div className="ai-guide-hint">
                  {t("AI_PAGE_BRIEF_MARKS_HINT", { count: brief.marks.length })}
                  {counts.callback ? " · " + t("AI_PAGE_BRIEF_CALLBACKS", { count: counts.callback }) : ""}
                </div>
              ) : (
                <div className="ai-guide-hint">{t("Nothing on this page needs a note")}</div>
              )}
            </>
          )}
        </div>
      )}
      <div
        className={"ai-page-brief-pill" + (brief ? " ai-page-brief-pill-ready" : "")}
        title={brief ? t("Show what this page is about") : t("AI_PAGE_BRIEF_HINT")}
        onClick={onClick}
      >
        {isRunning ? <span className="icon-loading ai-guide-spin"></span> : <span className="icon-companion"></span>}
        <span>{brief ? t("This page") : t("Explain this page")}</span>
        {brief && brief.marks.length > 0 && <span className="ai-page-brief-count">{brief.marks.length}</span>}
      </div>
    </div>
  );
};

export default PageBriefButton;
