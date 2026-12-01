import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import toast from "react-hot-toast";
import { useAppStore } from "../../../store/useAppStore";
import { vexComfirmAsync } from "../../../utils/common";
import { BookIndex } from "../../../utils/aiReading/indexText";
import { BookGuide } from "../../../utils/aiReading/bookGuide";
import {
  GuideJobState,
  estimateBookGuide,
  isGuideStale,
  loadBookGuide,
  pauseGuideJob,
  startGuideJob,
  subscribeGuideJob,
} from "../../../utils/aiReading/bookGuideService";
import {
  AiTaskError,
  AI_TASK_ERROR_KEYS,
  hasAiBackend,
} from "../../../utils/aiReading/chapterPointsService";
import { jumpToChapter } from "../../../utils/aiReading/readerAdapter";
import {
  ReadingGoals,
  collectConceptUsages,
  effectiveAdvice,
} from "../../../utils/aiReading/readingGoals";
import { loadReadingGoals } from "../../../utils/aiReading/readingGoalsService";
import { loadChapterPoints } from "../../../utils/aiReading/chapterPointsService";
import { loadChapterMarks } from "../../../utils/aiReading/readingMarksService";
import {
  ProfileJobState,
  cancelProfileJob,
  getCompanionSource,
  getProfileJob,
  loadBookProfile,
  startProfileJob,
  subscribeProfileJob,
} from "../../../utils/aiReading/bookProfileService";
import { estimateProfileCost, profileChapters } from "../../../utils/aiReading/bookProfile";
import { profileJobText } from "../readingCompanion/profileJobText";
import "../chapterPreview/chapterPreview.css";
import "../qaAnswer/qaAnswer.css";
import "../chapterPoints/chapterPoints.css";
import "./bookOverview.css";

interface BookOverviewProps {
  index: BookIndex;
  onBack: () => void;
  onOpenChapter: (docIndex: number) => void;
}

const usd = (n: number) =>
  n < 0 ? "$?" : `$${n.toFixed(n === 0 ? 2 : n < 0.01 ? 4 : n < 0.1 ? 3 : 2)}`;

