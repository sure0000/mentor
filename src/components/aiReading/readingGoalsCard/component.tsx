import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import toast from "react-hot-toast";
import { useAppStore } from "../../../store/useAppStore";
import { BookIndex } from "../../../utils/aiReading/indexText";
import { BookGuide } from "../../../utils/aiReading/bookGuide";
import {
  AiTaskError,
  AI_TASK_ERROR_KEYS,
  RunningTask,
  hasAiBackend,
} from "../../../utils/aiReading/chapterPointsService";
import {
  READING_PURPOSES,
  ReadingGoals,
  ReadingPurpose,
} from "../../../utils/aiReading/readingGoals";
import {
  deleteReadingGoals,
  generateReadingGoals,
  isGoalsStale,
} from "../../../utils/aiReading/readingGoalsService";
import { summarizeGoalProgress } from "../../../utils/aiReading/chapterReflection";
import { loadAllReflections } from "../../../utils/aiReading/chapterReflectionService";
import { LEVEL_LABEL_KEYS } from "../readingCompanion/labels";
import "../chapterReflection/chapterReflection.css";
import "./readingGoalsCard.css";

interface ReadingGoalsCardProps {
  index: BookIndex;
  guide: BookGuide;
  goals: ReadingGoals | null;
  onChange: (goals: ReadingGoals | null) => void;
  onJump: (docIndex: number) => void;
}

export const PURPOSE_LABEL_KEYS: Record<ReadingPurpose, string> = {
  overview: "Get the gist",
  master: "Master it",
  solve: "Solve a problem",
};

/** AI 伴读 v2：阅读目标与引导问题（F1），显示在全书导读顶部 */
const ReadingGoalsCard = ({
  index,
  guide,
  goals,
  onChange,
  onJump,
}: ReadingGoalsCardProps) => {
  const { t } = useTranslation();
  const currentBook = useAppStore((s) => s.book.currentBook);
  const [isEditing, setIsEditing] = useState(!goals);
  const [purpose, setPurpose] = useState<ReadingPurpose>(
    goals?.purpose || "master"
  );
  const [userQuestion, setUserQuestion] = useState(goals?.userQuestion || "");
  const [isRunning, setIsRunning] = useState(false);
  const running = useRef<RunningTask | null>(null);

  useEffect(() => () => running.current?.cancel(), []);

  const titleOf = (docIndex: number) =>
    index.chapters.find((c) => c.docIndex === docIndex)?.title ||
    String(docIndex);

  const handleGenerate = async () => {
    if (!hasAiBackend()) {
      toast.error(t("AI_GUIDE_NO_SERVICE"));
      return;
    }
    setIsRunning(true);
    try {
      const next = await generateReadingGoals({
        bookTitle: currentBook?.name || "",
        index,
        guide,
        purpose,
        userQuestion,
        onRunning: (task) => (running.current = task),
      });
      onChange(next);
      setIsEditing(false);
    } catch (e) {
      if (e instanceof AiTaskError && e.code === "cancelled") return;
      toast.error(
        e instanceof AiTaskError ? t(AI_TASK_ERROR_KEYS[e.code]) : String(e)
      );
    } finally {
      running.current = null;
      setIsRunning(false);
    }
  };

  const handleClear = () => {
    deleteReadingGoals(index.bookKey);
    onChange(null);
    setIsEditing(true);
  };

  if (isEditing || !goals) {
    return (
      <div className="ai-points-section ai-goals-card">
        <div className="ai-points-label">{t("My reading goal")}</div>
        <div className="ai-guide-hint">{t("AI_GOALS_INTRO")}</div>
        <div className="ai-rc-segmented ai-goals-purposes">
          {READING_PURPOSES.map((p) => (
            <span
              key={p}
              className={
                "ai-rc-segmented-item" +
                (purpose === p ? " ai-rc-segmented-active" : "")
              }
              onClick={() => !isRunning && setPurpose(p)}
            >
              {t(PURPOSE_LABEL_KEYS[p])}
            </span>
          ))}
        </div>
        <textarea
          className="ai-goals-input"
          rows={2}
          value={userQuestion}
          disabled={isRunning}
          placeholder={t("What do you want to get from this book? (optional)")}
          onChange={(e) => setUserQuestion(e.target.value)}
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
                onClick={handleGenerate}
              >
                {t("Generate guiding questions")}
              </span>
              {goals && (
                <span
                  className="ai-guide-link"
                  onClick={() => setIsEditing(false)}
                >
                  {t("Cancel")}
                </span>
              )}
            </>
          )}
        </div>
      </div>
    );
  }

  const stale = isGoalsStale(goals, guide);
  // F8：各章复述中对引导问题的回答，汇总到每个问题上（只读缓存）
  const progress = summarizeGoalProgress(goals, loadAllReflections(index));

  return (
    <div className="ai-points-section ai-goals-card">
      <div className="ai-points-label">
        {t("My reading goal")} · {t(PURPOSE_LABEL_KEYS[goals.purpose])}
      </div>
      {goals.userQuestion && (
        <div className="ai-goals-user-question">“{goals.userQuestion}”</div>
      )}
      <div className="ai-goals-subtitle">{t("Read with these questions")}</div>
      <ol className="ai-goals-questions">
        {goals.questions.map((q, qi) => (
          <li key={q.id}>
            <div>
              {q.text}{" "}
              {progress[qi].level !== "none" && (
                <span
                  className={
                    "ai-refl-level ai-refl-level-" + progress[qi].level
                  }
                >
                  {t(LEVEL_LABEL_KEYS[progress[qi].level])}
                </span>
              )}
            </div>
            {progress[qi].answers.map((a) => (
              <div key={a.docIndex} className="ai-guide-hint ai-goals-answer">
                <span
                  className="ai-guide-link"
                  onClick={() => onJump(a.docIndex)}
                >
                  {a.chapterTitle}
                </span>
                ：{a.note}
              </div>
            ))}
            {q.docIndexes.length > 0 && (
              <div className="ai-goals-chapters">
                {q.docIndexes.map((d) => (
                  <span
                    key={d}
                    className="ai-guide-link"
                    onClick={() => onJump(d)}
                    title={t("Jump to this chapter")}
                  >
                    {titleOf(d)}
                  </span>
                ))}
              </div>
            )}
          </li>
        ))}
      </ol>
      <div className="ai-goals-actions">
        {stale && (
          <span className="ai-guide-hint">
            {t("The book overview was regenerated")}
          </span>
        )}
        <span className="ai-guide-link" onClick={() => setIsEditing(true)}>
          {stale ? t("Update") : t("Change goal")}
        </span>
        <span className="ai-guide-link" onClick={handleClear}>
          {t("Clear")}
        </span>
      </div>
    </div>
  );
};

export default ReadingGoalsCard;
