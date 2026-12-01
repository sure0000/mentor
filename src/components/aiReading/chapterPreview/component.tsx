import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import toast from "react-hot-toast";
import { isElectron } from "react-device-detect";
import { ConfigService } from "../../../assets/lib/kookit-extra-browser.min";
import { useAppStore } from "../../../store/useAppStore";
import { loadCachedIndex } from "../../../utils/aiReading/bookIndex";
import { MIN_ANALYZE_CHARS } from "../../../utils/aiReading/bookGuide";
import type { ChapterPreview as Preview } from "../../../utils/aiReading/readingGoals";
import { loadChapterPreview } from "../../../utils/aiReading/bookProfileService";
import {
  getCurrentDocIndex,
  jumpToChapter,
  onReaderPositionChange,
} from "../../../utils/aiReading/readerAdapter";
import {
  CHAPTER_PREVIEW_KEY,
  isChapterEndOpen,
  requestOpenChapterPoints,
  subscribeChapterEndOpen,
} from "../../../utils/aiReading/guideNav";
import {
  chapterSeedsFor,
  loadInteractions,
  updateInteractions,
} from "../../../utils/aiReading/interactionsService";
import { PredictSeed, predictionText, withPrediction } from "../../../utils/aiReading/interactions";
import type { BookIndex } from "../../../utils/aiReading/indexText";
import "../peerSummaryCard/peerSummaryCard.css";
import "../chapterQuiz/chapterQuiz.css";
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
  /** v3 I-A：进章预测（知识模式、档案里有种子时） */
  const [predict, setPredict] = useState<{ chapterKey: number; seed: PredictSeed; mine: string } | null>(null);
  const [isWriting, setIsWriting] = useState(false);
  const [draft, setDraft] = useState("");
  /** 章末卡片打开时先不显示，关掉后再出现 */
  const [isHeld, setIsHeld] = useState(isChapterEndOpen());
  const indexRef = useRef<BookIndex | null>(null);

  useEffect(() => subscribeChapterEndOpen(setIsHeld), []);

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
      const next = loadChapterPreview(index, chapter);
      setPreview(next);
      setIsWriting(false);
      setDraft("");
      const seeds = next ? chapterSeedsFor(index, now) : null;
      setPredict(
        seeds?.predict
          ? {
              chapterKey: seeds.chapterKey,
              seed: seeds.predict,
              mine: predictionText(
                seeds.predict,
                loadInteractions(index.bookKey).predictions[seeds.chapterKey]
              ),
            }
          : null
      );
    };
    return onReaderPositionChange(rendition, onChange);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [htmlBook, currentBook?.key]);

  if (!preview || isHeld) return null;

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

  const savePrediction = (choice: number, text = "") => {
    if (!predict || !index) return;
    updateInteractions(index.bookKey, (s) =>
      withPrediction(s, predict.chapterKey, { choice, text, at: Date.now() })
    );
    const mine = choice >= 0 ? predict.seed.options[choice] : text.trim();
    setPredict({ ...predict, mine });
    setIsWriting(false);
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

      {/* 有预测题时问题已在预测里 */}
      {preview.question && !predict && (
        <div className="ai-preview-section">
          <div className="ai-preview-label">{t("This chapter answers")}</div>
          <div>{preview.question}</div>
        </div>
      )}

      {predict && (
        <div className="ai-preview-section">
          <div className="ai-preview-label">
            {t("Make a guess first")}{" "}
            <span className="ai-knowledge-badge">{t("From model knowledge")}</span>
          </div>
          <div className="ai-quiz-stem">{predict.seed.question}</div>
          {predict.mine ? (
            <div className="ai-guide-hint">
              {t("Your guess")}：{predict.mine} · {t("We'll compare it with the author's answer at the end of the chapter")}
            </div>
          ) : isWriting ? (
            <>
              <textarea
                className="ai-quiz-input"
                rows={2}
                autoFocus
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
              />
              <div className="ai-preview-foot" style={{ borderTop: "none", marginTop: 2 }}>
                <span className="ai-preview-spacer"></span>
                <span className="ai-preview-muted" onClick={() => setIsWriting(false)}>
                  {t("Cancel")}
                </span>
                &nbsp;&nbsp;
                <span
                  className="ai-guide-link"
                  onClick={() => draft.trim() && savePrediction(-1, draft)}
                >
                  {t("Save")}
                </span>
              </div>
            </>
          ) : (
            <div className="ai-quiz-options">
              {predict.seed.options.map((option, i) => (
                <div key={option} className="ai-quiz-option" onClick={() => savePrediction(i)}>
                  {option}
                </div>
              ))}
              <span className="ai-preview-muted" onClick={() => setIsWriting(true)}>
                {t("Write my own")}
              </span>
            </div>
          )}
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

      {preview.hardSpots.length > 0 && (
        <div className="ai-preview-section">
          <div className="ai-preview-label">
            {t("Where readers often get stuck")} <span className="ai-knowledge-badge">{t("From model knowledge")}</span>
          </div>
          <ul className="ai-preview-questions">
            {preview.hardSpots.map((d) => (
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
