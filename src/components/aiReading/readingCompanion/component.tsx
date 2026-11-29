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
  loadCachedIndex,
} from "../../../utils/aiReading/bookIndex";
import { BookIndex, isExtractableBook } from "../../../utils/aiReading/indexText";
import {
  getCurrentDocIndex,
  jumpToChapter,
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
  notifyMarksChanged,
  stopBookMarksTasks,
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
  pauseGuideJob,
  subscribeGuideJob,
} from "../../../utils/aiReading/bookGuideService";
import { notifyPeerQuotesChanged } from "../../../utils/aiReading/peerQuotesService";
import { loadReadingGoals } from "../../../utils/aiReading/readingGoalsService";
import { loadPeerSummary } from "../../../utils/aiReading/peerSummaryService";
import { ReadingGoals } from "../../../utils/aiReading/readingGoals";
import type { ChapterMarks } from "../../../utils/aiReading/readingMarks";
import {
  subscribeOpenChapter,
  takePendingChapter,
} from "../../../utils/aiReading/guideNav";
import ChapterCompanion, { KindCounts, errorText } from "../chapterCompanion/component";
import BookOverview from "../bookOverview";
import ReadingGoalsCard, { PURPOSE_LABEL_KEYS } from "../readingGoalsCard/component";
import PeerSummaryCard from "../peerSummaryCard";
import { exportReadingNotes } from "../../../utils/aiReading/readingReviewService";
import "../bookGuide/bookGuide.css";
import "../bookOverview/bookOverview.css";
import "../chapterPoints/chapterPoints.css";
import "./readingCompanion.css";

