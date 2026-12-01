import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import toast from "react-hot-toast";
import Parser from "html-react-parser";
import DOMPurify from "dompurify";
import { marked } from "marked";
import { useAppStore } from "../../../store/useAppStore";
import { BookIndex, IndexChapter } from "../../../utils/aiReading/indexText";
import {
  ANNOTATION_KINDS,
  ActionResult,
  Annotation,
  COMPANION_ACTIONS,
  ChapterMarks,
  CompanionAction,
  PARA_ROLES,
  annotationKey,
  countByKind,
  countRoles,
  hasDeepReadingData,
} from "../../../utils/aiReading/readingMarks";
import {
  cancelChapterTask,
  chapterParagraphs,
  getChapterTask,
  loadChapterMarks,
  runCompanionAction,
  setFocusedDocIndex,
  startChapterTask,
  subscribeChapterTasks,
} from "../../../utils/aiReading/readingMarksService";
import {
  AiTaskError,
  RunningTask,
  AI_TASK_ERROR_KEYS,
  hasAiBackend,
} from "../../../utils/aiReading/chapterPointsService";
import { visibleWhileStreaming } from "../../../utils/aiReading/bookQa";
import { jumpToChapter, jumpToQuote } from "../../../utils/aiReading/readerAdapter";
import { loadChapterPreview, subscribeProfileJob } from "../../../utils/aiReading/bookProfileService";
import QaAnswer from "../qaAnswer";
import ChapterReflectionCard from "../chapterReflection";
import ChapterPeers from "../chapterPeers";
import ArgumentTreeView from "../argumentTree";
import AuthorActions from "../authorCard/AuthorActions";
import { ACTION_LABEL_KEYS, KIND_LABEL_KEYS, ROLE_LABEL_KEYS } from "../readingCompanion/labels";
import { requestExplain } from "../../../utils/aiReading/guideNav";
import "../bookGuide/bookGuide.css";
import "../chapterPoints/chapterPoints.css";
import "../chapterPreview/chapterPreview.css";
import "../peerSummaryCard/peerSummaryCard.css";
import "../readingCompanion/readingCompanion.css";

interface ChapterCompanionProps {
  index: BookIndex;
  chapter: IndexChapter;
  /** 从书页点击进入时要展开的标注（annotationKey）与功能 */
  focus?: { annotation: string; action?: CompanionAction } | null;
}

const usage = (m: ChapterMarks) =>
  `${(m.durationMs / 1000).toFixed(1)}s · ` + (m.costUsd >= 0 ? `$${m.costUsd.toFixed(4)}` : "$?");

const renderMarkdown = (md: string) =>
  Parser(DOMPurify.sanitize(marked.parse(md) as string) || " ");

export const errorText = (t: (k: string) => string, e: unknown) => {
  if (e instanceof AiTaskError) {
    return t(AI_TASK_ERROR_KEYS[e.code]);
  }
  return e instanceof Error ? e.message : String(e);
};

/** 本章标注数量：核心观点 n · 术语 n */
export const KindCounts = ({ marks }: { marks: ChapterMarks }) => {
  const { t } = useTranslation();
  const counts = countByKind(marks.annotations);
  return (
    <span className="ai-rc-counts">
      {ANNOTATION_KINDS.map((k) => (
        <span key={k}>
          <span className={"ai-rc-dot ai-rc-dot-" + k}></span>
          {t(KIND_LABEL_KEYS[k])} {counts[k]}
        </span>
      ))}
    </span>
  );
};

