import { describe, expect, it } from "vitest";
import {
  SAVED_ANSWERS_VERSION,
  anchorKey,
  anchorProbe,
  appendTurn,
  emptySavedAnswers,
  findSavedAnswer,
  isSavedAnswersValid,
  markableAnswers,
  removeSavedAnswer,
  replaceTurn,
  savedAnswerId,
  type SavedTurn,
} from "./savedAnswers";

const turn = (question: string, content = "answer", at = 1000): SavedTurn => ({
  question,
  content,
  sources: [],
  usage: "1.0s",
  createdAt: at,
});

const base = (kind: "ask" | "explain" | "author" = "explain", docIndex = 3, anchor = "So strange an accident") =>
  appendTurn(emptySavedAnswers(), { kind, docIndex, anchor, turn: turn("rephrase") });

describe("savedAnswers", () => {
  it("同一条记录（kind + doc + anchor）追加轮次，不同锚点各自一条", () => {
    let file = base();
    file = appendTurn(file, {
      kind: "explain",
      docIndex: 3,
      anchor: "So strange an accident",
      turn: turn("example", "second", 2000),
    });
    file = appendTurn(file, {
      kind: "explain",
      docIndex: 3,
      anchor: "another passage",
      turn: turn("rephrase", "other", 3000),
    });
    expect(file.items).toHaveLength(2);
    const first = file.items.find((i) => i.anchor === "So strange an accident")!;
    expect(first.turns.map((t) => t.question)).toEqual(["rephrase", "example"]);
    expect(first.updatedAt).toBe(2000);
    // 问 AI 与没看懂针对同一段文字，也各算一条
    file = appendTurn(file, {
      kind: "ask",
      docIndex: 3,
      anchor: "So strange an accident",
      turn: turn("作者为什么这么说？", "ask answer", 4000),
    });
    expect(file.items).toHaveLength(3);
  });

  it("id 稳定：空白、大小写与全半角不同的锚点落到同一条", () => {
    expect(savedAnswerId("explain", 3, "abc def")).toBe(
      savedAnswerId("explain", 3, "  ABC   def ")
    );
    expect(savedAnswerId("explain", 3, "abc")).not.toBe(
      savedAnswerId("author", 3, "abc")
    );
    expect(savedAnswerId("explain", 3, "abc")).not.toBe(
      savedAnswerId("explain", 4, "abc")
    );
  });

  it("replaceTurn 只改指定轮次，越界或 id 不符时原样返回", () => {
    let file = base();
    file = appendTurn(file, {
      kind: "explain",
      docIndex: 3,
      anchor: "So strange an accident",
      turn: turn("example", "old", 2000),
    });
    const id = file.items[0].id;
    const next = replaceTurn(file, id, 1, turn("example", "new", 5000));
    expect(next.items[0].turns[1].content).toBe("new");
    expect(next.items[0].turns[1].createdAt).toBe(5000);
    expect(next.items[0].turns[0].content).toBe("answer");
    expect(next.items[0].updatedAt).toBe(5000);

    const miss = replaceTurn(file, "nope", 1, turn("example", "x"));
    expect(miss.items[0].turns[1].content).toBe("old");
    const oob = replaceTurn(file, id, 9, turn("example", "x"));
    expect(oob.items[0].turns).toHaveLength(2);
  });

  it("findSavedAnswer / removeSavedAnswer", () => {
    let file = base("author", 5, "Man is born free");
    const found = findSavedAnswer(file, "author", 5, "Man is born free");
    expect(found?.turns[0].question).toBe("rephrase");
    expect(findSavedAnswer(file, "ask", 5, "Man is born free")).toBeNull();
    file = removeSavedAnswer(file, found!.id);
    expect(file.items).toHaveLength(0);
  });

  it("书页标记只取本章、有轮次、锚点够长的记录", () => {
    let file = emptySavedAnswers();
    file = appendTurn(file, { kind: "explain", docIndex: 2, anchor: "ab", turn: turn("rephrase") });
    file = appendTurn(file, {
      kind: "explain",
      docIndex: 2,
      anchor: "a long enough passage",
      turn: turn("rephrase"),
    });
    file = appendTurn(file, {
      kind: "explain",
      docIndex: 9,
      anchor: "another long passage",
      turn: turn("rephrase"),
    });
    const marks = markableAnswers(file, 2);
    expect(marks.map((m) => m.anchor)).toEqual(["a long enough passage"]);
    // 「ab」不足 4 字不画
  });

  it("校验：版本不符或条目损坏时不认", () => {
    expect(isSavedAnswersValid(base())).toBe(true);
    expect(isSavedAnswersValid({ version: 99, items: [] })).toBe(false);
    expect(isSavedAnswersValid({ version: SAVED_ANSWERS_VERSION, items: [{}] })).toBe(false);
    expect(isSavedAnswersValid(null)).toBe(false);
  });

  it("anchorKey 规范化；anchorProbe 截断到 40 字", () => {
    expect(anchorKey("  A   B ")).toBe(anchorKey("a b"));
    expect(anchorProbe("x".repeat(100))).toHaveLength(40);
  });
});
