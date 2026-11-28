import { describe, expect, it } from "vitest";
import {
  READING_GOALS_VERSION,
  ReadingGoals,
  buildChapterPreview,
  buildReadingGoalsPrompt,
  collectConceptUsages,
  effectiveAdvice,
  isGoalsValid,
  toReadingGoals,
} from "./readingGoals";
import type { BookGuide } from "./bookGuide";
import type { ChapterPoints } from "./chapterPoints";
import type { ChapterMarks } from "./readingMarks";

const guide: BookGuide = {
  version: 1,
  bookKey: "b",
  sourceHash: "",
  mainline: "全书主线",
  chapters: [
    {
      docIndex: 1,
      title: "第一章",
      summary: "提出系统一与系统二",
      advice: "core",
      reason: "后文依赖",
    },
    {
      docIndex: 2,
      title: "第二章",
      summary: "案例",
      advice: "skim",
      reason: "只是案例",
    },
    {
      docIndex: 3,
      title: "第三章",
      summary: "锚定效应",
      advice: "",
      reason: "",
    },
  ],
  concepts: [
    { term: "系统一", explanation: "快思考", firstDocIndex: 1 },
    { term: "Anchoring", explanation: "锚定", firstDocIndex: 3 },
    { term: "未知", explanation: "x", firstDocIndex: -1 },
  ],
  readingOrder: "",
  costUsd: 0,
  durationMs: 0,
  createdAt: 123,
};

const ctx = {
  bookKey: "b",
  guide,
  purpose: "overview" as const,
  userQuestion: " 我的问题 ",
  durationMs: 5,
};

describe("buildReadingGoalsPrompt", () => {
  it("includes purpose, user question, chapter ids and original advice", () => {
    const p = buildReadingGoalsPrompt(
      "思考",
      guide,
      "solve",
      "如何决策",
      "用中文"
    );
    expect(p).toContain("解决具体问题");
    expect(p).toContain("读者自己的问题：如何决策");
    expect(p).toContain('<chapter id="2"');
    expect(p).toContain("原建议：可略读");
    expect(p).toContain("系统一（快思考）");
    expect(p.endsWith("用中文")).toBe(true);
  });

  it("says so when there is no user question", () => {
    expect(buildReadingGoalsPrompt("思考", guide, "master", "  ")).toContain(
      "没有写具体问题"
    );
  });
});

describe("toReadingGoals", () => {
  it("keeps only valid chapter ids, dedupes and numbers questions", () => {
    const g = toReadingGoals(
      {
        questions: [
          { question: "问题一", chapterIds: [3, 1, 1, 99] },
          { question: "  ", chapterIds: [1] },
          { question: "问题二", chapterIds: "x" },
        ],
        chapters: [
          { id: 2, advice: "core", reason: "目标相关" },
          { id: 2, advice: "skim", reason: "重复" },
          { id: 99, advice: "core", reason: "不存在" },
          { id: 1, advice: "", reason: "无建议" },
        ],
      },
      ctx
    );
    expect(g.version).toBe(READING_GOALS_VERSION);
    expect(g.userQuestion).toBe("我的问题");
    expect(g.questions).toEqual([
      { id: "q1", text: "问题一", docIndexes: [1, 3] },
      { id: "q2", text: "问题二", docIndexes: [] },
    ]);
    expect(g.chapterAdvice).toEqual([
      { docIndex: 2, advice: "core", reason: "目标相关" },
    ]);
    expect(g.guideCreatedAt).toBe(123);
  });

  it("caps questions at five", () => {
    const qs = Array.from({ length: 8 }, (_, i) => ({
      question: `q${i}`,
      chapterIds: [],
    }));
    expect(toReadingGoals({ questions: qs }, ctx).questions).toHaveLength(5);
  });

  it("throws when there is no usable question", () => {
    expect(() => toReadingGoals({ questions: [] }, ctx)).toThrow("empty-goals");
    expect(() => toReadingGoals(null, ctx)).toThrow();
  });
});

const goals: ReadingGoals = {
  version: READING_GOALS_VERSION,
  bookKey: "b",
  purpose: "overview",
  userQuestion: "",
  questions: [
    { id: "q1", text: "什么是锚定", docIndexes: [3] },
    { id: "q2", text: "两个系统", docIndexes: [1, 3] },
  ],
  chapterAdvice: [{ docIndex: 3, advice: "skim", reason: "目标不需要" }],
  guideCreatedAt: 123,
  durationMs: 0,
  createdAt: 0,
};