type Tab = "chapter" | "book";
/** 全书标签下的子页面 */
type BookView = "home" | "overview" | "goals" | "peers";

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
 * AI 伴读面板。两个标签：
 * - 本章：跟随阅读位置，按「读前 / 读中 / 读后」组织本章的伴读内容；
 * - 全书：全书导读、阅读目标、读者怎么看、全书标注、读书笔记与章节列表。
 * 显示设置、索引与缓存收在右上角的设置里。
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
  // 本章标签显示的章节；null 表示跟随阅读位置
  const [pinnedDocIndex, setPinnedDocIndex] = useState<number | null>(() => {
    const chapter = takePendingChapter();
    return focus?.docIndex ?? chapter;
  });
  const [tab, setTab] = useState<Tab>("chapter");
  const [bookView, setBookView] = useState<BookView>("home");
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [goals, setGoals] = useState<ReadingGoals | null>(null);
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
        if (!mounted.current) return;
        if (e instanceof IndexCancelledError) {
          // 取消「重新提取」时回到原有索引
          const cached = loadCachedIndex(currentBook);
          if (cached) setIndex(cached);
          else setIndexError(t("Stopped"));
          return;
        }
        const message = e instanceof Error ? e.message : String(e);
        setIndexError(INDEX_ERROR_KEYS[message] ? t(INDEX_ERROR_KEYS[message]) : message);
      });
  };

  useEffect(() => {
    mounted.current = true;
    setIndex(null);
    setIndexError("");
    setGoals(currentBook?.key ? loadReadingGoals(currentBook.key) : null);
    if (currentBook?.key && isExtractableBook(currentBook)) {
      const cached = loadCachedIndex(currentBook);
      if (cached) {
        setIndex(cached);
      } else {
        // 正在提取时（如关闭面板后重新打开）会接上同一个任务和进度
        buildIndex();
      }
    }
    return () => {
      mounted.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentBook?.key]);

  const openChapter = (docIndex: number | null) => {
    setTab("chapter");
    setIsSettingsOpen(false);
    setPinnedDocIndex(docIndex);
  };

  // 外部请求打开某一章（读完一章的提示、章节预读卡）
  useEffect(
    () =>
      subscribeOpenChapter((docIndex) => {
        takePendingChapter();
        setFocus(null);
        openChapter(docIndex);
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

  // 读者翻到了面板里选定的章节：恢复跟随阅读位置
  useEffect(() => {
    if (pinnedDocIndex !== null && pinnedDocIndex === currentDocIndex) setPinnedDocIndex(null);
  }, [pinnedDocIndex, currentDocIndex]);

  // 从书页点击标注进入
  useEffect(
    () =>
      subscribeFocusAnnotation((req) => {
        takePendingFocus();
        setFocus(req);
        openChapter(req.docIndex);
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

  const handleRebuild = () => {
    setIsSettingsOpen(false);
    setIndex(null);
    buildIndex(true);
  };

  const handleClearCache = async () => {
    if (!(await vexComfirmAsync("AI_CLEAR_CACHE_CONFIRM", "Clear", "Cancel"))) return;
    // 先停掉本书的后台生成，否则清除后又会写回
    stopBookMarksTasks(currentBook.key);
    if (guideJob) pauseGuideJob();
    clearBookAiCache(currentBook.key);
    // 书页上的标注与读者摘录随之清掉
    notifyMarksChanged(currentBook.key);
    notifyPeerQuotesChanged(currentBook.key);
    setIndex(null);
    setFocus(null);
    setPinnedDocIndex(null);
    setGoals(null);
    setBookView("home");
    setIsSettingsOpen(false);
    toast.success(t("AI cache of this book cleared"));
    buildIndex();
  };

  const isMarksOn = scope !== "off";
  const failed = index.chapters.filter((c) => c.error).length;

  const settings = (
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
          <span className="ai-rc-setting-label">{t("Focus mode")}</span>
          <span
            role="switch"
            aria-checked={focusMode}
            className={"ai-rc-switch" + (focusMode ? " ai-rc-switch-on" : "")}
            onClick={() => {
              setFocusModeState(!focusMode);
              setFocusMode(!focusMode);
            }}
          >
            <span className="ai-rc-switch-knob"></span>
          </span>
          <span className="ai-guide-hint ai-rc-setting-hint">{t("AI_FOCUS_MODE_HINT")}</span>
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
      <div className="ai-rc-setting-row ai-rc-setting-index">
        <span className="ai-guide-hint">
          {t("Indexed")}: {index.chapters.length} {t("sections")} · {formatChars(index.totalChars)} {t("characters")}
          {failed > 0 ? ` · ${failed} ${t("failed")}` : ""}
        </span>
      </div>
      <div className="ai-rc-setting-row">
        <span className="ai-guide-link" onClick={handleRebuild}>
          {t("Rebuild")}
        </span>
        <span className="ai-guide-link" onClick={handleClearCache}>
          {t("Clear AI cache of this book")}
        </span>
      </div>
    </div>
  );

  const chapters = markableChapters(index);
  const shownDocIndex = pinnedDocIndex ?? currentDocIndex;
  const shownChapter = chapters.find((c) => c.docIndex === shownDocIndex) || null;
  const isFollowing = pinnedDocIndex === null || pinnedDocIndex === currentDocIndex;

  const jumpTo = async (docIndex: number) => {
    const chapter = index.chapters.find((c) => c.docIndex === docIndex);
    if (!chapter || !htmlBook?.rendition) return;
    try {
      await jumpToChapter(htmlBook.rendition, chapter);
    } catch (e) {
      toast.error(t("Jump failed"));
    }
  };

  const renderChapterTab = () => (
    <>
      <div className="ai-rc-chapter-bar">
        <select
          className="ai-rc-chapter-select"
          value={shownChapter ? shownChapter.docIndex : ""}
          onChange={(e) => {
            const d = Number(e.target.value);
            setFocus(null);
            setPinnedDocIndex(d === currentDocIndex ? null : d);
          }}
        >
          {!shownChapter && <option value="">{t("Select a chapter")}</option>}
          {chapters.map((c) => (
            <option key={c.docIndex} value={c.docIndex}>
              {c.title}
              {c.docIndex === currentDocIndex ? ` · ${t("Reading now")}` : ""}
            </option>
          ))}
        </select>
        {!isFollowing && shownChapter && (
          <span className="ai-guide-link" onClick={() => jumpTo(shownChapter.docIndex)}>
            {t("Jump to this chapter")}
          </span>
        )}
        {!isFollowing && currentDocIndex >= 0 && (
          <span className="ai-guide-link" onClick={() => openChapter(null)}>
            {t("Back to where I'm reading")}
          </span>
        )}
      </div>
      {shownChapter ? (
        <ChapterCompanion
          key={shownChapter.docIndex}
          index={index}
          chapter={shownChapter}
          focus={focus && focus.docIndex === shownChapter.docIndex ? focus : null}
        />
      ) : (
        <div className="ai-points-empty">
          <div className="ai-guide-hint" style={{ textAlign: "center" }}>
            {t("AI_RC_NO_CHAPTER")}
          </div>
        </div>
      )}
    </>
  );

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

  // 以下读取本地缓存文件，只在「全书」标签显示时读取（本章标签每次翻页都会重渲染）
  const isBookTab = tab === "book";
  const guide = isBookTab ? loadBookGuide(index.bookKey) : null;
  const peerSummary = isBookTab ? loadPeerSummary(index.bookKey) : null;
  const chapterMarks = new Map<number, ChapterMarks | null>(
    isBookTab ? chapters.map((c) => [c.docIndex, loadChapterMarks(index.bookKey, c)] as const) : []
  );
  const isGuideRunning = guideJob?.phase === "chapters" || guideJob?.phase === "summary";
  const doneCount = chapters.filter((c) => chapterMarks.get(c.docIndex)).length;
  const isRunning = jobState?.phase === "running";

  /** 全书标签的功能卡：标题 + 一句话用途 + 当前状态 + 主操作 */
  const renderFeature = (props: {
    title: string;
    desc: string;
    status: string;
    isDone?: boolean;
    action?: string;
    onClick?: () => void;
    extra?: React.ReactNode;
  }) => (
    <div
      className={"ai-rc-feature" + (props.onClick ? " ai-rc-feature-clickable" : "")}
      onClick={props.onClick}
    >
      <div className="ai-rc-feature-head">
        <span className="ai-rc-feature-title">{props.title}</span>
        <span className={"ai-rc-feature-status" + (props.isDone ? " ai-rc-feature-status-done" : "")}>
          {props.status}
        </span>
        {props.action && <span className="ai-rc-feature-action">{props.action} ›</span>}
      </div>
      <div className="ai-rc-feature-desc">{props.desc}</div>
      {props.extra}
    </div>
  );

  const marksJobText = jobState
    ? jobState.phase === "running"
      ? `${t("Reading chapters")} ${jobState.done}/${jobState.total}` +
        (jobState.currentTitle ? ` · ${jobState.currentTitle}` : "")
      : jobState.phase === "paused"
        ? `${t("Paused")} ${jobState.done}/${jobState.total}`
        : jobState.phase === "error"
          ? errorText(t, jobState.error)
          : t("Done")
    : `${doneCount}/${chapters.length}`;

  const renderBookHome = () => (
    <div className="ai-points-body">
      {renderFeature({
        title: t("Book overview"),
        desc: t("AI_BOOK_OVERVIEW_DESC"),
        status: isGuideRunning && guideJob
          ? `${t("Generating")} ${guideJob.done}/${guideJob.total}`
          : guideJob?.phase === "paused"
            ? `${t("Paused")} ${guideJob.done}/${guideJob.total}`
            : guide
              ? t("Generated")
              : t("Not generated"),
        isDone: !!guide,
        action: guide ? t("View") : t("Generate"),
        onClick: () => setBookView("overview"),
      })}
      {renderFeature({
        title: t("My reading goal"),
        desc: t("AI_GOALS_DESC"),
        status: goals ? t(PURPOSE_LABEL_KEYS[goals.purpose]) : guide ? t("Not set") : t("AI_GOALS_NEED_OVERVIEW"),
        isDone: !!goals,
        action: goals ? t("View") : guide ? t("Set") : undefined,
        onClick: guide ? () => setBookView("goals") : undefined,
      })}
      {renderFeature({
        title: t("What other readers think"),
        desc: t("AI_PEERS_DESC"),
        status: peerSummary ? t("Summarized") : t("Not generated"),
        isDone: !!peerSummary,
        action: peerSummary ? t("View") : t("Fetch"),
        onClick: () => setBookView("peers"),
      })}
      {renderFeature({
        title: t("Whole-book marks"),
        desc: t("AI_BOOK_MARKS_DESC"),
        status: marksJobText,
        isDone: doneCount === chapters.length && chapters.length > 0,
        extra: (
          <div className="ai-rc-feature-extra">
            {isRunning && <span className="icon-loading ai-guide-spin"></span>}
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
        ),
      })}
      {renderFeature({
        title: t("My reading notes"),
        desc: t("AI_EXPORT_NOTES_HINT"),
        status: "",
        action: t("Export as Markdown"),
        onClick: handleExportNotes,
      })}

      <div className="ai-rc-list-head">
        <span className="ai-points-label">{t("Chapter list")}</span>
        <span className="ai-guide-hint">{t("AI_CHAPTER_LIST_HINT")}</span>
      </div>
      <div className="ai-rc-chapter-list">
        {chapters.map((c) => {
          const marks = chapterMarks.get(c.docIndex);
          return (
            <div
              key={c.docIndex}
              className={"ai-guide-item" + (c.docIndex === currentDocIndex ? " ai-guide-item-current" : "")}
              onClick={() => {
                setFocus(null);
                openChapter(c.docIndex === currentDocIndex ? null : c.docIndex);
              }}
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
    </div>
  );

  const backToBook = (
    <div className="ai-points-header">
      <span className="ai-guide-link" onClick={() => setBookView("home")}>
        ← {t("Whole book")}
      </span>
    </div>
  );

  const renderBookTab = () => {
    if (bookView === "overview") {
      return (
        <BookOverview
          index={index}
          onBack={() => setBookView("home")}
          onOpenChapter={(docIndex) => {
            setFocus(null);
            openChapter(docIndex === currentDocIndex ? null : docIndex);
          }}
        />
      );
    }
    if (bookView === "goals" && guide) {
      return (
        <>
          {backToBook}
          <div className="ai-points-body">
            <ReadingGoalsCard index={index} guide={guide} goals={goals} onChange={setGoals} onJump={jumpTo} />
          </div>
        </>
      );
    }
    if (bookView === "peers") {
      return (
        <>
          {backToBook}
          <div className="ai-points-body">
            <PeerSummaryCard index={index} onJump={jumpTo} defaultOpen />
          </div>
        </>
      );
    }
    return renderBookHome();
  };

  return (
    <div className="ai-guide-container" data-version={version}>
      <div className="ai-rc-topbar">
        <span className="ai-rc-segmented ai-rc-tabs">
          {(["chapter", "book"] as Tab[]).map((k) => (
            <span
              key={k}
              className={"ai-rc-segmented-item" + (tab === k ? " ai-rc-segmented-active" : "")}
              onClick={() => {
                setTab(k);
                setIsSettingsOpen(false);
              }}
            >
              {k === "chapter" ? t("Current chapter") : t("Whole book")}
            </span>
          ))}
        </span>
        <span
          className={"icon-setting ai-rc-gear" + (isSettingsOpen ? " ai-rc-gear-active" : "")}
          title={t("Companion settings")}
          aria-label={t("Companion settings")}
          onClick={() => setIsSettingsOpen(!isSettingsOpen)}
        ></span>
      </div>
      {isSettingsOpen && settings}
      {tab === "chapter" ? renderChapterTab() : renderBookTab()}
    </div>
  );
};

export default ReadingCompanion;
