import { describe, expect, it } from "vitest";
import {
  PAGE_BRIEF_VERSION,
  buildPageBriefPrompt,
  chapterPageMarks,
  earlierConceptsFor,
  isChapterBriefsValid,
  mergePageBrief,
  pageKey,
  preparePageParagraphs,
  toPageBrief,
} from "./pageBrief";
import type { PageBrief } from "./pageBrief";

const paragraphs = [
  "Natural selection acts only by the preservation of slight modifications.",
  "As in the case of the pigeons, the breeder selects for minute differences.",
  "This struggle for existence follows from the high rate of increase.",
];
const concepts = [
  { term: "struggle for existence", explanation: "e", firstDocIndex: 8 },
  { term: "pigeons", explanation: "e", firstDocIndex: 6 },
  { term: "later idea", explanation: "e", firstDocIndex: 20 },
];

describe("preparePageParagraphs", () => {
  it("drops page numbers and duplicates and caps the length", () => {
    const out = preparePageParagraphs(["12", "  Some   text here.  ", "Some text here.", "x".repeat(8000), "tail"]);
    expect(out).toEqual(["Some text here."]);
    // PDF 整页一段：按句子切开
    const page = Array.from({ length: 30 }, (_, i) => `Sentence number ${i} is here.`).join(" ");
    const parts = preparePageParagraphs([page]);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.join(" ")).toBe(page);
    // 第一段就超长、又切不开时截断而不是丢弃
    expect(preparePageParagraphs(["y".repeat(8000)])[0].length).toBe(7000);
  });
});

describe("pageKey", () => {
  it("ignores whitespace differences", () => {
    expect(pageKey(3, ["a b", "c"])).toBe(pageKey(3, ["ab c"]));
    expect(pageKey(3, ["a"])).not.toBe(pageKey(4, ["a"]));
  });
});

describe("earlierConceptsFor", () => {
  it("keeps concepts first seen before the chapter", () => {
    expect(earlierConceptsFor(concepts, 9).map((c) => c.term)).toEqual(["struggle for existence", "pigeons"]);
    expect(earlierConceptsFor(concepts, 8).map((c) => c.term)).toEqual(["pigeons"]);
  });
});

describe("buildPageBriefPrompt", () => {
  it("numbers paragraphs and tells the model when no callback is possible", () => {
    const p = buildPageBriefPrompt({
      bookTitle: "Origin",
      chapterTitle: "IV",
      mainline: "M",
      chapter: { docIndex: 9, question: "Q?", ideas: ["i1"], hardSpots: [], keyTerms: [] },
      earlierConcepts: [],
      paragraphs,
      languageLine: "请用中文作答。",
    });
    expect(p).toContain("[2] As in the case");
    expect(p).toContain("本章要回答：Q?");
    expect(p).toContain("不要输出 callback");
    expect(p).not.toContain("容易卡住");
  });
});

describe("toPageBrief", () => {
  const ctx = { docIndex: 9, paragraphs, earlierConcepts: earlierConceptsFor(concepts, 9) };

  it("keeps only marks located on this page, fixing wrong paragraph numbers", () => {
    const b = toPageBrief(
      {
        role: "Introduces selection",
        skimmable: false,
        marks: [
          { kind: "idea", para: 3, quote: "Natural selection acts only by the preservation of slight modifications.", footnote: "f", concept: "" },
          { kind: "term", para: 1, quote: "made up", footnote: "f", concept: "" },
          { kind: "hard", para: 9, quote: "high rate of increase", footnote: "f", concept: "" },
          { kind: "idea", para: 1, quote: "Natural selection acts only by the preservation of slight modifications.", footnote: "dup", concept: "" },
          { kind: "term", para: 1, quote: "x", footnote: "too short", concept: "" },
          { kind: "idea", para: 1, quote: "Natural selection acts", footnote: "", concept: "" },
        ],
      },
      ctx
    );
    expect(b.version).toBe(PAGE_BRIEF_VERSION);
    expect(b.key).toBe(pageKey(9, paragraphs));
    expect(b.marks.map((m) => [m.kind, m.para])).toEqual([
      ["idea", 1],
      ["hard", 3],
    ]);
    expect(b.marks.every((m) => m.verified)).toBe(true);
  });

  it("requires callbacks to point at a known earlier concept", () => {
    const b = toPageBrief(
      {
        role: "",
        skimmable: true,
        marks: [
          { kind: "callback", para: 3, quote: "struggle for existence", footnote: "see ch. III", concept: "Struggle for Existence" },
          { kind: "callback", para: 2, quote: "pigeons", footnote: "f", concept: "" },
          { kind: "callback", para: 1, quote: "Natural selection", footnote: "f", concept: "natural selection" },
        ],
      },
      ctx
    );
    expect(b.skimmable).toBe(true);
    expect(b.marks.map((m) => [m.quote, m.callbackDocIndex])).toEqual([
      ["pigeons", 6],
      ["struggle for existence", 8],
    ]);
  });

  it("tolerates garbage", () => {
    const b = toPageBrief(null, ctx);
    expect(b.marks).toEqual([]);
    expect(b.role).toBe("");
  });
});

describe("mergePageBrief / chapterPageMarks", () => {
  const page = (key: string, quotes: string[]): PageBrief => ({
    version: PAGE_BRIEF_VERSION,
    key,
    docIndex: 9,
    role: "",
    skimmable: false,
    marks: quotes.map((q) => ({ kind: "term", para: 1, quote: q, footnote: "f", verified: true })),
    createdAt: 0,
  });

  it("replaces the same page and de-duplicates marks across pages", () => {
    let b = mergePageBrief(null, page("a", ["x1", "x2"]));
    b = mergePageBrief(b, page("b", ["x2 ", "x3"]));
    b = mergePageBrief(b, page("a", ["x1"]));
    expect(b.pages.map((p) => p.key)).toEqual(["b", "a"]);
    expect(chapterPageMarks(b).map((m) => m.quote)).toEqual(["x2 ", "x3", "x1"]);
    expect(isChapterBriefsValid(b, 9)).toBe(true);
    expect(isChapterBriefsValid(b, 8)).toBe(false);
    expect(chapterPageMarks(null)).toEqual([]);
  });

  it("caps the number of pages per chapter", () => {
    let b: ReturnType<typeof mergePageBrief> | null = null;
    for (let i = 0; i < 70; i++) b = mergePageBrief(b, page("p" + i, []));
    expect(b!.pages).toHaveLength(60);
    expect(b!.pages[0].key).toBe("p10");
  });
});
