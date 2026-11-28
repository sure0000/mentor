import { describe, expect, it } from "vitest";
import {
  RECAP_AFTER_MS,
  buildReadingNotesMarkdown,
  buildResumeCard,
} from "./readingReview";
import type { BookGuide } from "./bookGuide";
import type { ChapterPoints } from "./chapterPoints";
import type { ChapterMarks } from "./readingMarks";
import type { ReadingGoals } from "./readingGoals";
import type { ChapterReflection, GoalStatus } from "./chapterReflection";
import type { PeerSummary } from "./peerSummary";

const DAY = 24 * 3600 * 1000;
const NOW = 100 * DAY;

const guide = {
  mainline: "人有两套思维系统",
  chapters: [
    {
      docIndex: 1,
      title: "第一章",
      summary: "两套系统",
      advice: "",
      reason: "",
    },
    { docIndex: 3, title: "第三章", summary: "锚定", advice: "", reason: "" },
  ],
  concepts: [
    { term: "系统一", explanation: "快思考", firstDocIndex: 1 },
    { term: "锚定", explanation: "先入为主", firstDocIndex: 3 },
    { term: "峰终定律", explanation: "记住高峰与结尾", firstDocIndex: 9 },
  ],
} as unknown as BookGuide;

const status = (text: string, level: GoalStatus["level"]): GoalStatus =>
  ({
    question: { id: text, text, docIndexes: [] },
    level,
    answers: [],
  }) as GoalStatus;

describe("buildResumeCard", () => {
  const visit = {
    bookKey: "b",
    lastAt: NOW - 5 * DAY,
    docIndex: 3,
    chapterTitle: "第三章",
  };

  it("summarizes where the reader left off after a few days away", () => {
    const card = buildResumeCard({
      visit,
      now: NOW,
      guide,
      points: { question: "锚定从何而来？" } as ChapterPoints,
      reflection: { summary: "第一印象影响判断" } as ChapterReflection,
      goalStatus: [
        status("什么是锚定", "answered"),
        status("如何纠偏", "partial"),
        status("系统二何时介入", "none"),
      ],
    });
    expect(card).toEqual({
      daysAway: 5,
      chapterTitle: "第三章",
      docIndex: 3,
      chapterQuestion: "锚定从何而来？",
      lastRecap: "第一印象影响判断",
      // 只含截至上次位置出现的概念
      concepts: [
        { term: "系统一", explanation: "快思考" },
        { term: "锚定", explanation: "先入为主" },
      ],
      openQuestions: ["如何纠偏", "系统二何时介入"],
    });
  });

  it("stays quiet for recent visits, first visits and empty books", () => {
    const base = {
      now: NOW,
      guide,
      points: null,
      reflection: null,
      goalStatus: [],
    };
    expect(
      buildResumeCard({
        ...base,
        visit: { ...visit, lastAt: NOW - RECAP_AFTER_MS + 1 },
      })
    ).toBeNull();
    expect(buildResumeCard({ ...base, visit: null })).toBeNull();
    expect(buildResumeCard({ ...base, guide: null, visit })).toBeNull();
  });

  it("falls back to the guide summary for the chapter question", () => {
    const card = buildResumeCard({
      visit,
      now: NOW,
      guide,
      points: null,
      reflection: null,
      goalStatus: [],
    });
    expect(card!.chapterQuestion).toBe("锚定");
  });
});

describe("buildReadingNotesMarkdown", () => {
  const goals = { userQuestion: "我为什么会做错决定？" } as ReadingGoals;
  const goalStatus: GoalStatus[] = [
    {
      question: { id: "q1", text: "什么是锚定", docIndexes: [3] },
      level: "answered",
      answers: [
        {
          docIndex: 3,
          chapterTitle: "第三章",
          level: "answered",
          note: "先入为主的数字",
          quote: "",
          verified: true,
        },
      ],
    },
  ];
  const marks = {
    overview: "锚定无处不在",
    annotations: [
      {
        kind: "idea",
        quote: "任何数字都可能成为锚",
        footnote: "哪怕随机",
        verified: true,
        para: 1,
      },
      { kind: "idea", quote: "编造", footnote: "x", verified: false, para: 0 },
      { kind: "term", quote: "锚定", footnote: "y", verified: true, para: 1 },
    ],
  } as unknown as ChapterMarks;
  const reflection = {
    summary: "数字会影响判断",
    missed: [{ text: "漏了调整不足", quote: "", verified: false }],
    misread: [],
  } as unknown as ChapterReflection;

  const md = buildReadingNotesMarkdown({
    bookTitle: "思考，快与慢",
    author: "卡尼曼",
    exportedAt: new Date("2026-11-28T10:00:00Z"),
    guide,
    goals,
    goalStatus,
    peers: {
      overall: "评价两极",
      gains: [{ point: "很实用" }],
      controversies: [],
    } as unknown as PeerSummary,
    chapters: [
      {
        docIndex: 3,
        title: "第三章",
        points: null,
        marks,
        reflection,
        highlights: [{ text: "锚定效应", note: "联想到砍价" }],
      },
      {
        docIndex: 1,
        title: "第一章",
        points: null,
        marks: null,
        reflection: null,
        highlights: [],
      },
    ],
  });

  it("puts the reader's own content first and labels AI content", () => {
    expect(
      md.startsWith("# 《思考，快与慢》读书笔记\n\n卡尼曼 · 导出于 2026-11-28")
    ).toBe(true);
    expect(md).toContain("## 我的阅读目标\n\n> 我为什么会做错决定？");
    expect(md).toContain(
      "1. 什么是锚定（已回答）\n   - 《第三章》：先入为主的数字"
    );
    expect(md.indexOf("**我的复述**")).toBeLessThan(
      md.indexOf("**本章要点（AI 伴读）**")
    );
    expect(md).toContain("**复述反馈（AI）**\n\n- 遗漏：漏了调整不足");
    expect(md).toContain("> 锚定效应\n\n  笔记：联想到砍价");
    expect(md).toContain("- 「任何数字都可能成为锚」——哪怕随机");
    expect(md).not.toContain("编造");
    expect(md).toContain("## 其他读者怎么看（豆瓣，AI 归纳）");
  });

  it("skips chapters the reader has nothing for", () => {
    expect(md).not.toContain("### 第一章");
    expect(md).not.toMatch(/\n{3,}/);
  });
});
