import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import Parser from "html-react-parser";
import DOMPurify from "dompurify";
import { marked } from "marked";
import { isElectron } from "react-device-detect";
import { useAppStore } from "../../../store/useAppStore";
import {
  AuthorRequest,
  subscribeAuthor,
  subscribeExplain,
  subscribeSelectionCompanion,
} from "../../../utils/aiReading/guideNav";
import {
  askAuthor,
  askAuthorReply,
  authorFeatures,
  generateDebate,
  loadDebate,
} from "../../../utils/aiReading/authorDebateService";
import type { Debate } from "../../../utils/aiReading/authorDebate";
import { AiTaskError, RunningTask } from "../../../utils/aiReading/chapterPointsService";
import { visibleWhileStreaming } from "../../../utils/aiReading/bookQa";
import type { ActionResult } from "../../../utils/aiReading/readingMarks";
import { findSavedAnswer, savedAnswerId } from "../../../utils/aiReading/savedAnswers";
import {
  loadSavedAnswers,
  saveAnswerTurn,
  updateAnswerTurn,
} from "../../../utils/aiReading/savedAnswersService";
import { regenerateSavedTurn } from "../../../utils/aiReading/savedAnswersRegen";
import { LAYER_LABEL_KEYS } from "../explainPanel/component";
import QaAnswer from "../qaAnswer";
import { errorText } from "../chapterCompanion/component";
import "../chapterPreview/chapterPreview.css";
import "../explainPanel/explainPanel.css";
import "../selectionCompanion/selectionCompanion.css";
import "./authorCard.css";

const renderMarkdown = (md: string) => Parser(DOMPurify.sanitize(marked.parse(md) as string) || " ");

type Mode = AuthorRequest["mode"];

/**
 * AI 伴读 v3 I-C：问作者（I4）与观点交锋（I5）。针对一条核心观点，在书页右侧浮动显示：
 * - 问作者：读者写下问题或质疑，模型以作者立场、依据书中论证回答（流式，出处可跳转），标注「模型模拟的作者观点」；
 * - 交锋：1–3 张来自学界 / 思想史的反驳卡片，每张可问「作者会怎么回应？」。交锋结果缓存。
 * 与「没看懂」、划选伴读共用位置，打开一个时关掉其他。
 */
