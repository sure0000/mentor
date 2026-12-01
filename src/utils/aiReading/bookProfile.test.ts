import { describe, expect, it } from "vitest";
import {
  BOOK_PROFILE_VERSION,
  buildBookIdentityPrompt,
  buildBookProfilePrompt,
  estimateProfileCost,
  indexFingerprint,
  isProfileValid,
  judgeFamiliarity,
  mergeProfileBatches,
  profileChapterOf,
  profileChapters,
  splitProfileBatches,
  toBookIdentity,
  toBookProfile,
} from "./bookProfile";
import { entryForDoc, guideEntryFor } from "./bookGuide";
import type { BookIdentity } from "./bookProfile";
import type { IndexChapter } from "./indexText";

const ch = (docIndex: number, title: string, text: string, extra: Partial<IndexChapter> = {}): IndexChapter => ({
  docIndex,
  href: "",
  title,
  inToc: true,
  text,
  ...extra,
});

const pad = (s: string) => s + "。".repeat(220);

const chapters = [
  ch(0, "版权页", "短"),
  ch(1, "第一章 两个系统", pad("系统1 运行是无意识且快速的，系统2 需要专注。启动效应与认知放松。")),
  ch(2, "第二章 注意力", pad("瞳孔扩张说明脑力消耗，懒惰的控制者。")),
  ch(3, "第三章 锚定", pad("锚定效应：随机数字影响估计。")),
];

const identity = (extra: Partial<BookIdentity> = {}): BookIdentity => ({
  recognized: true,
  work: "Thinking, Fast and Slow — Daniel Kahneman",
  edition: "中译本",
  genre: "argument",
  probes: [],
  hitRate: 1,
  familiarity: "familiar",
  ...extra,
});

describe("profileChapters", () => {
  it("drops short or failed docs and merges adjacent same-title pages", () => {
    const list = profileChapters({
      chapters: [
        ...chapters,
        ch(4, "第三章 锚定", pad("锚定第二页")),
        ch(5, "第四章", pad("失败"), { error: "x" }),
      ],
    });
    expect(list.map((c) => c.docIndex)).toEqual([1, 2, 3]);
    expect(list[2].text).toContain("锚定第二页");
  });
});

describe("toBookIdentity", () => {
  const list = profileChapters({ chapters });

  it("verifies probe terms against the local text", () => {
    const r = toBookIdentity(
      {
        recognized: true,
        work: "思考，快与慢",
        edition: "",
        genre: "argument",
        probes: [
          { id: 1, terms: ["启动效应", "认知放松", "不存在的词"] },
          { id: 2, terms: ["瞳孔扩张", "懒惰的控制者"] },
        ],
      },
      list
    );
    expect(r.probes).toHaveLength(2);
    expect(r.probes[0].terms.map((t) => t.hit)).toEqual([true, true, false]);
    expect(r.hitRate).toBeCloseTo(4 / 5);
    expect(r.familiarity).toBe("familiar");
  });

  it("ignores unknown ids, duplicated ids, title words and short latin words", () => {
    const r = toBookIdentity(
      {
        recognized: true,
        genre: "weird",
        probes: [
          { id: 99, terms: ["启动效应"] },
          { id: 1, terms: ["两个系统", "the", "启动效应"] },
          { id: 1, terms: ["认知放松"] },
        ],
      },
      list
    );
    expect(r.genre).toBe("other");
    expect(r.probes).toHaveLength(1);
    expect(r.probes[0].terms.map((t) => t.term)).toEqual(["启动效应"]);
  });

  it("is unfamiliar when the model does not recognize the book", () => {
    const r = toBookIdentity({ recognized: false, work: "猜的", probes: [{ id: 1, terms: ["启动效应"] }] }, list);
    expect(r.familiarity).toBe("unfamiliar");
    expect(r.work).toBe("");
  });

  it("is unfamiliar when the model claims to know the book but probes miss", () => {
    const r = toBookIdentity(
      { recognized: true, genre: "argument", probes: [{ id: 1, terms: ["量子纠缠", "黑洞", "相对论"] }] },
      list
    );
    expect(r.hitRate).toBe(0);
    expect(r.familiarity).toBe("unfamiliar");
  });

  it("tolerates garbage", () => {
    expect(toBookIdentity(null, list).familiarity).toBe("unfamiliar");
  });
});