/** AI 伴读：一章的术语 / 核心观点标注、注脚与核心观点的进一步功能 */
const ChapterCompanion = ({ index, chapter, focus }: ChapterCompanionProps) => {
  const { t } = useTranslation();
  const currentBook = useAppStore((s) => s.book.currentBook);
  const htmlBook = useAppStore((s) => s.reader.htmlBook);
  const [marks, setMarks] = useState<ChapterMarks | null>(null);
  // 生成在后台进行（readingMarksService 的单章任务），这里只订阅状态
  const [isRunning, setIsRunning] = useState(false);
  const [error, setError] = useState("");
  const [openKey, setOpenKey] = useState<string>("");
  const [openAction, setOpenAction] = useState<CompanionAction | "">("");
  const [streaming, setStreaming] = useState<{ key: string; action: CompanionAction; text: string } | null>(null);
  const task = useRef<RunningTask | null>(null);
  // 进一步功能的请求序号：只让最新一次请求更新界面
  const actionRun = useRef(0);
  const mounted = useRef(true);
  const paragraphs = chapterParagraphs(chapter);
  // 书籍档案生成完成后重读读前内容
  const [profileVersion, setProfileVersion] = useState(0);
  useEffect(
    () =>
      subscribeProfileJob((s) => {
        if (s?.bookKey === index.bookKey && s.phase === "done") setProfileVersion((v) => v + 1);
      }),
    [index.bookKey]
  );

  useEffect(() => {
    mounted.current = true;
    setMarks(loadChapterMarks(index.bookKey, chapter));
    const running = getChapterTask(index.bookKey, chapter.docIndex);
    setIsRunning(running?.phase === "running");
    setError(running?.phase === "error" ? errorText(t, running.error) : "");
    setFocusedDocIndex(chapter.docIndex);
    const off = subscribeChapterTasks((s) => {
      if (s.bookKey !== index.bookKey || s.docIndex !== chapter.docIndex) return;
      setIsRunning(s.phase === "running");
      if (s.phase === "running") setError("");
      else if (s.phase === "error") setError(errorText(t, s.error));
      else if (s.phase === "cancelled") setError(t("Stopped"));
      else setMarks(loadChapterMarks(index.bookKey, chapter));
    });
    return () => {
      mounted.current = false;
      off();
      setFocusedDocIndex(-1);
      // 只取消进一步功能的流式回答；本章生成在后台继续
      task.current?.cancel();
      task.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index.bookKey, chapter.docIndex]);

  // 从书页点击标注进入：展开该条，并按需运行对应功能
  useEffect(() => {
    if (!focus || !marks) return;
    setOpenKey(focus.annotation);
    setOpenAction(focus.action || "");
    if (focus.action && !marks.extras?.[focus.annotation]?.[focus.action]) {
      const item = marks.annotations.find((a) => annotationKey(a) === focus.annotation);
      if (item?.kind === "idea") handleAction(item, focus.action);
    }
    setTimeout(() => {
      document.getElementById("ai-rc-note-" + focus.annotation)?.scrollIntoView({ block: "start" });
    }, 50);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus, marks?.createdAt]);

  const handleGenerate = () => {
    if (isRunning) return;
    if (!hasAiBackend()) {
      setError(t("AI_GUIDE_NO_SERVICE"));
      return;
    }
    startChapterTask(currentBook?.name || "", index, chapter);
  };

  const handleAction = async (item: Annotation, action: CompanionAction) => {
    if (!currentBook) return;
    // 一次只跑一个：点了别的功能时先停掉正在生成的那个
    task.current?.cancel();
    task.current = null;
    const run = ++actionRun.current;
    const isLatest = () => mounted.current && run === actionRun.current;
    const key = annotationKey(item);
    setOpenKey(key);
    setOpenAction(action);
    setStreaming({ key, action, text: "" });
    try {
      await runCompanionAction({
        book: currentBook,
        index,
        chapter,
        annotation: item,
        action,
        onText: (d) => isLatest() && setStreaming((s) => (s ? { ...s, text: s.text + d } : s)),
        onRunning: (r) => {
          if (run === actionRun.current) task.current = r;
          else r.cancel();
        },
      });
      // 被停掉的旧请求也可能已写入缓存，刷新一次无妨
      if (mounted.current) setMarks(loadChapterMarks(index.bookKey, chapter));
    } catch (e) {
      if (isLatest() && !(e instanceof AiTaskError && e.code === "cancelled")) {
        toast.error(errorText(t, e));
      }
    } finally {
      if (run === actionRun.current) {
        task.current = null;
        if (mounted.current) setStreaming(null);
      }
    }
  };

  const jump = async (quote: string) => {
    if (!htmlBook?.rendition) return;
    try {
      const how = await jumpToQuote(
        htmlBook.rendition,
        { docIndex: chapter.docIndex, title: chapter.title, href: chapter.href },
        quote
      );
      if (how === "chapter") toast(t("Jumped to the chapter; exact paragraph not found"));
    } catch (e) {
      toast.error(t("Jump failed"));
    }
  };

  const renderResult = (key: string, action: CompanionAction) => {
    if (streaming && streaming.key === key && streaming.action === action) {
      return (
        <div className="ai-rc-result">
          {streaming.text ? (
            renderMarkdown(visibleWhileStreaming(streaming.text))
          ) : (
            <span className="ai-guide-hint">
              <span className="icon-loading ai-guide-spin"></span> {t("Thinking...")}
            </span>
          )}
          <span className="ai-guide-link" onClick={() => task.current?.cancel()}>
            {t("Stop")}
          </span>
        </div>
      );
    }
    const r: ActionResult | undefined = marks?.extras?.[key]?.[action];
    if (!r) return null;
    const item = marks?.annotations.find((a) => annotationKey(a) === key);
    return (
      <div className="ai-rc-result">
        <QaAnswer content={r.content} sources={r.sources} />
        <div className="ai-points-footer">
          <span className="ai-guide-hint">{r.usage}</span>
          {item && !streaming && (
            <span className="ai-guide-link" onClick={() => handleAction(item, action)}>
              {t("Regenerate")}
            </span>
          )}
        </div>
      </div>
    );
  };

  const renderAnnotation = (item: Annotation, i: number) => {
    const key = annotationKey(item);
    const isOpen = openKey === key;
    return (
      <div
        key={key}
        id={"ai-rc-note-" + key}
        className={"ai-rc-note ai-rc-note-" + item.kind + (isOpen ? " ai-rc-note-focus" : "")}
      >
        <div
          className={"ai-rc-note-head" + (item.verified ? "" : " ai-points-quote-missing")}
          onClick={() => item.verified && jump(item.quote)}
          title={item.verified ? t("Jump to this passage") : t("Not located in the original text")}
        >
          <span className="ai-rc-note-num">[{i + 1}]</span>
          <span className={"ai-rc-badge ai-rc-badge-" + item.kind}>{t(KIND_LABEL_KEYS[item.kind])}</span>
          <span className="ai-rc-note-quote">
            {item.verified ? "" : "⚠ "}
            {item.quote}
          </span>
        </div>
        <div className="ai-rc-note-footnote">{item.footnote}</div>
        {item.kind === "idea" && (
          <div className="ai-rc-actions">
            {COMPANION_ACTIONS.map((a) => (
              <span
                key={a}
                className={
                  "ai-rc-action" +
                  (isOpen && openAction === a ? " ai-rc-action-active" : "") +
                  (marks?.extras?.[key]?.[a] ? " ai-rc-action-done" : "")
                }
                onClick={() => {
                  if (isOpen && openAction === a) {
                    setOpenAction("");
                    return;
                  }
                  setOpenKey(key);
                  setOpenAction(a);
                  if (!marks?.extras?.[key]?.[a]) handleAction(item, a);
                }}
              >
                {t(ACTION_LABEL_KEYS[a])}
              </span>
            ))}
            <AuthorActions
              claim={item.quote}
              docIndex={chapter.docIndex}
              chapterTitle={chapter.title}
              className="ai-rc-action"
            />
          </div>
        )}
        {item.kind === "hard" && (
          <div className="ai-rc-actions">
            <span
              className="ai-rc-action"
              onClick={() => requestExplain({ text: item.quote, docIndex: chapter.docIndex })}
            >
              {t("I don't get it")}
            </span>
          </div>
        )}
        {isOpen && item.kind === "idea" && openAction && renderResult(key, openAction)}
      </div>
    );
  };

  const unverified = marks ? marks.annotations.filter((a) => !a.verified).length : 0;

  // 读前：本章问题、前文概念、相关引导问题、读者难点（只读缓存，不调用 AI）
  // 只在换章、本章标注更新时重读缓存（面板随翻页重渲染）
  const preview = useMemo(
    () => loadChapterPreview(index, chapter),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [index, chapter.docIndex, marks?.createdAt, profileVersion]
  );
  const titleOf = (docIndex: number) => index.chapters.find((c) => c.docIndex === docIndex)?.title || "";
  const jumpToDoc = async (docIndex: number) => {
    const target = index.chapters.find((c) => c.docIndex === docIndex);
    if (!target || !htmlBook?.rendition) return;
    try {
      await jumpToChapter(htmlBook.rendition, target);
    } catch (e) {
      toast.error(t("Jump failed"));
    }
  };

  const stage = (n: number, title: string, desc: string, body: React.ReactNode) => (
    <div className="ai-rc-stage">
      <div className="ai-rc-stage-head">
        <span className="ai-rc-stage-num">{n}</span>
        <span className="ai-rc-stage-title">{title}</span>
      </div>
      <div className="ai-rc-stage-desc">{desc}</div>
      {body}
    </div>
  );

  const hasPreview = !!preview || !!marks?.overview || (!!marks && hasDeepReadingData(marks));
  const beforeReading = (
    <>
      {preview?.advice && (
        <div className="ai-points-section">
          <span className={"ai-overview-badge ai-overview-badge-" + preview.advice}>
            {preview.advice === "core" ? t("Core") : t("Skimmable")}
          </span>{" "}
          {preview.adviceReason && <span className="ai-guide-hint">{preview.adviceReason}</span>}
        </div>
      )}
      {marks?.overview ? (
        <div className="ai-points-section">
          <div className="ai-points-label">{t("Core argument of this chapter")}</div>
          <div className="ai-points-question">{marks.overview}</div>
        </div>
      ) : (
        preview?.question && (
          <div className="ai-points-section">
            <div className="ai-points-label">{t("This chapter answers")}</div>
            <div className="ai-points-question">{preview.question}</div>
          </div>
        )
      )}
      {preview && preview.prerequisites.length > 0 && (
        <div className="ai-points-section">
          <div className="ai-points-label">{t("Concepts from earlier chapters")}</div>
          {preview.prerequisites.map((c) => (
            <div key={c.term} className="ai-preview-concept">
              <b>{c.term}</b>：{c.explanation}{" "}
              <span className="ai-guide-link" onClick={() => jumpToDoc(c.firstDocIndex)} title={t("First appears in")}>
                ↩ {titleOf(c.firstDocIndex)}
              </span>
            </div>
          ))}
        </div>
      )}
      {preview && preview.questions.length > 0 && (
        <div className="ai-points-section">
          <div className="ai-points-label">{t("Related guiding questions")}</div>
          <ul className="ai-preview-questions">
            {preview.questions.map((q) => (
              <li key={q.id}>{q.text}</li>
            ))}
          </ul>
        </div>
      )}
      {preview && preview.hardSpots.length > 0 && (
        <div className="ai-points-section">
          <div className="ai-points-label">
            {t("Where readers often get stuck")} <span className="ai-knowledge-badge">{t("From model knowledge")}</span>
          </div>
          <ul className="ai-preview-questions">
            {preview.hardSpots.map((d) => (
              <li key={d}>{d}</li>
            ))}
          </ul>
        </div>
      )}
      {preview && preview.peerDifficulties.length > 0 && (
        <div className="ai-points-section">
          <div className="ai-points-label">
            {t("Other readers found this hard")} <span className="ai-peer-badge">{t("Reader opinions")}</span>
          </div>
          <ul className="ai-preview-questions">
            {preview.peerDifficulties.map((d) => (
              <li key={d}>{d}</li>
            ))}
          </ul>
        </div>
      )}
      {marks &&
        (hasDeepReadingData(marks) ? (
          <div className="ai-points-section">
            <div className="ai-points-label">
              {t("Argument skeleton")}
              <span className="ai-rc-counts">
                {PARA_ROLES.map((r) => (
                  <span key={r}>
                    {t(ROLE_LABEL_KEYS[r])} {countRoles(marks.roles)[r]}
                  </span>
                ))}
              </span>
            </div>
          </div>
        ) : (
          <div className="ai-guide-hint ai-rc-upgrade">{t("AI_COMPANION_UPGRADE_HINT")}</div>
        ))}
      {/* v3 I-B：论证树（原文模式由段落角色组装；知识模式可单独生成） */}
      <ArgumentTreeView
        index={index}
        chapter={chapter}
        marksVersion={marks?.createdAt || 0}
        onJump={jump}
      />
      {!hasPreview && <div className="ai-guide-hint">{t("AI_RC_BEFORE_EMPTY")}</div>}
    </>
  );

  const whileReading = (
    <>
      {!marks && !isRunning && (
        <div className="ai-rc-generate">
          <div className="ai-points-empty-meta">
            {chapter.text.length} {t("characters")} · {paragraphs.length} {t("paragraphs")}
          </div>
          <div className="ai-points-button" onClick={handleGenerate}>
            {t("Generate reading companion for this chapter")}
          </div>
        </div>
      )}
      {isRunning && (
        <div className="ai-rc-generate">
          <div>
            <span className="icon-loading ai-guide-spin"></span> {t("Reading this chapter, please wait...")}
          </div>
          <div className="ai-guide-hint" style={{ textAlign: "center" }}>
            {t("AI_COMPANION_BACKGROUND_HINT")}
          </div>
          <div className="ai-points-button" onClick={() => cancelChapterTask(index.bookKey, chapter.docIndex)}>
            {t("Stop")}
          </div>
        </div>
      )}
      {error && !isRunning && <div className="ai-points-error">{error}</div>}
      {marks && !isRunning && (
        <>
          <div className="ai-points-section">
            <div className="ai-points-label">
              <KindCounts marks={marks} />
            </div>
            {marks.annotations.length > 0 ? (
              marks.annotations.map(renderAnnotation)
            ) : (
              <div className="ai-guide-hint">{t("No terms or core ideas marked in this chapter")}</div>
            )}
          </div>
          <div className="ai-points-footer">
            <span className="ai-guide-hint">
              {usage(marks)}
              {marks.truncated ? " · " + t("Chapter truncated") : ""}
              {unverified > 0 ? " · " + unverified + " " + t("quotes not located") : ""}
            </span>
            <span className="ai-guide-link" onClick={handleGenerate}>
              {t("Regenerate this chapter")}
            </span>
          </div>
        </>
      )}
    </>
  );

  return (
    <div className="ai-points-container">
      <div className="ai-points-body">
        {stage(1, t("Before reading"), t("AI_RC_STAGE_BEFORE"), beforeReading)}
        {stage(2, t("While reading"), t("AI_RC_STAGE_WHILE"), whileReading)}
        {stage(
          3,
          t("After reading"),
          t("AI_RC_STAGE_AFTER"),
          <>
            <ChapterReflectionCard index={index} chapter={chapter} marks={isRunning ? null : marks} onJump={jump} />
            <ChapterPeers bookKey={index.bookKey} docIndex={chapter.docIndex} />
          </>
        )}
      </div>
    </div>
  );
};

export default ChapterCompanion;
