import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import toast from "react-hot-toast";
import { isElectron } from "react-device-detect";
import { ConfigService } from "../../../assets/lib/kookit-extra-browser.min";
import { useAppStore } from "../../../store/useAppStore";
import { loadCachedIndex } from "../../../utils/aiReading/bookIndex";
import { loadBookGuide } from "../../../utils/aiReading/bookGuideService";
import { loadChapterPoints } from "../../../utils/aiReading/chapterPointsService";
import { MIN_ANALYZE_CHARS } from "../../../utils/aiReading/bookGuide";
import {
  ChapterPreview as Preview,
  buildChapterPreview,
} from "../../../utils/aiReading/readingGoals";
import { loadReadingGoals } from "../../../utils/aiReading/readingGoalsService";
import {
  getCurrentDocIndex,
  jumpToChapter,
  onReaderPositionChange,
} from "../../../utils/aiReading/readerAdapter";
import {
  CHAPTER_PREVIEW_KEY,
  requestOpenChapterPoints,
} from "../../../utils/aiReading/guideNav";
import type { BookIndex } from "../../../utils/aiReading/indexText";
import { loadPeerSummary } from "../../../utils/aiReading/peerSummaryService";
import { difficultiesForChapter } from "../../../utils/aiReading/peerSummary";
import "../peerSummaryCard/peerSummaryCard.css";
import "./chapterPreview.css";

/**
 * AI 伴读 v2：章节预读卡（F2）。进入新章节时在书页右下角提示：本章要回答的问题、
 * 需要先懂的前文概念、相关的引导问题。只读已有缓存，不调用 AI；没有内容时不显示。
 */
const ChapterPreview = () => {
  const { t } = useTranslation();
  const htmlBook = useAppStore((s) => s.reader.htmlBook);
  const currentBook = useAppStore((s) => s.book.currentBook);
  const handleCompanionPanel = useAppStore((s) => s.handleCompanionPanel);
  const [preview, setPreview] = useState<Preview | null>(null);
  const indexRef = useRef<BookIndex | null>(null);

  useEffect(() => {
    const rendition = htmlBook?.rendition;
    setPreview(null);
    if (!isElectron || !rendition || !currentBook?.key) return;
    indexRef.current = null;
    let lastDoc = getCurrentDocIndex(rendition);
    // 本次打开书期间已提示过的章节，回翻不再打扰
    const shown = new Set<number>([lastDoc]);
    const onChange = () => {
      const now = getCurrentDocIndex(rendition);
      if (now === lastDoc) return;
      lastDoc = now;
      if (now < 0 || shown.has(now)) return;
      shown.add(now);
      if (ConfigService.getReaderConfig(CHAPTER_PREVIEW_KEY) === "no") return;
      const index =
        indexRef.current || (indexRef.current = loadCachedIndex(currentBook));
      const chapter = index?.chapters.find((c) => c.docIndex === now);
      if (!index || !chapter || chapter.text.length < MIN_ANALYZE_CHARS) {
        setPreview(null);
        return;
      }
      setPreview(
        buildChapterPreview({
          docIndex: now,
          chapterText: chapter.text,
          guide: loadBookGuide(index.bookKey),
          points: loadChapterPoints(index.bookKey, chapter),
          goals: loadReadingGoals(index.bookKey),
          peerDifficulties: difficultiesForChapter(loadPeerSummary(index.bookKey), now).map((p) => p.point),
        })
      );
    };
    return onReaderPositionChange(rendition, onChange);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [htmlBook, currentBook?.key]);

  if (!preview) return null;

  const index = indexRef.current;
  const titleOf = (docIndex: number) =>
    index?.chapters.find((c) => c.docIndex === docIndex)?.title || "";

  const jump = async (docIndex: number) => {
    const chapter = index?.chapters.find((c) => c.docIndex === docIndex);
    if (!chapter || !htmlBook?.rendition) return;
    try {
      await jumpToChapter(htmlBook.rendition, chapter);
    } catch (e) {
      toast.error(t("Jump failed"));
    }
  };

  const disable = () => {
    ConfigService.setReaderConfig(CHAPTER_PREVIEW_KEY, "no");
    setPreview(null);
    toast(
      t("Chapter preview turned off. You can turn it on again in Settings > AI")
    );
  };

  return (
    <div
      className="ai-preview-card"
      role="dialog"
      aria-label={t("Before you read this chapter")}
    >
      <div className="ai-preview-head">
        <span className="ai-preview-title">
          {t("Before you read this chapter")}
        </span>
        {preview.advice && (
          <span
            className={"ai-overview-badge ai-overview-badge-" + preview.advice}
            title={preview.adviceReason}
          >
            {preview.advice === "core" ? t("Core") : t("Skimmable")}
          </span>
        )}
        <span className="ai-preview-spacer"></span>
        <span
          className="icon-close ai-preview-close"
          title={t("Close")}
          aria-label={t("Close")}
          onClick={() => setPreview(null)}
        ></span>
      </div>

      {preview.question && (
        <div className="ai-preview-section">
          <div className="ai-preview-label">{t("This chapter answers")}</div>
          <div>{preview.question}</div>
        </div>
      )}

      {preview.prerequisites.length > 0 && (
        <div className="ai-preview-section">
          <div className="ai-preview-label">
            {t("Concepts from earlier chapters")}
          </div>
          {preview.prerequisites.map((c) => (
            <div key={c.term} className="ai-preview-concept">
              <b>{c.term}</b>：{c.explanation}{" "}
              <span
                className="ai-guide-link"
                onClick={() => jump(c.firstDocIndex)}
                title={t("First appears in")}
              >
                ↩ {titleOf(c.firstDocIndex)}
              </span>
            </div>
          ))}
        </div>
      )}

      {preview.questions.length > 0 && (
        <div className="ai-preview-section">
          <div className="ai-preview-label">
            {t("Related guiding questions")}
          </div>
          <ul className="ai-preview-questions">
            {preview.questions.map((q) => (
              <li key={q.id}>{q.text}</li>
            ))}
          </ul>
        </div>
      )}

      {preview.peerDifficulties.length > 0 && (
        <div className="ai-preview-section">
          <div className="ai-preview-label">
            {t("Other readers found this hard")} <span className="ai-peer-badge">{t("Reader opinions")}</span>
          </div>
          <ul className="ai-preview-questions">
            {preview.peerDifficulties.map((d) => (
              <li key={d}>{d}</li>
            ))}
          </ul>
        </div>
      )}

      <div className="ai-preview-foot">
        <span
          className="ai-guide-link"
          onClick={() => {
            requestOpenChapterPoints(preview.docIndex);
            handleCompanionPanel(true);
            setPreview(null);
          }}
        >
          {t("Open reading companion")}
        </span>
        <span className="ai-preview-spacer"></span>
        <span className="ai-preview-muted" onClick={disable}>
          {t("Don't show again")}
        </span>
      </div>
    </div>
  );
};

export default ChapterPreview;