describe("judgeFamiliarity", () => {
  it("uses the thresholds", () => {
    expect(judgeFamiliarity(true, 0.6, 5)).toBe("familiar");
    expect(judgeFamiliarity(true, 0.4, 5)).toBe("partial");
    expect(judgeFamiliarity(true, 0.2, 5)).toBe("unfamiliar");
    expect(judgeFamiliarity(true, 1, 0)).toBe("unfamiliar");
    expect(judgeFamiliarity(false, 1, 5)).toBe("unfamiliar");
  });
});

describe("prompts", () => {
  const list = profileChapters({ chapters });

  it("identity prompt lists ids and the opening text, but no empty author line", () => {
    const p = buildBookIdentityPrompt({ bookTitle: "思考，快与慢", author: "", publisher: "", chapters: list });
    expect(p).toContain('<chapter id="1" title="第一章 两个系统"/>');
    expect(p).toContain("正文开头");
    expect(p).not.toContain("作者：");
  });

  it("profile prompt adds spoiler and partial instructions only when needed", () => {
    const base = { bookTitle: "书", author: "", chapters: list, languageLine: "请用中文作答。" };
    const plain = buildBookProfilePrompt({ ...base, identity: identity() });
    expect(plain).toContain('chars="');
    expect(plain).not.toContain("叙事类");
    expect(plain).not.toContain("了解可能不完整");
    const novel = buildBookProfilePrompt({ ...base, identity: identity({ genre: "narrative", familiarity: "partial" }) });
    expect(novel).toContain("叙事类");
    expect(novel).toContain("了解可能不完整");
  });

  it("profile prompt describes the batch", () => {
    const p = buildBookProfilePrompt({
      bookTitle: "书",
      author: "",
      chapters: list,
      languageLine: "",
      identity: identity(),
      batch: { part: 2, parts: 3, total: 100, mainline: "主线" },
    });
    expect(p).toContain("第 2 批");
    expect(p).toContain("主线");
  });
});

describe("splitProfileBatches / mergeProfileBatches", () => {
  it("splits evenly", () => {
    const parts = splitProfileBatches(Array.from({ length: 81 }, (_, i) => i), 40);
    expect(parts.map((p) => p.length)).toEqual([27, 27, 27]);
    expect(splitProfileBatches([1, 2], 40)).toEqual([[1, 2]]);
  });

  it("merges chapters and de-duplicates concepts", () => {
    const m = mergeProfileBatches([
      { mainline: "M", chapters: [{ id: 1 }], concepts: [{ term: "锚定" }] },
      { chapters: [{ id: 2 }], concepts: [{ term: "锚定 " }, { term: "启动" }] },
    ]);
    expect(m.mainline).toBe("M");
    expect((m.chapters as unknown[]).length).toBe(2);
    expect((m.concepts as unknown[]).length).toBe(2);
  });
});

describe("toBookProfile", () => {
  const list = profileChapters({ chapters });
  const index = { bookKey: "k", bookMd5: "md5", chapters };
  const ctx = { index, chapters: list, identity: identity(), costUsd: 0.02, durationMs: 5 };

  it("builds a knowledge guide compatible with BookGuide", () => {
    const p = toBookProfile(
      {
        mainline: "两个系统",
        chapters: [
          { id: 2, summary: "注意力", question: "Q2", ideas: ["i"], hardSpots: [], keyTerms: ["懒惰的控制者"], advice: "core", reason: "r" },
          { id: 99, summary: "x" },
          { id: 1, summary: "系统", question: "Q1", ideas: [], hardSpots: ["h"], keyTerms: [], advice: "bad", reason: "ignored" },
        ],
        concepts: [
          { term: "锚定效应", explanation: "e", firstId: 3 },
          { term: "未知", explanation: "e", firstId: 42 },
          { term: "", explanation: "e", firstId: 1 },
        ],
        readingOrder: "",
        context: { background: "b", influences: ["Tversky"], critiques: [], related: [] },
      },
      ctx
    );
    expect(p.version).toBe(BOOK_PROFILE_VERSION);
    expect(p.guide.source).toBe("knowledge");
    expect(p.guide.chapters.map((c) => c.docIndex)).toEqual([1, 2, 3]);
    expect(p.guide.chapters[0].advice).toBe("");
    expect(p.guide.chapters[0].reason).toBe("");
    expect(p.guide.chapters[1].advice).toBe("core");
    expect(p.guide.chapters[2].summary).toBe("");
    expect(p.chapters[0].hardSpots).toEqual(["h"]);
    expect(p.guide.concepts.map((c) => c.firstDocIndex)).toEqual([3, -1]);
    expect(p.context.influences).toEqual(["Tversky"]);
    expect(p.indexHash).toBe(indexFingerprint(index));
    expect(isProfileValid(p, index)).toBe(true);
    expect(isProfileValid(p, { ...index, bookMd5: "other" })).toBe(false);
  });

  it("keeps quiz and prediction seeds, verifying quotes against the chapter text", () => {
    const p = toBookProfile(
      {
        mainline: "两个系统",
        chapters: [
          {
            id: 3,
            summary: "锚定",
            quiz: [
              { stem: "锚定效应指？", options: ["随机数字影响估计", "记忆偏差"], answer: 0, explain: "e", quote: "随机数字影响估计" },
              { stem: "坏题", options: ["x"], answer: 0 },
            ],
            predict: { question: "Q", options: ["a", "b"], answer: "A" },
          },
        ],
        concepts: [],
        context: {},
      },
      ctx
    );
    const c3 = p.chapters.find((c) => c.docIndex === 3)!;
    expect(c3.quiz).toHaveLength(1);
    expect(c3.quiz![0].quote).toBe("随机数字影响估计");
    expect(c3.predict?.answer).toBe("A");
    expect(p.chapters.find((c) => c.docIndex === 1)?.predict ?? null).toBeNull();
  });

  it("throws without a main line", () => {
    expect(() => toBookProfile({ chapters: [] }, ctx)).toThrow();
  });
});

