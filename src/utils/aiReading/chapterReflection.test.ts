import { describe, expect, it } from "vitest";
import {
  ChapterReflection,
  REFLECTION_VERSION,
  buildReflectionPrompt,
  compareHighlights,
  isReflectionValid,
  overlaps,
  summarizeGoalProgress,
  toChapterReflection,
} from "./chapterReflection";
import type { ChapterMarks } from "./readingMarks";
import type { ReadingGoals } from "./readingGoals";

const TEXT = [
  "所谓信道容量，是指信道在单位时间内能够可靠传输的最大信息量。",
  "香农证明了，只要传输速率低于信道容量，就存在编码方法使错误率任意小。",
  "这个结论在当时令人震惊。",
].join("\n");

const questions = [
  { id: "q1", text: "什么是信道容量？", docIndexes: [1] },
  { id: "q2", text: "噪声如何影响通信？", docIndexes: [2] },
];

const marks = {
  overview: "信道容量决定了可靠通信的上限",
  annotations: [
    {
      kind: "idea",
      para: 2,
      quote: "只要传输速率低于信道容量，就存在编码方法使错误率任意小",
      footnote: "",
      verified: true,
    },
    {
      kind: "idea",
      para: 3,
      quote: "这个结论在当时令人震惊",
      footnote: "",
      verified: true,
    },
    {
      kind: "idea",
      para: 9,
      quote: "编造的观点",
      footnote: "",
      verified: false,
    },
    { kind: "term", para: 1, quote: "信道容量", footnote: "", verified: true },
  ],
} as unknown as ChapterMarks;

const ctx = {
  docIndex: 1,
  chapterTitle: "第一章",
  chapterText: TEXT,
  summary: " 本章讲信道容量 ",
  questions,
  durationMs: 3,
};

describe("buildReflectionPrompt", () => {
  it("includes core ideas, guiding questions and the reader summary, truncating long chapters", () => {
    const p = buildReflectionPrompt({
      bookTitle: "信息论",
      chapterTitle: "第一章",
      chapterText: TEXT,
      marks,
      questions,
      summary: "我的复述",
      maxChars: 10,
      languageLine: "用中文",
    });
    expect(p).toContain(
      "本章核心主张（伴读已生成）：信道容量决定了可靠通信的上限"
    );
    expect(p).toContain("- 这个结论在当时令人震惊");
    expect(p).not.toContain("- 信道容量\n"); // 术语不列入核心观点
    expect(p).toContain("[q2] 噪声如何影响通信？");
    expect(p).toContain("…（本章后文略）");
    expect(p).toContain("<reader_summary>\n我的复述\n</reader_summary>");
  });

  it("asks for empty goals when there are no guiding questions", () => {
    const p = buildReflectionPrompt({
      bookTitle: "b",
      chapterTitle: "c",
      chapterText: TEXT,
      marks: null,
      questions: [],
      summary: "s",
      maxChars: 1000,
    });
    expect(p).toContain("goals 输出空数组");
  });
});

