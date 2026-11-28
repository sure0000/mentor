import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import toast from "react-hot-toast";
import { useAppStore } from "../../../store/useAppStore";
import { vexComfirmAsync } from "../../../utils/common";
import {
  IndexCancelledError,
  IndexProgress,
  cancelIndexing,
  clearBookAiCache,
  getBookIndex,
  isIndexing,
  loadCachedIndex,
} from "../../../utils/aiReading/bookIndex";
import { BookIndex, isExtractableBook } from "../../../utils/aiReading/indexText";
import {
  getCurrentDocIndex,
  onReaderPositionChange,
} from "../../../utils/aiReading/readerAdapter";
import { hasAiBackend } from "../../../utils/aiReading/chapterPointsService";
import {
  FocusRequest,
  MarksJobState,
  MarksLanguage,
  MarksRenderScope,
  estimateBookMarks,
  isChapterTaskRunning,
  getMarksLanguage,
  getMarksRenderScope,
  isFocusMode,
  setFocusMode,
  loadChapterMarks,
  markableChapters,
  pauseMarksJob,
  setMarksLanguage,
  setMarksRenderScope,
  startMarksJob,
  subscribeChapterTasks,
  subscribeFocusAnnotation,
  subscribeMarksChanged,
  subscribeMarksJob,
  takePendingFocus,
} from "../../../utils/aiReading/readingMarksService";
import {
  GuideJobState,
  loadBookGuide,
  subscribeGuideJob,
} from "../../../utils/aiReading/bookGuideService";
import {
  subscribeOpenChapter,
  takePendingChapter,
} from "../../../utils/aiReading/guideNav";
import ChapterCompanion, { KindCounts, errorText } from "../chapterCompanion/component";
import BookOverview from "../bookOverview";
import { exportReadingNotes } from "../../../utils/aiReading/readingReviewService";
import "../bookGuide/bookGuide.css";
import "../bookOverview/bookOverview.css";
import "../chapterPoints/chapterPoints.css";
import "./readingCompanion.css";

const SCOPES: { key: Exclude<MarksRenderScope, "off">; label: string }[] = [
  { key: "book", label: "Whole book" },
  { key: "chapter", label: "By chapter" },
];

const LANGUAGES: { key: MarksLanguage; label: string }[] = [
  { key: "zh", label: "Chinese" },
  { key: "book", label: "Same as book" },
];

/** 关闭书页标注前的范围，重新打开时恢复（模块内，不持久化） */
let lastOnScope: Exclude<MarksRenderScope, "off"> = "book";

const INDEX_ERROR_KEYS: Record<string, string> = {
  "unsupported-format": "This format does not support full-book text extraction",
  "book-file-missing": "Book file not found",
  "already-running": "Indexing is already running",
};

const formatChars = (n: number) => (n >= 10000 ? (n / 10000).toFixed(1) + "万" : String(n));

const usd = (n: number) => (n < 0 ? "$?" : `$${n.toFixed(n < 0.1 ? 3 : 2)}`);

/**
 * AI 伴读：全书索引、全书导读，以及术语 / 核心观点标注 + 注脚，
 * 按章节或全书渲染到书页
 */
