import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import Parser from "html-react-parser";
import DOMPurify from "dompurify";
import { marked } from "marked";
import { isElectron } from "react-device-detect";
import { useAppStore } from "../../../store/useAppStore";
import {
  SelectionCompanionRequest,
  requestExplain,
  subscribeExplain,
  subscribeSelectionCompanion,
  subscribeAuthor,
} from "../../../utils/aiReading/guideNav";
import { runSelectionAction } from "../../../utils/aiReading/readingMarksService";
import {
  AiTaskError,
  RunningTask,
} from "../../../utils/aiReading/chapterPointsService";
import { visibleWhileStreaming } from "../../../utils/aiReading/bookQa";
import {
  ActionResult,
  COMPANION_ACTIONS,
  CompanionAction,
} from "../../../utils/aiReading/readingMarks";
import QaAnswer from "../qaAnswer";
import { ACTION_LABEL_KEYS } from "../readingCompanion/labels";
import { errorText } from "../chapterCompanion/component";
import "../chapterPreview/chapterPreview.css";
import "../explainPanel/explainPanel.css";
import "./selectionCompanion.css";

const renderMarkdown = (md: string) =>
  Parser(DOMPurify.sanitize(marked.parse(md) as string) || " ");

/**
 * AI 伴读：书页上划选任意文字后的伴读功能（辅助阅读 / 知识关联 / 拓展阅读）。
 * 在书页右侧浮动显示（与「没看懂」同一位置），不必打开伴读面板；结果不落盘，同一段文字切换功能时复用已生成的结果。
 */
const SelectionCompanion = () => {
  const { t } = useTranslation();
  const currentBook = useAppStore((s) => s.book.currentBook);
  const htmlBook = useAppStore((s) => s.reader.htmlBook);
  const [req, setReq] = useState<SelectionCompanionRequest | null>(null);
  const [action, setAction] = useState<CompanionAction>("assist");
  const [results, setResults] = useState<Partial<Record<CompanionAction, ActionResult>>>({});
  const [streaming, setStreaming] = useState("");
  const [isRunning, setIsRunning] = useState(false);
  const [error, setError] = useState("");
  const running = useRef<RunningTask | null>(null);
  // 请求序号：只让最新一次请求更新界面
  const session = useRef(0);

  const stop = () => {
    session.current++;
    running.current?.cancel();
    running.current = null;
    setIsRunning(false);
    setStreaming("");
  };

  const close = () => {
    stop();
    setReq(null);
    setResults({});
    setError("");
  };

  const run = async (request: SelectionCompanionRequest, a: CompanionAction) => {
    if (!currentBook) return;
    stop();
    const id = session.current;
    setAction(a);
    setError("");
    setIsRunning(true);
    try {
      const chapterText = htmlBook?.rendition ? await htmlBook.rendition.chapterText() : "";
      const result = await runSelectionAction({
        book: currentBook,
        selection: request.text,
        docIndex: request.docIndex,
        fallbackChapterText: chapterText || "",
        action: a,
        isFreeSelection: true,
        onText: (d) => session.current === id && setStreaming((s) => s + d),
        onRunning: (task) => {
          if (session.current === id) running.current = task;
          else task.cancel();
        },
      });
      if (session.current !== id) return;
      setResults((r) => ({ ...r, [a]: result }));
    } catch (e) {
      if (session.current !== id) return;
      if (!(e instanceof AiTaskError && e.code === "cancelled")) setError(errorText(t, e));
    } finally {
      if (session.current === id) {
        running.current = null;
        setIsRunning(false);
        setStreaming("");
      }
    }
  };

  useEffect(
    () =>
      subscribeSelectionCompanion((request) => {
        close();
        setReq(request);
        run(request, request.action);
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [currentBook?.key, htmlBook]
  );

  // 「没看懂」与本卡片同一位置：打开它时关掉本卡片
  useEffect(() => subscribeExplain(close), []);
  useEffect(() => subscribeAuthor(close), []);

  // 换书 / 卸载时结束请求
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => close, [currentBook?.key]);

  if (!isElectron || !req) return null;

  const result = results[action];

  return (
    <div
      className="ai-preview-card ai-explain-card ai-selection-card"
      role="dialog"
      aria-label={t("Reading Companion")}
    >
      <div className="ai-preview-head">
        <span className="ai-preview-title">{t("Reading Companion")}</span>
        <span className="ai-preview-spacer"></span>
        <span
          className="icon-close ai-preview-close"
          title={t("Close")}
          aria-label={t("Close")}
          onClick={close}
        ></span>
      </div>
      <div className="ai-explain-quote ai-selection-quote">{req.text}</div>
      <div className="ai-selection-tabs">
        {COMPANION_ACTIONS.map((a) => (
          <span
            key={a}
            className={
              "ai-selection-tab" +
              (a === action ? " ai-selection-tab-active" : "") +
              (results[a] ? " ai-selection-tab-done" : "")
            }
            onClick={() => {
              if (a === action && (isRunning || results[a])) return;
              if (results[a]) {
                stop();
                setAction(a);
                setError("");
              } else {
                run(req, a);
              }
            }}
          >
            {t(ACTION_LABEL_KEYS[a])}
          </span>
        ))}
      </div>
      <div className="ai-explain-body">
        {isRunning ? (
          streaming ? (
            <div className="ai-explain-streaming">
              {renderMarkdown(visibleWhileStreaming(streaming))}
            </div>
          ) : (
            <div className="ai-guide-hint">
              <span className="icon-loading ai-guide-spin"></span> {t("Thinking...")}
            </div>
          )
        ) : result ? (
          <>
            <QaAnswer content={result.content} sources={result.sources} />
            <div className="ai-guide-hint">{result.usage}</div>
          </>
        ) : null}
        {error && <div className="ai-points-error">{error}</div>}
      </div>
      <div className="ai-preview-foot">
        {isRunning ? (
          <span className="ai-guide-link" onClick={stop}>
            {t("Stop")}
          </span>
        ) : error ? (
          <span className="ai-guide-link" onClick={() => run(req, action)}>
            {t("Retry")}
          </span>
        ) : null}
        <span className="ai-preview-spacer"></span>
        <span
          className="ai-preview-muted"
          onClick={() => {
            const { text, docIndex } = req;
            close();
            requestExplain({ text, docIndex });
          }}
        >
          {t("I don't get it")}
        </span>
      </div>
    </div>
  );
};

export default SelectionCompanion;