const AuthorCard = () => {
  const { t } = useTranslation();
  const currentBook = useAppStore((s) => s.book.currentBook);
  const htmlBook = useAppStore((s) => s.reader.htmlBook);
  const [req, setReq] = useState<AuthorRequest | null>(null);
  const [mode, setMode] = useState<Mode>("ask");
  const [question, setQuestion] = useState("");
  /** 问作者的问答记录（本卡片打开期间保留） */
  const [answers, setAnswers] = useState<{ question: string; result: ActionResult }[]>([]);
  const [debate, setDebate] = useState<Debate | null>(null);
  /** 正在进行的请求：ask = 问作者；debate = 生成反驳；数字 = 某条反驳的作者回应 */
  const [busy, setBusy] = useState<"ask" | "debate" | number | null>(null);
  const [streaming, setStreaming] = useState("");
  const [error, setError] = useState("");
  const running = useRef<RunningTask | null>(null);
  const session = useRef(0);
  const bodyRef = useRef<HTMLDivElement>(null);

  const stop = () => {
    session.current++;
    running.current?.cancel();
    running.current = null;
    setBusy(null);
    setStreaming("");
  };

  const close = () => {
    stop();
    setReq(null);
    setAnswers([]);
    setDebate(null);
    setQuestion("");
    setError("");
  };

  /** 统一的请求包装：只让最新一次请求更新界面，取消不报错 */
  const track = async <T,>(kind: "ask" | "debate" | number, work: (id: number) => Promise<T>) => {
    stop();
    const id = session.current;
    setBusy(kind);
    setError("");
    try {
      return await work(id);
    } catch (e) {
      if (session.current === id && !(e instanceof AiTaskError && e.code === "cancelled")) setError(errorText(t, e));
      return null;
    } finally {
      if (session.current === id) {
        running.current = null;
        setBusy(null);
        setStreaming("");
      }
    }
  };

  const onRunning = (id: number) => (task: RunningTask) => {
    if (session.current === id) running.current = task;
    else task.cancel();
  };
  const onText = (id: number) => (d: string) => session.current === id && setStreaming((s) => s + d);
  const chapterText = async () => (htmlBook?.rendition ? (await htmlBook.rendition.chapterText()) || "" : "");

  const runDebate = (request: AuthorRequest) =>
    track("debate", async (id) => {
      const d = await generateDebate({
        book: currentBook,
        claim: request.claim,
        chapterTitle: request.chapterTitle,
        onRunning: onRunning(id),
      });
      if (session.current === id) setDebate(d);
    });

  const open = (request: AuthorRequest) => {
    close();
    setReq(request);
    setMode(request.mode);
    const cached = loadDebate(currentBook.key, request.claim);
    setDebate(cached);
    // 问作者：同一段主张问过的，直接读取保存的回答
    const saved = findSavedAnswer(
      loadSavedAnswers(currentBook.key),
      "author",
      request.docIndex,
      request.claim
    );
    if (saved) {
      setAnswers(
        saved.turns.map((t) => ({
          question: t.question,
          result: {
            content: t.content,
            sources: t.sources || [],
            usage: t.usage || "",
            createdAt: t.createdAt,
          },
        }))
      );
    }
    if (request.mode === "debate" && !cached) runDebate(request);
  };

  useEffect(
    () => subscribeAuthor(open),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [currentBook?.key, htmlBook]
  );
  useEffect(() => subscribeExplain(close), []);
  useEffect(() => subscribeSelectionCompanion(close), []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => close, [currentBook?.key]);

  // 新内容出现时滚到底部
  useEffect(() => {
    const el = bodyRef.current;
    if (el && (busy === "ask" || answers.length)) el.scrollTop = el.scrollHeight;
  }, [streaming, answers.length, busy]);

  if (!isElectron || !req) return null;

  const features = authorFeatures(currentBook);

  const submit = () => {
    const q = question.trim();
    if (!q || busy !== null) return;
    setQuestion("");
    track("ask", async (id) => {
      const result = await askAuthor({
        book: currentBook,
        claim: req.claim,
        question: q,
        docIndex: req.docIndex,
        fallbackChapterText: await chapterText(),
        onText: onText(id),
        onRunning: onRunning(id),
      });
      if (session.current === id) {
        setAnswers((a) => [...a, { question: q, result }]);
        // 保存这次问答：重开「问作者」或在书页标记上可重新生成
        saveAnswerTurn({
          bookKey: currentBook.key,
          kind: "author",
          docIndex: req.docIndex,
          anchor: req.claim,
          turn: {
            question: q,
            content: result.content,
            sources: result.sources,
            usage: result.usage,
            createdAt: Date.now(),
          },
        });
      }
    });
  };

  /** 重新生成某条已保存的问答：与首次问法相同，结果写回原记录 */
  const regenerateAnswer = (index: number) => {
    if (!req || busy !== null) return;
    const turn = answers[index];
    if (!turn) return;
    track(index, async (id) => {
      const chapterText = await (htmlBook?.rendition
        ? htmlBook.rendition.chapterText()
        : Promise.resolve("")) as string;
      const entryId = savedAnswerId("author", req.docIndex, req.claim);
      const saved = findSavedAnswer(
        loadSavedAnswers(currentBook.key),
        "author",
        req.docIndex,
        req.claim
      );
      const turnIndex = saved
        ? saved.turns.findIndex((t) => t.question === turn.question)
        : -1;
      const next = await regenerateSavedTurn({
        book: currentBook,
        entry: {
          id: entryId,
          kind: "author",
          docIndex: req.docIndex,
          anchor: req.claim,
          turns: saved?.turns || [],
          createdAt: 0,
          updatedAt: 0,
        },
        turnIndex: Math.max(turnIndex, 0),
        fallbackChapterText: chapterText || "",
        layerTitle: (l) => t(LAYER_LABEL_KEYS[l]),
        onText: onText(id),
        onRunning: onRunning(id),
      });
      if (session.current !== id) return;
      setAnswers((list) =>
        list.map((a, i) =>
          i === index
            ? { question: a.question, result: { content: next.content, sources: next.sources || [], usage: next.usage || "", createdAt: next.createdAt } }
            : a
        )
      );
      if (saved && turnIndex >= 0) {
        updateAnswerTurn({
          bookKey: currentBook.key,
          id: entryId,
          docIndex: req.docIndex,
          turnIndex,
          turn: next,
        });
      }
    });
  };

  const reply = (i: number) => {
    if (!debate) return;
    track(i, async (id) => {
      const d = await askAuthorReply({
        book: currentBook,
        debate,
        counterIndex: i,
        docIndex: req.docIndex,
        fallbackChapterText: await chapterText(),
        onText: onText(id),
        onRunning: onRunning(id),
      });
      if (session.current === id) setDebate(d);
    });
  };

  const thinking = (
    <div className="ai-guide-hint">
      <span className="icon-loading ai-guide-spin"></span> {t("Thinking...")}
    </div>
  );
  const streamingView = streaming ? (
    <div className="ai-explain-streaming">{renderMarkdown(visibleWhileStreaming(streaming))}</div>
  ) : (
    thinking
  );
  const simulated = <div className="ai-author-note">{t("AI_AUTHOR_SIMULATED")}</div>;

  const askView = (
    <>
      {answers.length === 0 && busy !== "ask" && <div className="ai-guide-hint">{t("AI_AUTHOR_ASK_HINT")}</div>}
      {answers.map((a, i) => (
        <div key={i} className="ai-author-turn">
          <div className="ai-author-question">{a.question}</div>
          {busy === i ? (
            streamingView
          ) : (
            <>
              <QaAnswer content={a.result.content} sources={a.result.sources} />
              {simulated}
              <div className="ai-author-turn-foot">
                <span className="ai-guide-link" onClick={() => regenerateAnswer(i)}>
                  {t("Regenerate")}
                </span>
              </div>
            </>
          )}
        </div>
      ))}
      {busy === "ask" && streamingView}
    </>
  );

  const debateView = (
    <>
      {busy === "debate" && (
        <div className="ai-guide-hint">
          <span className="icon-loading ai-guide-spin"></span> {t("Finding counterarguments...")}
        </div>
      )}
      {debate && debate.counters.length === 0 && busy !== "debate" && (
        <div className="ai-guide-hint">{t("No well-known counterarguments to this point")}</div>
      )}
      {debate?.counters.map((c, i) => {
        const r = debate.replies[i];
        return (
          <div key={c.who + i} className="ai-debate-card">
            <div className="ai-debate-who">{c.who}</div>
            <div>{c.point}</div>
            {r ? (
              <div className="ai-debate-reply">
                <div className="ai-preview-label">{t("The author would reply")}</div>
                <QaAnswer content={r.content} sources={r.sources} />
                {simulated}
              </div>
            ) : busy === i ? (
              <div className="ai-debate-reply">{streamingView}</div>
            ) : (
              <span className="ai-guide-link" onClick={() => busy === null && reply(i)}>
                {t("How would the author reply?")}
              </span>
            )}
          </div>
        );
      })}
      {debate && busy === null && (
        <div className="ai-guide-hint">
          {t("From scholarship and the history of ideas, not from reader reviews")} ·{" "}
          <span className="ai-guide-link" onClick={() => runDebate(req)}>
            {t("Regenerate")}
          </span>
        </div>
      )}
    </>
  );

  const switchMode = (m: Mode) => {
    if (m === mode) return;
    stop();
    setError("");
    setMode(m);
    if (m === "debate" && !debate) runDebate(req);
  };

  return (
    <div className="ai-preview-card ai-explain-card ai-author-card" role="dialog" aria-label={t("Ask the author")}>
      <div className="ai-preview-head">
        <span className="ai-preview-title">{mode === "ask" ? t("Ask the author") : t("Counterpoints")}</span>
        <span className="ai-preview-spacer"></span>
        <span
          className="icon-close ai-preview-close"
          title={t("Close")}
          aria-label={t("Close")}
          onClick={close}
        ></span>
      </div>
      <div className="ai-explain-quote ai-author-claim">{req.claim}</div>
      {features.ask && features.debate && (
        <div className="ai-selection-tabs">
          {(["ask", "debate"] as Mode[]).map((m) => (
            <span
              key={m}
              className={"ai-selection-tab" + (m === mode ? " ai-selection-tab-active" : "")}
              onClick={() => switchMode(m)}
            >
              {m === "ask" ? t("Ask the author") : t("Counterpoints")}
            </span>
          ))}
        </div>
      )}
      <div className="ai-explain-body" ref={bodyRef}>
        {mode === "ask" ? askView : debateView}
        {error && <div className="ai-points-error">{error}</div>}
      </div>
      <div className="ai-preview-foot">
        {busy !== null ? (
          <span className="ai-guide-link" onClick={stop}>
            {t("Stop")}
          </span>
        ) : mode === "ask" ? (
          <>
            <input
              className="ai-author-input"
              value={question}
              placeholder={t("Question or challenge the author...")}
              onChange={(e) => setQuestion(e.target.value)}
              onKeyDown={(e) => {
                // 输入法组字时的回车不提交
                if (e.key === "Enter" && !e.nativeEvent.isComposing) submit();
              }}
            />
            <span className="ai-guide-link" onClick={submit}>
              {t("Ask")}
            </span>
          </>
        ) : null}
      </div>
    </div>
  );
};

export default AuthorCard;
