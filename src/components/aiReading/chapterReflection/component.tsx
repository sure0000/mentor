import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import toast from "react-hot-toast";
import { useAppStore } from "../../../store/useAppStore";
import { BookIndex, IndexChapter } from "../../../utils/aiReading/indexText";
import { ChapterMarks } from "../../../utils/aiReading/readingMarks";
import {
  ChapterReflection,
  FeedbackItem,
  MIN_SUMMARY_CHARS,
  compareHighlights,
} from "../../../utils/aiReading/chapterReflection";
import {
  generateChapterReflection,
  loadChapterReflection,
} from "../../../utils/aiReading/chapterReflectionService";
import { loadReadingGoals } from "../../../utils/aiReading/readingGoalsService";
import {
  AiTaskError,
  RunningTask,
  hasAiBackend,
} from "../../../utils/aiReading/chapterPointsService";
import { takePendingRecap } from "../../../utils/aiReading/guideNav";
import { errorText } from "../chapterCompanion/component";
import { LEVEL_LABEL_KEYS } from "../readingCompanion/labels";
import "../readingGoalsCard/readingGoalsCard.css";
import "../chapterPreview/chapterPreview.css";
import "./chapterReflection.css";

interface ChapterReflectionProps {
  index: BookIndex;
  chapter: IndexChapter;
  marks: ChapterMarks | null;
  onJump: (quote: string) => void;
}

/**
 * AI 伴读 v2：本章的「我的划线」对比（F9）与章末复述反馈（F7 / F8），显示在章节伴读底部。
 * 复述可选，不打分；划线对比纯本地计算。
 */