describe("entryForDoc / guideEntryFor", () => {
  const entries = [{ docIndex: 1 }, { docIndex: 5 }, { docIndex: 9 }];

  it("matches exactly for text guides", () => {
    expect(entryForDoc(entries, 5, false)?.docIndex).toBe(5);
    expect(entryForDoc(entries, 6, false)).toBeNull();
  });

  it("maps later pages of a chapter to its first page for knowledge guides", () => {
    expect(entryForDoc(entries, 6, true)?.docIndex).toBe(5);
    expect(entryForDoc(entries, 0, true)).toBeNull();
    expect(entryForDoc(entries, -1, true)).toBeNull();
  });

  it("uses the guide source", () => {
    const guide = { source: "knowledge", chapters: entries } as never;
    expect(guideEntryFor(guide, 7)?.docIndex).toBe(5);
    expect(guideEntryFor({ chapters: entries } as never, 7)).toBeNull();
    expect(profileChapterOf({ chapters: entries } as never, 10)?.docIndex).toBe(9);
  });
});

describe("estimateProfileCost", () => {
  it("is much cheaper than chapter-by-chapter reading", () => {
    const e = estimateProfileCost(20);
    expect(e.calls).toBe(2);
    expect(e.costHigh).toBeLessThan(0.2);
    expect(e.costLow).toBeLessThan(e.costHigh);
  });
});

import { buildProfileBackground, dependentConcepts } from "./bookProfile";

describe("buildProfileBackground", () => {
  const guide = {
    source: "knowledge" as const,
    mainline: "主线",
    chapters: [
      { docIndex: 1, title: "第一章", summary: "", advice: "" as const, reason: "" },
      { docIndex: 5, title: "第二章", summary: "", advice: "" as const, reason: "" },
    ],
    concepts: [
      { term: "锚定", explanation: "a", firstDocIndex: 1 },
      { term: "启动", explanation: "b", firstDocIndex: 5 },
    ],
  };

  it("includes the main line, chapter points and only earlier concepts", () => {
    const bg = buildProfileBackground({
      guide,
      chapter: { docIndex: 5, question: "Q", ideas: ["i"], hardSpots: [], keyTerms: [] },
      chapterStart: 5,
    });
    expect(bg).toContain("全书主线：主线");
    expect(bg).toContain("本章要回答：Q");
    expect(bg).toContain("锚定（首次出现：第一章）");
    expect(bg).not.toContain("启动");
    expect(bg).not.toContain("容易卡住");
  });

  it("is empty without a guide", () => {
    expect(buildProfileBackground({ guide: null, chapter: null, chapterStart: 0 })).toBe("");
  });
});

describe("dependentConcepts", () => {
  const concepts = [
    { term: "natural selection", firstDocIndex: 4 },
    { term: "struggle for existence", firstDocIndex: 8 },
    { term: "divergence", firstDocIndex: 9 },
  ];

  it("prefers earlier concepts mentioned in the selection", () => {
    expect(
      dependentConcepts(concepts, 9, "Through the Struggle for Existence, natural selection acts", []).map((c) => c.term)
    ).toEqual(["natural selection", "struggle for existence"]);
  });

  it("falls back to the chapter's key terms, still only earlier ones", () => {
    expect(dependentConcepts(concepts, 9, "nothing here", ["Natural Selection", "divergence"]).map((c) => c.term)).toEqual([
      "natural selection",
    ]);
  });
});