describe("toChapterReflection", () => {
  it("verifies quotes and keeps only known guiding questions", () => {
    const r = toChapterReflection(
      {
        covered: [
          { text: "说对了定义", quote: "单位时间内能够可靠传输的最大信息量" },
        ],
        missed: [
          { text: "漏了香农定理", quote: "编造的原文" },
          { text: "  ", quote: "" },
        ],
        misread: [],
        comment: "抓住了主线",
        goals: [
          {
            id: "[q1]",
            level: "answered",
            note: "最大可靠信息量",
            quote: "单位时间内能够可靠传输的最大信息量",
          },
          { id: "q1", level: "partial", note: "重复", quote: "" },
          {
            id: "q2",
            level: "none",
            note: "不该保留",
            quote: "这个结论在当时令人震惊",
          },
          { id: "q9", level: "answered", note: "不存在", quote: "" },
        ],
      },
      ctx
    );
    expect(r.version).toBe(REFLECTION_VERSION);
    expect(r.summary).toBe("本章讲信道容量");
    expect(r.covered).toEqual([
      {
        text: "说对了定义",
        quote: "单位时间内能够可靠传输的最大信息量",
        verified: true,
      },
    ]);
    expect(r.missed).toEqual([
      { text: "漏了香农定理", quote: "编造的原文", verified: false },
    ]);
    expect(r.goalProgress).toEqual([
      {
        goalId: "q1",
        level: "answered",
        note: "最大可靠信息量",
        quote: "单位时间内能够可靠传输的最大信息量",
        verified: true,
      },
      { goalId: "q2", level: "none", note: "", quote: "", verified: false },
    ]);
    expect(isReflectionValid(r, { docIndex: 1, text: TEXT })).toBe(true);
    expect(isReflectionValid(r, { docIndex: 1, text: TEXT + "改" })).toBe(
      false
    );
  });

  it("throws when the model returned nothing useful", () => {
    expect(() =>
      toChapterReflection(
        { covered: [], missed: [], misread: [], comment: "" },
        ctx
      )
    ).toThrow();
    expect(() => toChapterReflection(null, ctx)).toThrow();
  });
});

describe("summarizeGoalProgress", () => {
  const goals = { questions } as unknown as ReadingGoals;
  const refl = (
    docIndex: number,
    progress: ChapterReflection["goalProgress"]
  ) =>
    ({
      docIndex,
      chapterTitle: `第${docIndex}章`,
      goalProgress: progress,
    }) as ChapterReflection;

  it("takes the best level across chapters and lists answers in chapter order", () => {
    const s = summarizeGoalProgress(goals, [
      refl(3, [
        {
          goalId: "q1",
          level: "answered",
          note: "完整",
          quote: "",
          verified: false,
        },
      ]),
      refl(1, [
        {
          goalId: "q1",
          level: "partial",
          note: "部分",
          quote: "",
          verified: false,
        },
        { goalId: "q2", level: "none", note: "", quote: "", verified: false },
      ]),
    ]);
    expect(s[0].level).toBe("answered");
    expect(s[0].answers.map((a) => [a.docIndex, a.level])).toEqual([
      [1, "partial"],
      [3, "answered"],
    ]);
    expect(s[1]).toMatchObject({ level: "none", answers: [] });
  });
});

describe("overlaps", () => {
  it("matches containment and shared runs, ignoring punctuation", () => {
    expect(
      overlaps(
        "只要传输速率低于信道容量",
        "香农证明了，只要传输速率低于信道容量，就存在"
      )
    ).toBe(true);
    // 跨句高亮：共享「编码方法使错误率任意小」
    expect(
      overlaps(
        "编码方法使错误率任意小。这个结论",
        "就存在编码方法使错误率任意小"
      )
    ).toBe(true);
    // 只共享 6 个字（低于 8 字阈值）不算
    expect(
      overlaps("错误率任意小。这个结论", "就存在编码方法使错误率任意小")
    ).toBe(false);
    expect(overlaps("完全无关的一句话", "信道容量")).toBe(false);
    expect(overlaps("", "x")).toBe(false);
  });
});

describe("compareHighlights", () => {
  it("splits located core ideas into highlighted and missed", () => {
    const c = compareHighlights(
      ["就存在编码方法使错误率任意小", "  ", "信道容量"],
      marks
    );
    expect(c.highlightCount).toBe(2);
    expect(c.matchedIdeas).toEqual([
      "只要传输速率低于信道容量，就存在编码方法使错误率任意小",
    ]);
    expect(c.missedIdeas).toEqual(["这个结论在当时令人震惊"]);
  });

  it("handles chapters without marks", () => {
    expect(compareHighlights(["a"], null)).toEqual({
      matchedIdeas: [],
      missedIdeas: [],
      highlightCount: 1,
    });
  });
});