const ChapterReflectionCard = ({
  index,
  chapter,
  marks,
  onJump,
}: ChapterReflectionProps) => {
  const { t } = useTranslation();
  const currentBook = useAppStore((s) => s.book.currentBook);
  const highlights = useAppStore((s) => s.reader.highlights);
  const notes = useAppStore((s) => s.reader.notes);
  const [reflection, setReflection] = useState<ChapterReflection | null>(() =>
    loadChapterReflection(index.bookKey, chapter)
  );
  const [isEditing, setIsEditing] = useState(false);
  const [summary, setSummary] = useState("");
  const [isRunning, setIsRunning] = useState(false);
  const [error, setError] = useState("");
  const running = useRef<RunningTask | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setReflection(loadChapterReflection(index.bookKey, chapter));
    setIsEditing(false);
    setError("");
    // 从「读完一章」提示进入：滚到复述区并聚焦输入框
    if (takePendingRecap(chapter.docIndex)) {
      setIsEditing(true);
      setTimeout(() => {
        rootRef.current?.scrollIntoView({ block: "start", behavior: "smooth" });
        inputRef.current?.focus();
      }, 50);
    }
    return () => running.current?.cancel();
  }, [index.bookKey, chapter.docIndex]);

  // F9：本章的用户划线 / 笔记（chapterIndex 即 chapterDocIndex）
  const comparison = useMemo(() => {
    const mine = [...highlights, ...notes]
      .filter(
        (n) =>
          n.bookKey === index.bookKey && n.chapterIndex === chapter.docIndex
      )
      .map((n) => n.text);
    return compareHighlights(mine, marks);
  }, [highlights, notes, index.bookKey, chapter.docIndex, marks]);

  const questions = loadReadingGoals(index.bookKey)?.questions || [];

  const handleSubmit = async () => {
    if (!hasAiBackend()) {
      toast.error(t("AI_GUIDE_NO_SERVICE"));
      return;
    }
    if (summary.trim().length < MIN_SUMMARY_CHARS) {
      toast(t("Write at least one full sentence"));
      return;
    }
    setIsRunning(true);
    setError("");
    try {
      const next = await generateChapterReflection({
        bookTitle: currentBook?.name || "",
        index,
        chapter,
        summary,
        onRunning: (task) => (running.current = task),
      });
      setReflection(next);
      setIsEditing(false);
    } catch (e) {
      if (!(e instanceof AiTaskError && e.code === "cancelled"))
        setError(errorText(t, e));
    } finally {
      running.current = null;
      setIsRunning(false);
    }
  };

  const renderItems = (label: string, items: FeedbackItem[], cls: string) =>
    items.length > 0 && (
      <div className={"ai-refl-group " + cls}>
        <div className="ai-preview-label">{label}</div>
        {items.map((it, i) => (
          <div key={i} className="ai-refl-item">
            <div>{it.text}</div>
            {it.quote && (
              <div
                className={
                  "ai-refl-quote" +
                  (it.verified ? "" : " ai-points-quote-missing")
                }
                onClick={() => it.verified && onJump(it.quote)}
                title={
                  it.verified
                    ? t("Jump to this passage")
                    : t("Not located in the original text")
                }
              >
                {it.verified ? "" : "⚠ "}“{it.quote}”
              </div>
            )}
          </div>
        ))}
      </div>
    );

  const showComparison =
    !!marks &&
    (comparison.highlightCount > 0 || comparison.missedIdeas.length > 0);

  return (
    <div ref={rootRef}>
      {showComparison && (
        <div className="ai-points-section">
          <div className="ai-points-label">{t("My highlights")}</div>
          {comparison.highlightCount === 0 ? (
            <div className="ai-guide-hint">{t("AI_HIGHLIGHTS_NONE")}</div>
          ) : (
            <div className="ai-guide-hint">
              {t("Highlights in this chapter")}: {comparison.highlightCount} ·{" "}
              {t("Core ideas you highlighted")}:{" "}
              {comparison.matchedIdeas.length}
            </div>
          )}
          {comparison.missedIdeas.length > 0 && (
            <>
              <div className="ai-preview-label ai-refl-sub">
                {t("Core ideas you have not highlighted")}
              </div>
              {comparison.missedIdeas.map((q) => (
                <div
                  key={q}
                  className="ai-refl-quote"
                  onClick={() => onJump(q)}
                  title={t("Jump to this passage")}
                >
                  “{q}”
                </div>
              ))}
            </>
          )}
        </div>
      )}

      <div className="ai-points-section">
        <div className="ai-points-label">{t("Recap this chapter")}</div>
        {!reflection && !isEditing && (
          <div className="ai-refl-intro">
            <span className="ai-guide-hint">{t("AI_RECAP_INTRO")}</span>
            <span className="ai-guide-link" onClick={() => setIsEditing(true)}>
              {t("Write a recap")}
            </span>
          </div>
        )}

        {isEditing && (
          <>
            {questions.length > 0 && (
              <div className="ai-guide-hint">{t("AI_RECAP_GOALS_HINT")}</div>
            )}
            <textarea
              ref={inputRef}
              className="ai-goals-input"
              rows={4}
              value={summary}
              disabled={isRunning}
              placeholder={t("In your own words, what did this chapter say?")}
              onChange={(e) => setSummary(e.target.value)}
            />
            <div className="ai-goals-actions">
              {isRunning ? (
                <>
                  <span>
                    <span className="icon-loading ai-guide-spin"></span>{" "}
                    {t("Thinking...")}
                  </span>
                  <span
                    className="ai-guide-link"
                    onClick={() => running.current?.cancel()}
                  >
                    {t("Stop")}
                  </span>
                </>
              ) : (
                <>
                  <span
                    className="ai-points-button ai-goals-button"
                    onClick={handleSubmit}
                  >
                    {t("Get feedback")}
                  </span>
                  <span
                    className="ai-guide-link"
                    onClick={() => setIsEditing(false)}
                  >
                    {t("Cancel")}
                  </span>
                </>
              )}
            </div>
            {error && <div className="ai-points-error">{error}</div>}
          </>
        )}

        {reflection && !isEditing && (
          <div className="ai-refl-result">
            <div className="ai-refl-summary">“{reflection.summary}”</div>
            {reflection.comment && (
              <div className="ai-refl-comment">{reflection.comment}</div>
            )}
            {renderItems(
              t("What you got right"),
              reflection.covered,
              "ai-refl-covered"
            )}
            {renderItems(
              t("What you missed"),
              reflection.missed,
              "ai-refl-missed"
            )}
            {renderItems(
              t("Worth a second look"),
              reflection.misread,
              "ai-refl-misread"
            )}
            {reflection.goalProgress.some((g) => g.level !== "none") && (
              <div className="ai-refl-group">
                <div className="ai-preview-label">
                  {t("Guiding questions in this chapter")}
                </div>
                {reflection.goalProgress
                  .filter((g) => g.level !== "none")
                  .map((g) => (
                    <div key={g.goalId} className="ai-refl-item">
                      <span
                        className={"ai-refl-level ai-refl-level-" + g.level}
                      >
                        {t(LEVEL_LABEL_KEYS[g.level])}
                      </span>{" "}
                      {questions.find((q) => q.id === g.goalId)?.text ||
                        g.goalId}
                      {g.note && <div className="ai-guide-hint">{g.note}</div>}
                    </div>
                  ))}
              </div>
            )}
            <div className="ai-goals-actions">
              <span
                className="ai-guide-link"
                onClick={() => {
                  setSummary(reflection.summary);
                  setIsEditing(true);
                }}
              >
                {t("Recap again")}
              </span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default ChapterReflectionCard;
