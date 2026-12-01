import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { QuizItem } from "../../../utils/aiReading/interactions";
import "./chapterQuiz.css";

/**
 * AI 伴读 v3 I-A：一道小测题。点选后立即显示对错与解释（补充视角），有可核对的原文短引时可跳回原文。
 * 不打分、不记录对错。
 */
export const QuizQuestion = (props: { item: QuizItem; onQuote?: (quote: string) => void }) => {
  const { t } = useTranslation();
  const { item } = props;
  const [picked, setPicked] = useState<number | null>(null);
  const answered = picked !== null;
  return (
    <div className={"ai-quiz-item" + (answered ? " ai-quiz-answered" : "")}>
      <div className="ai-quiz-stem">{item.stem}</div>
      <div className="ai-quiz-options">
        {item.options.map((option, i) => (
          <div
            key={option}
            className={
              "ai-quiz-option" +
              (answered && i === item.answer ? " ai-quiz-option-correct" : "") +
              (answered && i === picked && i !== item.answer ? " ai-quiz-option-picked" : "")
            }
            onClick={() => !answered && setPicked(i)}
          >
            {option}
          </div>
        ))}
      </div>
      {answered && (
        <>
          <div className="ai-quiz-explain">
            {picked === item.answer ? t("That's the author's view.") : t("The author sees it differently.")}{" "}
            {item.explain}
          </div>
          {item.quote && (
            <div
              className="ai-quiz-quote"
              title={t("Jump to the text")}
              onClick={() => props.onQuote?.(item.quote)}
            >
              “{item.quote}”
            </div>
          )}
        </>
      )}
    </div>
  );
};

export default QuizQuestion;
