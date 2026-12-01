import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import Parser from "html-react-parser";
import DOMPurify from "dompurify";
import { marked } from "marked";
import { isElectron } from "react-device-detect";
import { useAppStore } from "../../../store/useAppStore";
import {
  subscribeExplain,
  subscribeSelectionCompanion,
  subscribeAuthor,
  ExplainRequest,
} from "../../../utils/aiReading/guideNav";
import {
  EXPLAIN_LAYERS,
  ExplainLayer,
  ExplainResult,
  nextLayer,
} from "../../../utils/aiReading/explainLayers";
import { runExplainLayer } from "../../../utils/aiReading/explainService";
import {
  findSavedAnswer,
  savedAnswerId,
} from "../../../utils/aiReading/savedAnswers";
import {
  deleteSavedAnswer,
  loadSavedAnswers,
  saveAnswerTurn,
} from "../../../utils/aiReading/savedAnswersService";
import {
  AiTaskError,
  RunningTask,
} from "../../../utils/aiReading/chapterPointsService";
import {
  QA_EXTRA_CLOSE,
  QA_EXTRA_OPEN,
  stripRefMarkers,
  visibleWhileStreaming,
} from "../../../utils/aiReading/bookQa";
import QaAnswer from "../qaAnswer";
import { errorText } from "../chapterCompanion/component";
import "../chapterPreview/chapterPreview.css";
import "./explainPanel.css";

export const LAYER_LABEL_KEYS: Record<ExplainLayer, string> = {
  rephrase: "Say it another way",
  example: "Give an example",
  steps: "Break down the reasoning",
  context: "Back to earlier chapters",
};

const renderMarkdown = (md: string) =>
  Parser(DOMPurify.sanitize(marked.parse(md) as string) || " ");

const plain = (text: string) =>
  stripRefMarkers(visibleWhileStreaming(text))
    .split(QA_EXTRA_OPEN)
    .join("")
    .split(QA_EXTRA_CLOSE)
    .join("");

/**
 * AI 伴读 v2：「没看懂」分层解释（F5）。由选中菜单或难点卡片发起，在书页右侧浮动显示；
 * 打开即生成第 1 层，读者点「还是不懂」再生成下一层，懂了随时关闭。
 */