describe("isGoalsValid", () => {
  it("checks version and book", () => {
    expect(isGoalsValid(goals, "b")).toBe(true);
    expect(isGoalsValid(goals, "other")).toBe(false);
    expect(isGoalsValid({ ...goals, version: 0 }, "b")).toBe(false);
    expect(isGoalsValid(null, "b")).toBe(false);
  });
});

describe("effectiveAdvice", () => {
  it("prefers the goal advice, then falls back to the guide", () => {
    expect(effectiveAdvice(3, guide, goals)).toEqual({
      advice: "skim",
      reason: "目标不需要",
      fromGoal: true,
    });
    expect(effectiveAdvice(1, guide, goals)).toEqual({
      advice: "core",
      reason: "后文依赖",
      fromGoal: false,
    });
    expect(effectiveAdvice(1, null, null)).toEqual({
      advice: "",
      reason: "",
      fromGoal: false,
    });
  });
});

const points = (
  docIndex: number,
  question: string,
  concepts: { term: string; explanation: string }[] = []
): ChapterPoints => ({
  version: 1,
  docIndex,
  chapterTitle: "",
  textHash: "",
  question,
  points: [],
  concepts: concepts.map((c) => ({ ...c, quote: { text: "" } })),
  relation: "",
  truncated: false,
  costUsd: 0,
  durationMs: 0,
  createdAt: 0,
});

describe("buildChapterPreview", () => {
  it("lists earlier concepts mentioned in the chapter and related questions", () => {
    const p = buildChapterPreview({
      docIndex: 3,
      chapterText: "本章回到「系统 一」的话题，并讨论 anchoring。",
      guide,
      points: points(3, "锚定从何而来？"),
      goals,
    });
    expect(p).not.toBeNull();
    expect(p!.question).toBe("锚定从何而来？");
    expect(p!.advice).toBe("skim");
    // Anchoring 首次出现在本章，不算前置；未知概念（-1）不算
    expect(p!.prerequisites.map((c) => c.term)).toEqual(["系统一"]);
    expect(p!.questions.map((q) => q.id)).toEqual(["q1", "q2"]);
  });

  it("falls back to the guide summary when there are no chapter points", () => {
    const p = buildChapterPreview({
      docIndex: 2,
      chapterText: "无关文字",
      guide,
      points: null,
      goals: null,
    });
    expect(p!.question).toBe("案例");
    expect(p!.prerequisites).toEqual([]);
  });

  it("includes at most two reader difficulties and shows them alone", () => {
    const p = buildChapterPreview({
      docIndex: 9,
      chapterText: "x",
      guide: null,
      points: null,
      goals: null,
      peerDifficulties: ["难一", "难二", "难三"],
    });
    expect(p).not.toBeNull();
    expect(p!.peerDifficulties).toEqual(["难一", "难二"]);
  });

  it("returns null when there is nothing to show", () => {
    expect(
      buildChapterPreview({
        docIndex: 9,
        chapterText: "x",
        guide: null,
        points: null,
        goals: null,
      })
    ).toBeNull();
  });
});

describe("collectConceptUsages", () => {
  const marks = (
    annotations: { kind: "term" | "idea"; quote: string; footnote: string }[]
  ) =>
    ({
      annotations: annotations.map((a) => ({ ...a, para: 1, verified: true })),
    }) as unknown as ChapterMarks;

  it("collects one explanation per chapter, preferring chapter points", () => {
    const usages = collectConceptUsages("系统一", [
      {
        docIndex: 3,
        title: "三",
        points: null,
        marks: marks([
          { kind: "term", quote: "系统 一", footnote: "第三章用法" },
        ]),
      },
      {
        docIndex: 1,
        title: "一",
        points: points(1, "", [{ term: "系统一", explanation: "首次定义" }]),
        marks: marks([{ kind: "term", quote: "系统一", footnote: "注脚" }]),
      },
      {
        docIndex: 2,
        title: "二",
        points: null,
        marks: marks([{ kind: "idea", quote: "系统一", footnote: "观点不算" }]),
      },
    ]);
    expect(usages).toEqual([
      {
        docIndex: 1,
        chapterTitle: "一",
        explanation: "首次定义",
        source: "points",
      },
      {
        docIndex: 3,
        chapterTitle: "三",
        explanation: "第三章用法",
        source: "marks",
      },
    ]);
  });

  it("returns nothing for an empty term", () => {
    expect(collectConceptUsages("  ", [])).toEqual([]);
  });
});
