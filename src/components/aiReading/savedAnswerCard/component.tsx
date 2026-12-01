import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import Parser from "html-react-parser";
import DOMPurify from "dompurify";
import { marked } from "marked";
import { useAppStore } from "../../../store/useAppStore";
import { SavedAnswer, SavedTurn } from "../../../utils/aiReading/savedAnswers";
import {
  isExplainLayer,
  regenerateSavedTurn,
} from "../../../utils/aiReading/savedAnswersRegen";
import {
  deleteSavedAnswer,
  updateAnswerTurn,
} from "../../../utils/aiReading/savedAnswersService";
import {
  AiTaskError,
  RunningTask,
} from "../../../utils/aiReading/chapterPointsService";
import { visibleWhileStreaming } from "../../../utils/aiReading/bookQa";
import { EXPLAIN_LAYERS, ExplainLayer } from "../../../utils/aiReading/explainLayers";
import { LAYER_LABEL_KEYS } from "../explainPanel/component";
import QaAnswer from "../qaAnswer";
import { errorText } from "../chapterCompanion/component";
import "../explainPanel/explainPanel.css";
import "./savedAnswerCard.css";

const KIND_LABEL_KEYS: Record<SavedAnswer["kind"], string> = {
  ask: "Ask AI",
  explain: "I don't get it",
  author: "Ask the author",
};

const renderMarkdown = (md: string) =>
  Parser(DOMPurify.sanitize(marked.parse(md) as string) || " ");

type Props = {
  entry: SavedAnswer;
  rect: { left: number; top: number; bottom: number };
  onClose: () => void;
};

const WIDTH = 380;
const GAP = 8;

/**
 * AI 伴读：书页上点开已保存的回答（问 AI / 没看懂 / 问作者）。
 * 显示生成依据的原文与本条记录的所有轮次，每轮都可以重新生成；也可删除整条记录。
 */
const SavedAnswerCard = ({ entry, rect, onClose }: Props) => {
  const { t } = useTranslation();
  const currentBook = useAppStore((s) => s.book.currentBook);
  const htmlBook = useAppStore((s) => s.reader.htmlBook);
  const [turns, setTurns] = useState<SavedTurn[]>(entry.turns);
  const [busy, setBusy] = useState<{ index: number; text: string } | null>(null);
  const [error, setError] = useState("");
  const running = useRef<RunningTask | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);

  useEffect(() => setTurns(entry.turns), [entry.id, entry.updatedAt]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const layerTitle = (layer: ExplainLayer) => t(LAYER_LABEL_KEYS[layer]);

  const label = (turn: SavedTurn) =>
    entry.kind === "explain" && isExplainLayer(turn.question)
      ? t(LAYER_LABEL_KEYS[turn.question])
      : turn.question;

  const regenerate = async (index: number) => {
    if (!currentBook || busy) return;
    const id = index;
    setError("");
    setBusy({ index: id, text: "" });
    try {
      const chapterText = htmlBook?.rendition
        ? (await htmlBook.rendition.chapterText()) || ""
        : "";
      const next = await regenerateSavedTurn({
        book: currentBook,
        entry: { ...entry, turns },
        turnIndex: index,
        fallbackChapterText: chapterText,
        layerTitle,
        onText: (d) =>
          setBusy((b) => (b && b.index === id ? { ...b, text: b.text + d } : b)),
        onRunning: (task) => (running.current = task),
      });
      setTurns((list) => list.map((x, i) => (i === index ? next : x)));
      updateAnswerTurn({
        bookKey: currentBook.key,
        id: entry.id,
        docIndex: entry.docIndex,
        turnIndex: index,
        turn: next,
      });
    } catch (e) {
      if (!(e instanceof AiTaskError && e.code === "cancelled"))
        setError(errorText(t, e));
    } finally {
      running.current = null;
      setBusy(null);
    }
  };

  const vh = window.innerHeight;
  const below = Math.min(Math.max(rect.bottom, 12), vh - 12) + GAP;
  const placeAbove = below + 260 > vh && rect.top > 280;
  const left = Math.max(12, Math.min(rect.left, window.innerWidth - WIDTH - 12));
  const style: React.CSSProperties = placeAbove
    ? { left, bottom: vh - rect.top + GAP, width: WIDTH }
    : { left, top: Math.min(below, vh - 200), width: WIDTH };

  return (
    <div
      ref={cardRef}
      className="ai-note-card ai-saved-card"
      style={style}
      role="dialog"
      aria-label={t("Saved answers")}
    >
      <div className="ai-note-card-head">
        <span className="ai-note-card-badge ai-saved-badge">{t(KIND_LABEL_KEYS[entry.kind])}</span>
        <span className="ai-note-card-spacer"></span>
        <span
          className="ai-guide-link ai-saved-delete"
          onClick={() => {
            if (currentBook) {
              deleteSavedAnswer({
                bookKey: currentBook.key,
                id: entry.id,
                docIndex: entry.docIndex,
              });
            }
            onClose();
          }}
        >
          {t("Delete")}
        </span>
        <span
          className="icon-close ai-note-card-close"
          title={t("Close") + " (Esc)"}
          aria-label={t("Close")}
          onClick={onClose}
        ></span>
      </div>
      {entry.anchor && (
        <div className="ai-saved-anchor" title={entry.anchor}>
          “{entry.anchor.length > 120 ? entry.anchor.slice(0, 120) + "…" : entry.anchor}”
        </div>
      )}
      <div className="ai-saved-turns">
        {turns.map((turn, i) => (
          <div key={i} className="ai-saved-turn">
            <div className="ai-preview-label">
              {label(turn)}
              {turn.usage ? ` · ${turn.usage}` : ""}
            </div>
            {busy?.index === i ? (
              <div className="ai-explain-streaming">
                {busy.text ? (
                  renderMarkdown(visibleWhileStreaming(busy.text))
                ) : (
                  <span className="ai-guide-hint">
                    <span className="icon-loading ai-guide-spin"></span>{" "}
                    {t("Thinking...")}
                  </span>
                )}
              </div>
            ) : (
              <QaAnswer content={turn.content} sources={turn.sources || []} />
            )}
            <div className="ai-saved-turn-foot">
              {busy?.index === i ? (
                <span className="ai-guide-link" onClick={() => running.current?.cancel()}>
                  {t("Stop")}
                </span>
              ) : (
                <span className="ai-guide-link" onClick={() => regenerate(i)}>
                  {t("Regenerate")}
                </span>
              )}
            </div>
          </div>
        ))}
        {error && <div className="ai-points-error">{error}</div>}
      </div>
    </div>
  );
};

export default SavedAnswerCard;