const ExplainPanel = () => {
  const { t } = useTranslation();
  const currentBook = useAppStore((s) => s.book.currentBook);
  const htmlBook = useAppStore((s) => s.reader.htmlBook);
  const [req, setReq] = useState<ExplainRequest | null>(null);
  const [done, setDone] = useState<ExplainResult[]>([]);
  const [streaming, setStreaming] = useState<{
    layer: ExplainLayer;
    text: string;
  } | null>(null);
  const [error, setError] = useState("");
  /** 本次是直接读取已保存的分层解释（没有再调用模型） */
  const [restored, setRestored] = useState(false);
  const running = useRef<RunningTask | null>(null);
  const session = useRef(0);
  const bodyRef = useRef<HTMLDivElement>(null);

  const layerTitle = (layer: ExplainLayer) => t(LAYER_LABEL_KEYS[layer]);

  const run = async (request: ExplainRequest, prior: ExplainResult[]) => {
    const layer = nextLayer(prior);
    if (!layer || !currentBook) return;
    const id = session.current;
    setError("");
    setStreaming({ layer, text: "" });
    try {
      const chapterText = htmlBook?.rendition
        ? await htmlBook.rendition.chapterText()
        : "";
      const result = await runExplainLayer({
        book: currentBook,
        selection: request.text,
        docIndex: request.docIndex,
        fallbackChapterText: chapterText || "",
        layer,
        done: prior,
        layerTitle,
        onText: (d) => {
          if (session.current === id)
            setStreaming((s) => (s ? { ...s, text: s.text + d } : s));
        },
        onRunning: (task) => (running.current = task),
      });
      if (session.current !== id) return;
      setDone([...prior, result]);
      // 保存这一层：重开「没看懂」或换设备后可直接读取，也能在书页标记上重新生成
      if (currentBook?.key) {
        saveAnswerTurn({
          bookKey: currentBook.key,
          kind: "explain",
          docIndex: request.docIndex,
          anchor: request.text,
          turn: {
            question: result.layer,
            content: result.content,
            sources: result.sources,
            usage: result.usage,
            createdAt: Date.now(),
          },
        });
      }
    } catch (e) {
      if (session.current !== id) return;
      if (!(e instanceof AiTaskError && e.code === "cancelled"))
        setError(errorText(t, e));
    } finally {
      if (session.current === id) {
        running.current = null;
        setStreaming(null);
      }
    }
  };

  const close = () => {
    session.current++;
    running.current?.cancel();
    running.current = null;
    setReq(null);
    setDone([]);
    setStreaming(null);
    setError("");
  };

  useEffect(
    () =>
      subscribeExplain((request) => {
        close();
        setReq(request);
        setRestored(false);
        // 同一段文字解释过：直接读取保存的层，不再调用模型；点「重新生成」才重做
        const saved =
          currentBook?.key && isElectron
            ? findSavedAnswer(
                loadSavedAnswers(currentBook.key),
                "explain",
                request.docIndex,
                request.text
              )
            : null;
        if (saved && saved.turns.length) {
          setDone(
            saved.turns.map((t) => ({
              layer: t.question as ExplainLayer,
              content: t.content,
              sources: t.sources || [],
              usage: t.usage || "",
            }))
          );
          setRestored(true);
          return;
        }
        run(request, []);
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [currentBook?.key, htmlBook]
  );

  // 划选文字打开了其他伴读功能：与本卡片同一位置，先关掉
  useEffect(() => subscribeSelectionCompanion(close), []);
  useEffect(() => subscribeAuthor(close), []);

  // 换书 / 卸载时结束请求
  useEffect(() => close, [currentBook?.key]);

  // 新内容出现时滚到底部
  useEffect(() => {
    const el = bodyRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [done.length, streaming?.text]);

  if (!isElectron || !req) return null;

  const next = nextLayer(done);
  const isRunning = !!streaming;

  return (
    <div
      className="ai-preview-card ai-explain-card"
      role="dialog"
      aria-label={t("I don't get it")}
    >
      <div className="ai-preview-head">
        <span className="ai-preview-title">{t("I don't get it")}</span>
        <span className="ai-preview-spacer"></span>
        <span
          className="icon-close ai-preview-close"
          title={t("Close")}
          aria-label={t("Close")}
          onClick={close}
        ></span>
      </div>
      <div className="ai-explain-quote">{req.text}</div>
      <div className="ai-explain-steps">
        {EXPLAIN_LAYERS.map((l, i) => (
          <span
            key={l}
            className={
              "ai-explain-step" +
              (i < done.length ? " ai-explain-step-done" : "") +
              (streaming?.layer === l ? " ai-explain-step-active" : "")
            }
          >
            {i + 1}. {t(LAYER_LABEL_KEYS[l])}
          </span>
        ))}
      </div>
      <div className="ai-explain-body" ref={bodyRef}>
        {done.map((r) => (
          <div key={r.layer} className="ai-explain-layer">
            <div className="ai-preview-label">
              {t(LAYER_LABEL_KEYS[r.layer])} · {r.usage}
            </div>
            <QaAnswer content={r.content} sources={r.sources} />
          </div>
        ))}
        {streaming && (
          <div className="ai-explain-layer">
            <div className="ai-preview-label">
              {t(LAYER_LABEL_KEYS[streaming.layer])}
            </div>
            {streaming.text ? (
              <div className="ai-explain-streaming">
                {renderMarkdown(plain(streaming.text))}
              </div>
            ) : (
              <div className="ai-guide-hint">
                <span className="icon-loading ai-guide-spin"></span>{" "}
                {t("Thinking...")}
              </div>
            )}
          </div>
        )}
        {error && <div className="ai-points-error">{error}</div>}
      </div>
      <div className="ai-preview-foot">
        {isRunning ? (
          <span
            className="ai-guide-link"
            onClick={() => running.current?.cancel()}
          >
            {t("Stop")}
          </span>
        ) : error ? (
          <span className="ai-guide-link" onClick={() => run(req, done)}>
            {t("Retry")}
          </span>
        ) : next ? (
          <span className="ai-guide-link" onClick={() => run(req, done)}>
            {t("Still not clear")} → {t(LAYER_LABEL_KEYS[next])}
          </span>
        ) : (
          <span className="ai-guide-hint">{t("AI_EXPLAIN_ALL_DONE")}</span>
        )}
        <span className="ai-preview-spacer"></span>
        {restored && !isRunning && (
          <span
            className="ai-preview-muted"
            onClick={() => {
              if (!currentBook?.key) return;
              deleteSavedAnswer({
                bookKey: currentBook.key,
                id: savedAnswerId("explain", req.docIndex, req.text),
                docIndex: req.docIndex,
              });
              setRestored(false);
              setDone([]);
              run(req, []);
            }}
          >
            {t("Regenerate")}
          </span>
        )}
        {!isRunning && done.length > 0 && (
          <span className="ai-preview-muted" onClick={close}>
            {t("Got it")}
          </span>
        )}
      </div>
    </div>
  );
};

export default ExplainPanel;
