import { describe, expect, it } from "vitest";
import {
  DEBATE_SCHEMA,
  authorFeaturesFor,
  authorQuestion,
  authorReplyQuestion,
  buildDebatePrompt,
  debateKey,
  isDebateFileValid,
  toCounterpoints,
} from "./authorDebate";

describe("authorFeaturesFor", () => {
  it("follows the per-genre table", () => {
    expect(authorFeaturesFor("argument")).toEqual({ ask: true, debate: true });
    expect(authorFeaturesFor("narrative")).toEqual({ ask: true, debate: false });
    expect(authorFeaturesFor("textbook")).toEqual({ ask: false, debate: true });
    expect(authorFeaturesFor("reference")).toEqual({ ask: false, debate: false });
    // 原文模式没有识别结果时都提供
    expect(authorFeaturesFor(null)).toEqual({ ask: true, debate: true });
  });
});

describe("toCounterpoints", () => {
  it("drops incomplete or repeated thinkers and keeps at most three", () => {
    const out = toCounterpoints({
      counters: [
        { who: "卡尔·波普尔", point: "不可证伪" },
        { who: "卡尔 · 波普尔", point: "重复" },
        { who: "", point: "无名" },
        { who: "古尔德", point: "" },
        { who: "古尔德", point: "间断平衡" },
        { who: "拉马克主义", point: "获得性遗传" },
        { who: "第四个", point: "多余" },
      ],
    });
    expect(out.map((c) => c.who)).toEqual(["卡尔·波普尔", "古尔德", "拉马克主义"]);
    expect(toCounterpoints(null)).toEqual([]);
  });
});

describe("prompts", () => {
  it("includes the claim and relevant critiques", () => {
    const p = buildDebatePrompt({
      bookTitle: "物种起源",
      work: "On the Origin of Species — Darwin",
      chapterTitle: "第四章",
      claim: "自然选择是变异的主要筛选机制",
      critiques: ["缺少遗传机制"],
      languageLine: "用中文",
    });
    expect(p).toContain("自然选择是变异的主要筛选机制");
    expect(p).toContain("- 缺少遗传机制");
    expect(DEBATE_SCHEMA.required).toEqual(["counters"]);
  });

  it("frames questions to the author", () => {
    expect(authorQuestion("主张", " 为什么？ ")).toBe("针对作者的这条主张：「主张」\n读者的问题或质疑：为什么？");
    expect(authorReplyQuestion("主张", { who: "古尔德", point: "间断平衡。" })).toContain("古尔德反驳说：间断平衡。 你会怎么回应？");
  });

  it("keys debates by normalized claim", () => {
    expect(debateKey("A claim.")).toBe(debateKey("a claim"));
    expect(isDebateFileValid({ version: 1, items: {} })).toBe(true);
    expect(isDebateFileValid({ version: 0, items: {} })).toBe(false);
  });
});
