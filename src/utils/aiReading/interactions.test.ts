import { describe, expect, it } from "vitest";
import {
  chapterEndInteractions,
  emptyInteractions,
  genreAllowsInteractions,
  isInteractionsValid,
  predictionText,
  toPredictSeed,
  toQuizItems,
  withPrediction,
  withEndSeen,
} from "./interactions";

const chapterText = "自然选择只保留有利的变异，它本身并不创造变异。生存斗争源于繁殖过剩。";

describe("toQuizItems", () => {
  it("keeps valid questions and verifies quotes against the chapter", () => {
    const items = toQuizItems(
      [
        {
          stem: "自然选择的作用是？",
          options: ["创造变异", "保留有利变异"],
          answer: 1,
          explain: "e",
          quote: "自然选择只保留有利的变异",
        },
        { stem: "判断", options: ["对", "错"], answer: 0, explain: "", quote: "书里没有这句话" },
      ],
      chapterText
    );
    expect(items).toHaveLength(2);
    expect(items[0].quote).toBe("自然选择只保留有利的变异");
    expect(items[1].quote).toBe("");
  });

  it("drops questions with a bad answer index or too few options", () => {
    const items = toQuizItems([
      { stem: "a", options: ["x", "y"], answer: 2 },
      { stem: "b", options: ["x"], answer: 0 },
      { stem: "", options: ["x", "y"], answer: 0 },
      { stem: "c", options: ["x", "y"], answer: "1" },
    ]);
    expect(items.map((q) => q.stem)).toEqual(["c"]);
    expect(items[0].answer).toBe(1);
  });

  it("re-indexes the answer after removing duplicate options", () => {
    const items = toQuizItems([{ stem: "q", options: ["A", "A。", "B"], answer: 2, explain: "" }]);
    expect(items[0].options).toEqual(["A", "B"]);
    expect(items[0].answer).toBe(1);
  });

  it("drops quotes when there is no chapter text and keeps at most three", () => {
    const q = { stem: "q", options: ["x", "y"], answer: 0, quote: "自然选择只保留有利的变异" };
    const items = toQuizItems([q, q, q, q]);
    expect(items).toHaveLength(3);
    expect(items[0].quote).toBe("");
  });
});

describe("toPredictSeed", () => {
  it("needs a question, an answer and at least two options", () => {
    expect(toPredictSeed({ question: "Q", options: ["a", "b", "c", "d"], answer: "A" })?.options).toEqual([
      "a",
      "b",
      "c",
    ]);
    expect(toPredictSeed({ question: "Q", options: ["a"], answer: "A" })).toBeNull();
    expect(toPredictSeed({ question: "", options: ["a", "b"], answer: "A" })).toBeNull();
    expect(toPredictSeed(null)).toBeNull();
  });
});

describe("interactions", () => {
  const seed = { question: "Q", options: ["猜一", "猜二"], answer: "作者的回答" };

  it("records predictions and seen quizzes", () => {
    let s = emptyInteractions();
    expect(isInteractionsValid(s)).toBe(true);
    expect(isInteractionsValid({ version: 0 })).toBe(false);
    s = withPrediction(s, 3, { choice: 1, at: 1 });
    expect(predictionText(seed, s.predictions[3])).toBe("猜二");
    s = withPrediction(s, 4, { choice: -1, text: " 我的猜测 ", at: 2 });
    expect(predictionText(seed, s.predictions[4])).toBe("我的猜测");
    s = withEndSeen(withEndSeen(s, 3), 3);
    expect(s.endSeen).toEqual([3]);
  });

  it("builds the chapter-end card only when there is something to show", () => {
    const quiz = toQuizItems([{ stem: "q", options: ["x", "y"], answer: 0 }]);
    let s = emptyInteractions();
    expect(chapterEndInteractions({ chapterKey: 3, quiz: [], predict: seed, interactions: s })).toBeNull();
    const withQuiz = chapterEndInteractions({ chapterKey: 3, quiz, predict: seed, interactions: s });
    expect(withQuiz?.quiz).toHaveLength(1);
    expect(withQuiz?.prediction).toBeNull();
    s = withPrediction(s, 3, { choice: 0, at: 1 });
    const after = chapterEndInteractions({ chapterKey: 3, quiz: [], predict: seed, interactions: s });
    expect(after?.prediction).toEqual({ question: "Q", mine: "猜一", author: "作者的回答" });
    s = withEndSeen(s, 3);
    expect(chapterEndInteractions({ chapterKey: 3, quiz, predict: seed, interactions: s })).toBeNull();
  });

  it("skips reference books", () => {
    expect(genreAllowsInteractions("reference")).toBe(false);
    expect(genreAllowsInteractions("narrative")).toBe(true);
    expect(genreAllowsInteractions(null)).toBe(true);
  });
});
