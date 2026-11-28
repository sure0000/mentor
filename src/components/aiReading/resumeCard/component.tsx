import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import toast from "react-hot-toast";
import { isElectron } from "react-device-detect";
import { ConfigService } from "../../../assets/lib/kookit-extra-browser.min";
import { useAppStore } from "../../../store/useAppStore";
import { throttle } from "../../../utils/common";
import { loadCachedIndex } from "../../../utils/aiReading/bookIndex";
import {
  getCurrentDocIndex,
  jumpToChapter,
  onReaderPositionChange,
} from "../../../utils/aiReading/readerAdapter";
import { ResumeCard as Card } from "../../../utils/aiReading/readingReview";
import {
  RESUME_CARD_KEY,
  getResumeCard,
  loadVisit,
  saveVisit,
} from "../../../utils/aiReading/readingReviewService";
import "../chapterPreview/chapterPreview.css";

/** 翻页时记录阅读位置的节流间隔：只在章节变化时写盘 */
const VISIT_THROTTLE_MS = 2000;

/**
 * AI 伴读 v2：回顾卡（F10）。隔 ≥ 3 天重新打开一本书时，在书页右下角显示：上次读到哪、
 * 那一章要回答的问题、你的复述、至今的核心概念、还没解答的引导问题。只读缓存，不调用 AI。
 * 同时负责记录本次的阅读位置（visit.json），供下次打开时判断。
 */
const ResumeCardView = () => {
  const { t } = useTranslation();
  const htmlBook = useAppStore((s) => s.reader.htmlBook);
  const currentBook = useAppStore((s) => s.book.currentBook);
  const [card, setCard] = useState<Card | null>(null);

  useEffect(() => {
    const rendition = htmlBook?.rendition;
    setCard(null);
    if (!isElectron || !rendition || !currentBook?.key) return;
    const index = loadCachedIndex(currentBook);
    if (!index) return;
    // 先用上次的记录生成回顾卡，再开始记录本次位置
    const previous = loadVisit(currentBook.key);
    if (ConfigService.getReaderConfig(RESUME_CARD_KEY) !== "no")
      setCard(getResumeCard(index, previous));
    const startDoc = getCurrentDocIndex(rendition);
    let lastDoc = -1;
    const record = throttle(() => {
      const docIndex = getCurrentDocIndex(rendition);
      if (docIndex < 0 || docIndex === lastDoc) return;
      // 换章后章节预读卡会出现在同一位置：收起回顾卡，避免叠在一起
      if (lastDoc >= 0 || (startDoc >= 0 && docIndex !== startDoc))
        setCard(null);
      lastDoc = docIndex;
      const chapter = index.chapters.find((c) => c.docIndex === docIndex);
      saveVisit({
        bookKey: currentBook.key,
        lastAt: Date.now(),
        docIndex,
        chapterTitle: chapter?.title || "",
      });
    }, VISIT_THROTTLE_MS);
    const off = onReaderPositionChange(rendition, record);
    // 关闭书时补记一次时间（章节没变也要更新 lastAt）
    return () => {
      off();
      if (lastDoc >= 0) {
        const chapter = index.chapters.find((c) => c.docIndex === lastDoc);
        saveVisit({
          bookKey: currentBook.key,
          lastAt: Date.now(),
          docIndex: lastDoc,
          chapterTitle: chapter?.title || "",
        });
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [htmlBook, currentBook?.key]);

  if (!card) return null;

  const jump = async () => {
    const index = loadCachedIndex(currentBook);
    const chapter = index?.chapters.find((c) => c.docIndex === card.docIndex);
    if (chapter && htmlBook?.rendition) {
      try {
        await jumpToChapter(htmlBook.rendition, chapter);
      } catch (e) {
        toast.error(t("Jump failed"));
      }
    }
    setCard(null);
  };

  return (
    <div
      className="ai-preview-card"
      role="dialog"
      aria-label={t("Welcome back")}
    >
      <div className="ai-preview-head">
        <span className="ai-preview-title">
          {t("Welcome back")} · {t("AI_RESUME_DAYS", { count: card.daysAway })}
        </span>
        <span className="ai-preview-spacer"></span>
        <span
          className="icon-close ai-preview-close"
          title={t("Close")}
          aria-label={t("Close")}
          onClick={() => setCard(null)}
        ></span>
      </div>

      <div className="ai-preview-section">
        <div className="ai-preview-label">{t("You were reading")}</div>
        <div>
          <span
            className="ai-guide-link"
            onClick={jump}
            title={t("Jump to this chapter")}
          >
            {card.chapterTitle}
          </span>
          {card.chapterQuestion && (
            <div className="ai-guide-hint">{card.chapterQuestion}</div>
          )}
        </div>
      </div>

      {card.lastRecap && (
        <div className="ai-preview-section">
          <div className="ai-preview-label">{t("Your recap")}</div>
          <div className="ai-guide-hint">“{card.lastRecap}”</div>
        </div>
      )}

      {card.concepts.length > 0 && (
        <div className="ai-preview-section">
          <div className="ai-preview-label">{t("Key concepts so far")}</div>
          {card.concepts.map((c) => (
            <div key={c.term} className="ai-preview-concept">
              <b>{c.term}</b>：{c.explanation}
            </div>
          ))}
        </div>
      )}

      {card.openQuestions.length > 0 && (
        <div className="ai-preview-section">
          <div className="ai-preview-label">{t("Still open")}</div>
          <ul className="ai-preview-questions">
            {card.openQuestions.map((q) => (
              <li key={q}>{q}</li>
            ))}
          </ul>
        </div>
      )}

      <div className="ai-preview-foot">
        <span className="ai-guide-link" onClick={jump}>
          {t("Continue where I left off")}
        </span>
        <span className="ai-preview-spacer"></span>
        <span
          className="ai-preview-muted"
          onClick={() => {
            ConfigService.setReaderConfig(RESUME_CARD_KEY, "no");
            setCard(null);
            toast(
              t(
                "Resume card turned off. You can turn it on again in Settings > AI"
              )
            );
          }}
        >
          {t("Don't show again")}
        </span>
      </div>
    </div>
  );
};

export default ResumeCardView;