const ReadingCompanion = () => {
  const { t } = useTranslation();
  const currentBook = useAppStore((s) => s.book.currentBook);
  const htmlBook = useAppStore((s) => s.reader.htmlBook);
  const highlights = useAppStore((s) => s.reader.highlights);
  const notes = useAppStore((s) => s.reader.notes);
  const [index, setIndex] = useState<BookIndex | null>(null);
  const [progress, setProgress] = useState<IndexProgress | null>(null);
  const [indexError, setIndexError] = useState("");
  const [scope, setScope] = useState<MarksRenderScope>(getMarksRenderScope);
  const [language, setLanguage] = useState<MarksLanguage>(getMarksLanguage);
  const [isLanguageChanged, setIsLanguageChanged] = useState(false);
  const [focusMode, setFocusModeState] = useState(isFocusMode);
  const [currentDocIndex, setCurrentDocIndex] = useState(-1);
  const [focus, setFocus] = useState<FocusRequest | null>(() => takePendingFocus());
  const [openDocIndex, setOpenDocIndex] = useState<number | null>(() => {
    const chapter = takePendingChapter();
    return focus?.docIndex ?? chapter;
  });
  const [isOverviewOpen, setIsOverviewOpen] = useState(false);
  const [jobState, setJobState] = useState<MarksJobState | null>(null);
  const [guideJob, setGuideJob] = useState<GuideJobState | null>(null);
  const [version, setVersion] = useState(0);
  const mounted = useRef(true);

  const buildIndex = (force = false) => {
    if (!currentBook?.key) return;
    setIndexError("");
    setProgress(null);
    // 提取不调用 AI、不花钱
    getBookIndex(currentBook, (p) => mounted.current && setProgress(p), { force })
      .then((r) => mounted.current && setIndex(r))
      .catch((e) => {
        if (!mounted.current || e instanceof IndexCancelledError) return;
        const message = e instanceof Error ? e.message : String(e);
        setIndexError(INDEX_ERROR_KEYS[message] ? t(INDEX_ERROR_KEYS[message]) : message);
      });
  };

  useEffect(() => {
    mounted.current = true;
    setIndex(null);
    setIndexError("");
    if (currentBook?.key && isExtractableBook(currentBook)) {
      const cached = loadCachedIndex(currentBook);
      if (cached) {
        setIndex(cached);
      } else if (!isIndexing(currentBook.key)) {
        buildIndex();
      }
    }
    return () => {
      mounted.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentBook?.key]);

  // 外部请求打开某一章（读完一章的提示）
  useEffect(
    () =>
      subscribeOpenChapter((docIndex) => {
        takePendingChapter();
        setFocus(null);
        setIsOverviewOpen(false);
        setOpenDocIndex(docIndex);
      }),
    []
  );

  // 全书导读后台任务的进度（关闭面板不会中断任务）
  useEffect(
    () => subscribeGuideJob((s) => setGuideJob(s && s.bookKey === currentBook?.key ? s : null)),
    [currentBook?.key]
  );

  useEffect(() => {
    const rendition = htmlBook?.rendition;
    if (!rendition) return;
    const update = () => {
      const next = getCurrentDocIndex(rendition);
      setCurrentDocIndex((prev) => (prev === next ? prev : next));
    };
    update();
    return onReaderPositionChange(rendition, update);
  }, [htmlBook]);

  useEffect(
    () =>
      subscribeFocusAnnotation((req) => {
        takePendingFocus();
        setFocus(req);
        setIsOverviewOpen(false);
        setOpenDocIndex(req.docIndex);
      }),
    []
  );

  // 单章后台任务状态变化时刷新列表
  useEffect(
    () =>
      subscribeChapterTasks((s) => {
        if (s.bookKey === currentBook?.key) setVersion((v) => v + 1);
      }),
    [currentBook?.key]
  );

  useEffect(
    () => subscribeMarksJob((s) => setJobState(s && s.bookKey === currentBook?.key ? s : null)),
    [currentBook?.key]
  );

  // 章节伴读生成后刷新列表；书页卡片里「隐藏标注」后同步开关
  useEffect(
    () =>
      subscribeMarksChanged((key) => {
        if (key === currentBook?.key) setVersion((v) => v + 1);
        if (!key) setScope(getMarksRenderScope());
      }),
    [currentBook?.key]
  );

  if (!currentBook?.key) return null;
  if (!isExtractableBook(currentBook)) {
    return (
      <div className="ai-guide-container">
        <div className="ai-guide-hint">{t("This format does not support full-book text extraction")}</div>
      </div>
    );
  }
  if (!index) {
    return (
      <div className="ai-guide-container">
        <div className="ai-guide-header">
          {indexError ? (
            <span className="ai-guide-error">{indexError}</span>
          ) : (
            <>
              <span className="icon-loading ai-guide-spin"></span>
              <span>
                {t("Indexing the whole book")}
                {progress ? ` ${progress.done}/${progress.total}` : "…"}
              </span>
              <span className="ai-guide-link" onClick={cancelIndexing}>
                {t("Cancel")}
              </span>
            </>
          )}
          {indexError && (
            <span className="ai-guide-link" onClick={() => buildIndex(true)}>
              {t("Retry")}
            </span>
          )}
        </div>
      </div>
    );
  }

  const handleScope = (s: MarksRenderScope) => {
    if (s !== "off") lastOnScope = s;
    setScope(s);
    setMarksRenderScope(s);
  };

  const handleLanguage = (l: MarksLanguage) => {
    if (l === language) return;
    setLanguage(l);
    setMarksLanguage(l);
    setIsLanguageChanged(true);
  };

  const isMarksOn = scope !== "off";

  const scopeBar = (
    <div className="ai-rc-settings">
      <div className="ai-rc-setting-row">
        <span className="ai-rc-setting-label">{t("Show on page")}</span>
        <span
          role="switch"
          aria-checked={isMarksOn}
          className={"ai-rc-switch" + (isMarksOn ? " ai-rc-switch-on" : "")}
          title={isMarksOn ? t("Hide marks") : t("Show marks")}
          onClick={() => handleScope(isMarksOn ? "off" : lastOnScope)}
        >
          <span className="ai-rc-switch-knob"></span>
        </span>
        {isMarksOn && (
          <span className="ai-rc-segmented">
            {SCOPES.map((s) => (
              <span
                key={s.key}
                className={"ai-rc-segmented-item" + (scope === s.key ? " ai-rc-segmented-active" : "")}
                onClick={() => handleScope(s.key)}
              >
                {t(s.label)}
              </span>
            ))}
          </span>
        )}
      </div>
      {isMarksOn && (
        <div className="ai-rc-setting-row">
          <span className="ai-rc-setting-label" title={t("AI_FOCUS_MODE_HINT")}>
            {t("Focus mode")}
          </span>
          <span
            role="switch"
            aria-checked={focusMode}
            className={"ai-rc-switch" + (focusMode ? " ai-rc-switch-on" : "")}
            title={t("AI_FOCUS_MODE_HINT")}
            onClick={() => {
              setFocusModeState(!focusMode);
              setFocusMode(!focusMode);
            }}
          >
            <span className="ai-rc-switch-knob"></span>
          </span>
        </div>
      )}
      <div className="ai-rc-setting-row">
        <span className="ai-rc-setting-label">{t("Footnote language")}</span>
        <span className="ai-rc-segmented">
          {LANGUAGES.map((l) => (
            <span
              key={l.key}
              className={"ai-rc-segmented-item" + (language === l.key ? " ai-rc-segmented-active" : "")}
              onClick={() => handleLanguage(l.key)}
            >
              {t(l.label)}
            </span>
          ))}
        </span>
      </div>
      {isLanguageChanged && <div className="ai-guide-hint">{t("AI_COMPANION_LANG_HINT")}</div>}
    </div>
  );

  if (isOverviewOpen) {
    return (
      <div className="ai-guide-container">
        <BookOverview
          index={index}
          onBack={() => setIsOverviewOpen(false)}
          onOpenChapter={(docIndex) => {
            setIsOverviewOpen(false);
            setFocus(null);
            setOpenDocIndex(docIndex);
          }}
        />
      </div>
    );
  }

  const openChapter = openDocIndex !== null ? index.chapters.find((c) => c.docIndex === openDocIndex) : null;
  if (openChapter) {
    return (
      <div className="ai-guide-container">
        {scopeBar}
        <ChapterCompanion
          index={index}
          chapter={openChapter}
          focus={focus && focus.docIndex === openChapter.docIndex ? focus : null}
          onBack={() => {
            setFocus(null);
            setOpenDocIndex(null);
          }}
        />
      </div>
    );
  }

  const chapters = markableChapters(index);
  const isRunning = jobState?.phase === "running";

  const handleStartBook = async () => {
    if (!hasAiBackend()) {
      toast.error(t("AI_GUIDE_NO_SERVICE"));
      return;
    }
    const est = estimateBookMarks(index);
    if (est.chapters === 0) {
      toast.error(t("No chapter has enough text to analyze"));
      return;
    }
    const message =
      `<b>${t("Generate reading companion for the whole book")}</b><br/><br/>` +
      `${t("Chapters to analyze")}: ${est.chapters}` +
      (est.cached ? `（${t("already done")} ${est.cached}）` : "") +
      `<br/>${t("AI calls")}: ${est.calls}` +
      `<br/>${t("Characters to send")}: ${Math.round(est.chars / 1000)}k` +
      `<br/>${t("Estimated cost")}: $${est.costLow.toFixed(2)} – $${est.costHigh.toFixed(2)}` +
      `<br/><br/><span style="opacity:.7;font-size:13px">${t("AI_GUIDE_ESTIMATE_NOTE")}</span>`;
    if (!(await vexComfirmAsync(message, "Start", "Cancel"))) return;
    if (scope === "off") handleScope(lastOnScope);
    startMarksJob(currentBook.name || "", index).catch((e) =>
      toast.error(e instanceof Error ? e.message : String(e))
    );
  };

  const handleExportNotes = () => {
    try {
      exportReadingNotes(currentBook, index, [...highlights, ...notes]);
      toast.success(t("Export successful"));
    } catch (e) {
      toast.error(t("Export failed"));
    }
  };

  const handleClearCache = () => {
    clearBookAiCache(currentBook.key);
    setIndex(null);
    setOpenDocIndex(null);
    toast.success(t("AI cache of this book cleared"));
    buildIndex();
  };

  const hasGuide = !!loadBookGuide(index.bookKey);
  const isGuideRunning = guideJob?.phase === "chapters" || guideJob?.phase === "summary";
  const failed = index.chapters.filter((c) => c.error).length;

  const doneCount = chapters.filter((c) => loadChapterMarks(index.bookKey, c)).length;
  const current = chapters.find((c) => c.docIndex === currentDocIndex);

  return (
    <div className="ai-guide-container" data-version={version}>
      <div className="ai-guide-header">
        <span>
          {t("Indexed")}: {index.chapters.length} {t("sections")} · {formatChars(index.totalChars)} {t("characters")}
          {failed > 0 ? ` · ${failed} ${t("failed")}` : ""}
        </span>
        <span className="ai-guide-link" onClick={() => buildIndex(true)}>
          {t("Rebuild")}
        </span>
        <span className="ai-guide-link" onClick={handleClearCache}>
          {t("Clear AI cache of this book")}
        </span>
      </div>

      <div className="ai-guide-current" onClick={handleExportNotes} title={t("AI_EXPORT_NOTES_HINT")}>
        <span>
          <b>{t("My reading notes")}</b>
        </span>
        <span className="ai-guide-link">{t("Export as Markdown")}</span>
      </div>

      <div className="ai-guide-current" onClick={() => setIsOverviewOpen(true)}>
        <span>
          <b>{t("Book overview")}</b>
          {isGuideRunning && guideJob
            ? ` · ${t("Generating")} ${guideJob.done}/${guideJob.total}`
            : guideJob?.phase === "paused"
              ? ` · ${t("Paused")} ${guideJob.done}/${guideJob.total}`
              : ""}
        </span>
        <span className="ai-guide-link">{hasGuide ? t("View") : t("Generate")}</span>
      </div>

      {scopeBar}

      <div className="ai-overview-job ai-rc-job">
        {isRunning && <span className="icon-loading ai-guide-spin"></span>}
        <span>
          {jobState
            ? jobState.phase === "running"
              ? `${t("Reading chapters")} ${jobState.done}/${jobState.total}` +
                (jobState.currentTitle ? ` · ${jobState.currentTitle}` : "")
              : jobState.phase === "paused"
                ? `${t("Paused")} ${jobState.done}/${jobState.total}`
                : jobState.phase === "error"
                  ? errorText(t, jobState.error)
                  : t("Done")
            : `${t("Whole book")}: ${doneCount}/${chapters.length}`}
        </span>
        {jobState && <span className="ai-guide-hint">{t("Spent")} {usd(jobState.spentUsd)}</span>}
        {isRunning ? (
          <span className="ai-guide-link" onClick={pauseMarksJob}>
            {t("Pause")}
          </span>
        ) : doneCount < chapters.length ? (
          <span className="ai-guide-link" onClick={handleStartBook}>
            {jobState?.phase === "paused" || jobState?.phase === "error" || doneCount > 0
              ? t("Continue")
              : t("Generate for the whole book")}
          </span>
        ) : null}
      </div>

      {current && (
        <div className="ai-guide-current" onClick={() => setOpenDocIndex(current.docIndex)}>
          <span>
            {t("Reading now")}：<b>{current.title}</b>
          </span>
          <span className="ai-guide-link">
            {loadChapterMarks(index.bookKey, current) ? t("View") : t("Generate for this chapter")}
          </span>
        </div>
      )}

      <div className="ai-guide-list">
        {chapters.map((c) => {
          const marks = loadChapterMarks(index.bookKey, c);
          return (
            <div
              key={c.docIndex}
              className={"ai-guide-item" + (c.docIndex === currentDocIndex ? " ai-guide-item-current" : "")}
              onClick={() => setOpenDocIndex(c.docIndex)}
            >
              <span className="ai-guide-item-title">{c.title}</span>
              <span className="ai-guide-item-meta ai-rc-item-meta">
                {isChapterTaskRunning(index.bookKey, c.docIndex) ? (
                  <span>
                    <span className="icon-loading ai-guide-spin"></span> {t("Generating")}
                  </span>
                ) : marks ? (
                  <KindCounts marks={marks} />
                ) : (
                  t("Not generated")
                )}
              </span>
            </div>
          );
        })}
      </div>
      <div className="ai-guide-footer">
        <span className="ai-guide-hint">{t("AI_COMPANION_LIST_HINT")}</span>
      </div>
    </div>
  );
};

export default ReadingCompanion;