/** AI 伴读：全书导读（FR-SUM-04/07） */
const BookOverview = ({ index, onBack, onOpenChapter }: BookOverviewProps) => {
  const { t } = useTranslation();
  const currentBook = useAppStore((s) => s.book.currentBook);
  const htmlBook = useAppStore((s) => s.reader.htmlBook);
  const [guide, setGuide] = useState<BookGuide | null>(() =>
    loadBookGuide(index.bookKey)
  );
  const [jobState, setJobState] = useState<GuideJobState | null>(null);
  const [profileJob, setProfileJob] = useState<ProfileJobState | null>(() =>
    getProfileJob(index.bookKey)
  );
  // 本书伴读来源：知识模式下导读凭模型对本书的了解一次生成，不逐章读原文
  const [source, setSource] = useState(() => getCompanionSource(index));
  // 阅读目标在「全书」标签单独设置；这里只用于按目标调整核心 / 可略读
  const [goals] = useState<ReadingGoals | null>(() =>
    loadReadingGoals(index.bookKey)
  );
  const [openConcept, setOpenConcept] = useState("");

  useEffect(
    () =>
      subscribeGuideJob((s) => {
        const mine = s && s.bookKey === index.bookKey ? s : null;
        setJobState(mine);
        if (mine?.phase === "done") setGuide(loadBookGuide(index.bookKey));
      }),
    [index.bookKey]
  );

  useEffect(
    () =>
      subscribeProfileJob((s) => {
        const mine = s && s.bookKey === index.bookKey ? s : null;
        setProfileJob(mine);
        setSource(getCompanionSource(index));
        if (mine?.phase === "done") setGuide(loadBookGuide(index.bookKey));
      }),
    [index]
  );

  const isProfileRunning =
    profileJob?.phase === "identify" || profileJob?.phase === "profile";
  const isRunning =
    jobState?.phase === "chapters" ||
    jobState?.phase === "summary" ||
    isProfileRunning;
  const isKnowledge = source !== "text";

  const handleStartProfile = async () => {
    if (!hasAiBackend()) {
      toast.error(t("AI_GUIDE_NO_SERVICE"));
      return;
    }
    const count = profileChapters(index).length;
    if (count === 0) {
      toast.error(t("No chapter has enough text to analyze"));
      return;
    }
    const est = estimateProfileCost(count);
    const message =
      `<b>${t("Generate book overview")}</b><br/><br/>` +
      `${t("AI_PROFILE_ESTIMATE_INTRO")}` +
      `<br/><br/>${t("Chapters")}: ${count}` +
      `<br/>${t("AI calls")}: ${est.calls}` +
      `<br/>${t("Characters to send")}: ${Math.round(est.chars / 1000)}k` +
      `<br/>${t("Estimated cost")}: $${est.costLow.toFixed(3)} – $${est.costHigh.toFixed(2)}`;
    const ok = await vexComfirmAsync(message, "Start", "Cancel");
    if (!ok) return;
    startProfileJob(
      {
        name: currentBook?.name || "",
        author: currentBook?.author,
        publisher: currentBook?.publisher,
      },
      index
    );
  };

  const handleStart = async () => {
    if (!hasAiBackend()) {
      toast.error(t("AI_GUIDE_NO_SERVICE"));
      return;
    }
    const est = estimateBookGuide(index);
    if (est.chapters === 0) {
      toast.error(t("No chapter has enough text to analyze"));
      return;
    }
    const message =
      `<b>${t("Generate book overview")}</b><br/><br/>` +
      `${t("Chapters to analyze")}: ${est.chapters}` +
      (est.cached ? `（${t("already done")} ${est.cached}）` : "") +
      `<br/>${t("AI calls")}: ${est.calls}` +
      `<br/>${t("Characters to send")}: ${Math.round(est.chars / 1000)}k` +
      `<br/>${t("Estimated cost")}: $${est.costLow.toFixed(2)} – $${est.costHigh.toFixed(2)}` +
      `<br/><br/><span style="opacity:.7;font-size:13px">${t(
        "AI_GUIDE_ESTIMATE_NOTE"
      )}</span>`;
    const ok = await vexComfirmAsync(message, "Start", "Cancel");
    if (!ok) return;
    startGuideJob(currentBook?.name || "", index).catch((e) =>
      toast.error(e instanceof Error ? e.message : String(e))
    );
  };

  const jump = async (docIndex: number) => {
    const chapter = index.chapters.find((c) => c.docIndex === docIndex);
    if (!chapter || !htmlBook?.rendition) return;
    try {
      await jumpToChapter(htmlBook.rendition, chapter);
    } catch (e) {
      toast.error(t("Jump failed"));
    }
  };

  const errorText = (e?: Error) => {
    if (!e) return "";
    if (e instanceof AiTaskError) {
      return t(AI_TASK_ERROR_KEYS[e.code]);
    }
    return e.message;
  };

  const renderJob = () => {
    if (!jobState) return null;
    const { phase, done, total, currentTitle, spentUsd } = jobState;
    return (
      <div className="ai-overview-job">
        {isRunning && <span className="icon-loading ai-guide-spin"></span>}
        <span>
          {phase === "summary"
            ? t("Writing the book overview...")
            : phase === "paused"
              ? t("Paused")
              : phase === "error"
                ? errorText(jobState.error)
                : phase === "done"
                  ? t("Done")
                  : `${t("Reading chapters")} ${done}/${total}` +
                    (currentTitle ? ` · ${currentTitle}` : "")}
        </span>
        <span className="ai-guide-hint">
          {t("Spent")} {usd(spentUsd)}
        </span>
        {isRunning && (
          <span className="ai-guide-link" onClick={pauseGuideJob}>
            {t("Pause")}
          </span>
        )}
        {(phase === "paused" || phase === "error") && (
          <span
            className="ai-guide-link"
            onClick={() =>
              startGuideJob(currentBook?.name || "", index).catch((e) =>
                toast.error(e instanceof Error ? e.message : String(e))
              )
            }
          >
            {t("Continue")}
          </span>
        )}
      </div>
    );
  };

  const stale = guide && !isRunning ? isGuideStale(index, guide) : false;

  // 知识模式：书外背景（写作背景、思想渊源、主要批评、相关书目）
  const renderContext = () => {
    const ctx = loadBookProfile(index)?.context;
    if (!ctx) return null;
    const lists: { label: string; items: string[] }[] = [
      { label: t("Intellectual roots"), items: ctx.influences },
      { label: t("Main critiques"), items: ctx.critiques },
      { label: t("Related books"), items: ctx.related },
    ].filter((l) => l.items.length > 0);
    if (!ctx.background && lists.length === 0) return null;
    return (
      <div className="ai-points-section ai-qa-extra">
        <div className="ai-qa-extra-label">{t("Background (not from the book)")}</div>
        {ctx.background && <div>{ctx.background}</div>}
        {lists.map((l) => (
          <div key={l.label} className="ai-overview-context">
            <div className="ai-points-label">{l.label}</div>
            <ul className="ai-preview-questions">
              {l.items.map((x) => (
                <li key={x}>{x}</li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    );
  };

  // F6 概念演变：只读已有的本章要点 / 章节标注缓存，不调用 AI
  const conceptUsages = (term: string) =>
    collectConceptUsages(
      term,
      (guide?.chapters || []).map((entry) => {
        const chapter = index.chapters.find(
          (c) => c.docIndex === entry.docIndex
        );
        return {
          docIndex: entry.docIndex,
          title: entry.title,
          points: chapter ? loadChapterPoints(index.bookKey, chapter) : null,
          marks: chapter ? loadChapterMarks(index.bookKey, chapter) : null,
        };
      })
    );

  return (
    <div className="ai-overview-container">
      <div className="ai-points-header">
        <span className="ai-guide-link" onClick={onBack}>
          ← {t("Whole book")}
        </span>
        <b>{t("Book overview")}</b>
      </div>

      {renderJob()}

      {profileJob && profileJob.phase !== "done" && (
        <div className="ai-overview-job">
          {isProfileRunning && <span className="icon-loading ai-guide-spin"></span>}
          <span>{profileJobText(t, profileJob)}</span>
          {isProfileRunning && (
            <span
              className="ai-guide-link"
              onClick={() => cancelProfileJob(index.bookKey)}
            >
              {t("Stop")}
            </span>
          )}
        </div>
      )}
      {profileJob?.phase === "done" && profileJob.unfamiliar && !guide && (
        <div className="ai-overview-job">{t("AI_PROFILE_UNFAMILIAR")}</div>
      )}

      {!guide && !jobState && !isProfileRunning && (
        <div className="ai-points-empty">
          <div className="ai-guide-hint" style={{ textAlign: "center" }}>
            {isKnowledge
              ? t("AI_PROFILE_OVERVIEW_INTRO")
              : t("AI_GUIDE_OVERVIEW_INTRO")}
          </div>
          <div
            className="ai-points-button"
            onClick={isKnowledge ? handleStartProfile : handleStart}
          >
            {t("Generate book overview")}
          </div>
        </div>
      )}

      {guide && (
        <div className="ai-points-body">
          {guide.source === "knowledge" && (
            <div className="ai-guide-hint ai-overview-source">
              <span className="ai-knowledge-badge">{t("From model knowledge")}</span>{" "}
              {t("AI_PROFILE_SOURCE_HINT")}
            </div>
          )}
          <div className="ai-points-section">
            <div className="ai-points-label">
              {t("Main thread of the book")}
            </div>
            <div className="ai-overview-mainline">{guide.mainline}</div>
          </div>

          <div className="ai-points-section">
            <div className="ai-points-label">{t("Chapter map")}</div>
            <div className="ai-overview-chapters">
              {guide.chapters.map((entry) => {
                const a = effectiveAdvice(entry.docIndex, guide, goals);
                const c = { ...entry, advice: a.advice, reason: a.reason };
                return (
                  <div key={c.docIndex} className="ai-overview-chapter">
                    <div className="ai-overview-chapter-head">
                      <span
                        className="ai-overview-chapter-title"
                        onClick={() => jump(c.docIndex)}
                        title={t("Jump to this chapter")}
                      >
                        {c.title}
                      </span>
                      {c.advice && (
                        <span
                          className={
                            "ai-overview-badge ai-overview-badge-" + c.advice
                          }
                          title={c.reason}
                        >
                          {c.advice === "core" ? t("Core") : t("Skimmable")}
                          {a.fromGoal ? " · " + t("for your goal") : ""}
                        </span>
                      )}
                      <span
                        className="ai-guide-link"
                        onClick={() => onOpenChapter(c.docIndex)}
                      >
                        {t("Open chapter companion")}
                      </span>
                    </div>
                    <div className="ai-overview-chapter-summary">{c.summary}</div>
                    {c.advice && c.reason && (
                      <div className="ai-guide-hint">{c.reason}</div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {guide.concepts.length > 0 && (
            <div className="ai-points-section">
              <div className="ai-points-label">{t("Core concepts")}</div>
              <table className="ai-overview-concepts">
                <tbody>
                  {guide.concepts.map((c, i) => {
                    const first = index.chapters.find(
                      (ch) => ch.docIndex === c.firstDocIndex
                    );
                    const isOpen = openConcept === c.term;
                    const usages = isOpen ? conceptUsages(c.term) : [];
                    return (
                      <tr key={i}>
                        <td>
                          <b
                            className="ai-overview-concept-term"
                            onClick={() => setOpenConcept(isOpen ? "" : c.term)}
                            title={t(
                              "How this concept develops across chapters"
                            )}
                          >
                            {c.term}
                          </b>
                        </td>
                        <td>
                          {c.explanation}
                          {isOpen && (
                            <div className="ai-overview-usages">
                              {usages.length === 0 ? (
                                <div className="ai-guide-hint">
                                  {t("AI_CONCEPT_USAGES_EMPTY")}
                                </div>
                              ) : (
                                usages.map((u) => (
                                  <div
                                    key={u.docIndex}
                                    className="ai-overview-usage"
                                  >
                                    <span
                                      className="ai-guide-link"
                                      onClick={() => jump(u.docIndex)}
                                    >
                                      {u.chapterTitle}
                                    </span>
                                    <span>{u.explanation}</span>
                                  </div>
                                ))
                              )}
                            </div>
                          )}
                        </td>
                        <td>
                          {first ? (
                            <span
                              className="ai-guide-link"
                              onClick={() => jump(first.docIndex)}
                              title={t("First appears in")}
                            >
                              {first.title}
                            </span>
                          ) : (
                            <span className="ai-guide-hint">—</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {guide.readingOrder && (
            <div className="ai-points-section">
              <div className="ai-points-label">{t("Reading suggestions")}</div>
              <div>{guide.readingOrder}</div>
            </div>
          )}

          {guide.source === "knowledge" && renderContext()}

          <div className="ai-points-footer">
            <span className="ai-guide-hint">
              {t("Total cost")} {usd(guide.costUsd)}
              {stale
                ? " · " + t("Some chapter key points were regenerated")
                : ""}
            </span>
            {!isRunning && (
              <span
                className="ai-guide-link"
                onClick={isKnowledge ? handleStartProfile : handleStart}
              >
                {stale ? t("Update overview") : t("Regenerate overview")}
              </span>
            )}
          </div>
        </div>
      )}

    </div>
  );
};

export default BookOverview;
