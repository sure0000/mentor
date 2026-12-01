import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import toast from "react-hot-toast";
import { isElectron } from "react-device-detect";
import { useAppStore } from "../../../store/useAppStore";
import { loadCachedIndex } from "../../../utils/aiReading/bookIndex";
import type { BookIndex } from "../../../utils/aiReading/indexText";
import {
  getCurrentDocIndex,
  jumpToQuote,
  onReaderPositionChange,
} from "../../../utils/aiReading/readerAdapter";
import {
  requestChapterRecap,
  setChapterEndOpen,
} from "../../../utils/aiReading/guideNav";
import {
  chapterSeedsFor,
  loadInteractions,
  updateInteractions,
} from "../../../utils/aiReading/interactionsService";
import {
  QuizItem,
  chapterEndInteractions,
  withEndSeen,
} from "../../../utils/aiReading/interactions";
import { QuizQuestion } from "../chapterQuiz/component";
import "../chapterPreview/chapterPreview.css";
import "../chapterQuiz/chapterQuiz.css";

interface Card {
  chapterKey: number;
  title: string;
  quiz: QuizItem[];
  prediction: { question: string; mine: string; author: string } | null;
}

/**
 * AI 伴读 v3 I-A：读完一章（向后翻进下一章）时的章末卡片：「你的预测 vs 作者的回答」与 2–3 道小测。
 * 内容随书籍档案生成，展示时不调用 AI；每章只出现一次，不打分、不记录对错。
 * 复述（F7）作为第三个选项保留。打开期间下一章的预读卡等它关闭后再出现。
 */
const ChapterEndCard = () => {
  const { t } = useTranslation();
  const htmlBook = useAppStore((s) => s.reader.htmlBook);
  const currentBook = useAppStore((s) => s.book.currentBook);
  const handleCompanionPanel = useAppStore((s) => s.handleCompanionPanel);
  const [card, setCard] = useState<Card | null>(null);
  const indexRef = useRef<BookIndex | null>(null);

  useEffect(() => {
    setChapterEndOpen(!!card);
  }, [card]);
  useEffect(() => () => setChapterEndOpen(false), []);

  useEffect(() => {
    const rendition = htmlBook?.rendition;
    setCard(null);
    if (!isElectron || !rendition || !currentBook?.key) return;
    indexRef.current = null;
    let lastDoc = getCurrentDocIndex(rendition);
    const onChange = () => {
      const now = getCurrentDocIndex(rendition);
      const prev = lastDoc;
      if (now === prev) return;
      lastDoc = now;
      // 只在向后翻到紧邻的下一个文档时判断；跳转、回翻不算读完
      if (prev < 0 || now !== prev + 1) return;
      const index = indexRef.current || (indexRef.current = loadCachedIndex(currentBook));
      if (!index) return;
      const finished = chapterSeedsFor(index, prev);
      // PDF 一章多页：仍在同一章内翻页不算读完
      if (!finished || chapterSeedsFor(index, now)?.chapterKey === finished.chapterKey) return;
      const content = chapterEndInteractions({
        chapterKey: finished.chapterKey,
        quiz: finished.quiz,
        predict: finished.predict,
        interactions: loadInteractions(index.bookKey),
      });
      if (!content) return;
      updateInteractions(index.bookKey, (s) => withEndSeen(s, finished.chapterKey));
      // 同步标记，预读卡在同一次翻页里就能让位
      setChapterEndOpen(true);
      setCard({
        chapterKey: finished.chapterKey,
        title: index.chapters.find((c) => c.docIndex === finished.chapterKey)?.title || "",
        ...content,
      });
    };
    return onReaderPositionChange(rendition, onChange);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [htmlBook, currentBook?.key]);

  if (!card) return null;

  const jumpToText = async (quote: string) => {
    if (!htmlBook?.rendition) return;
    try {
      await jumpToQuote(htmlBook.rendition, { docIndex: card.chapterKey, title: card.title }, quote);
    } catch (e) {
      toast.error(t("Jump failed"));
    }
  };

  return (
    <div className="ai-preview-card" role="dialog" aria-label={t("End of chapter")}>
      <div className="ai-preview-head">
        <span className="ai-preview-title">
          {t("Finished")} {card.title}
        </span>
        <span className="ai-preview-spacer"></span>
        <span
          className="icon-close ai-preview-close"
          title={t("Close")}
          aria-label={t("Close")}
          onClick={() => setCard(null)}
        ></span>
      </div>

      {card.prediction && (
        <div className="ai-preview-section">
          <div className="ai-preview-label">
            {t("Your guess vs the author")}{" "}
            <span className="ai-knowledge-badge">{t("From model knowledge")}</span>
          </div>
          <div className="ai-quiz-stem">{card.prediction.question}</div>
          <div className="ai-quiz-compare">
            <span className="ai-quiz-compare-label">{t("Your guess")}</span>
            <span>{card.prediction.mine}</span>
            <span className="ai-quiz-compare-label">{t("The author")}</span>
            <span>{card.prediction.author}</span>
          </div>
        </div>
      )}

      {card.quiz.length > 0 && (
        <div className="ai-preview-section">
          <div className="ai-preview-label">
            {t("A quick check")}{" "}
            <span className="ai-knowledge-badge">{t("From model knowledge")}</span>
          </div>
          {card.quiz.map((item) => (
            <QuizQuestion key={item.stem} item={item} onQuote={jumpToText} />
          ))}
        </div>
      )}

      <div className="ai-preview-foot">
        <span
          className="ai-guide-link"
          onClick={() => {
            requestChapterRecap(card.chapterKey);
            handleCompanionPanel(true);
            setCard(null);
          }}
        >
          {t("Recap it in your words")}
        </span>
        <span className="ai-preview-spacer"></span>
        <span className="ai-preview-muted" onClick={() => setCard(null)}>
          {t("Continue reading")}
        </span>
      </div>
    </div>
  );
};

export default ChapterEndCard;
