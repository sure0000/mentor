import { describe, expect, it } from "vitest";
import {
  PEER_QUOTES_VERSION,
  buildParagraphTable,
  indexFingerprint,
  isPeerQuotesValid,
  locatePeerQuotes,
  locatePiece,
  quotesForChapter,
  splitQuotePieces,
  textLanguage,
} from "./peerQuotes";
import type { BookIndex } from "./indexText";
import type { PeerQuote } from "../request/doubanPeers";

const index: BookIndex = {
  version: 1,
  bookKey: "b",
  md5: "",
  size: 0,
  totalChars: 0,
  createdAt: 0,
  chapters: [
    {
      docIndex: 2,
      href: "",
      title: "第一章",
      inToc: true,
      text: [
        "简单说来，如果你听从自己的直觉，就常常会因为把随机事件看做是有规律的事件而犯错。",
        "我们都非常愿意相信生活中大多数事情并不是随机的。",
      ].join("\n"),
    },
    {
      docIndex: 5,
      href: "",
      title: "第十三章",
      inToc: true,
      text: [
        "斯洛维克想摆脱专家对风险判断的绝对控制，因此他对专家的理论依据——风险是客观的——发起了挑战。",
        "我们的大脑解决小风险的能力有一个基本限度：我们要么完全忽视风险，要么过于重视风险，没有中间地带。",
      ].join("\n"),
    },
  ],
} as unknown as BookIndex;

const q = (text: string, likes = 1): PeerQuote => ({
  id: text.slice(0, 4),
  text,
  likes,
  chapterHint: "",
});

describe("textLanguage", () => {
  it("treats Chinese with English terms as Chinese", () => {
    expect(
      textLanguage(
        "效用层叠（availability cascade）：媒体报道能抓住部分公众的注意力"
      )
    ).toBe("zh");
    expect(textLanguage("I, like the arch-fiend, bore a hell within me.")).toBe(
      "other"
    );
    expect(textLanguage("123")).toBe("other");
  });
});

describe("splitQuotePieces", () => {
  it("splits on line breaks and ellipses and drops short pieces", () => {
    expect(
      splitQuotePieces(
        "第一段足够长的一句摘录内容在这里。\n短句\n“第二段也足够长的一句话在这里”……第三段被省略号隔开的句子也足够长"
      )
    ).toEqual([
      "第一段足够长的一句摘录内容在这里。",
      "第二段也足够长的一句话在这里",
      "第三段被省略号隔开的句子也足够长",
    ]);
  });
});

describe("locatePiece", () => {
  const table = buildParagraphTable(index);
  it("finds exact pieces ignoring punctuation", () => {
    const hit = locatePiece("要么完全忽视风险 要么过于重视风险", table);
    expect(hit).toMatchObject({ exact: true, entry: { docIndex: 5, para: 2 } });
  });
  it("finds near matches with typos within one paragraph", () => {
    const hit = locatePiece(
      "如果你听从自己的直觉，就经常会因为把随机事件看作是有规律的事件而犯错",
      table
    );
    expect(hit).toMatchObject({
      exact: false,
      entry: { docIndex: 2, para: 1 },
    });
  });
  it("keeps searching later chapters after a weaker candidate", () => {
    // 第一章有部分相同的词，第十三章才是完整出处
    const hit = locatePiece(
      "我们的大脑解决小风险的能立有一个基本限度：我们要么完全忽视风险",
      table
    );
    expect(hit).toMatchObject({
      exact: false,
      entry: { docIndex: 5, para: 2 },
    });
  });
  it("rejects unrelated or short text", () => {
    expect(
      locatePiece("这是一句和这本书完全无关的读后感而已", table)
    ).toBeNull();
    expect(locatePiece("风险", table)).toBeNull();
  });
});

describe("locatePeerQuotes", () => {
  it("merges quotes on the same paragraph, skips other languages and counts stats", () => {
    const r = locatePeerQuotes({
      bookKey: "b",
      subjectId: "1",
      index,
      bookLanguage: "zh",
      quotes: [
        q(
          "斯洛维克想摆脱专家对风险判断的绝对控制，因此他对专家的理论依据——风险是客观的——发起了挑战。\n“风险界定是一种权力运作。”",
          54
        ),
        q("斯洛维克想摆脱专家对风险判断的绝对控制", 3),
        q("我们都非常愿意相信生活中大多数事情并不是随机的。", 16),
        q(
          "This short example illustrates a broad story about regret and action.",
          9
        ),
        q("看完这段话我就支持斯诺登了，写得真好啊真好", 2),
        q("好书", 1),
      ],
    });
    expect(r.version).toBe(PEER_QUOTES_VERSION);
    expect(r.stats).toEqual({
      total: 6,
      otherLanguage: 1,
      tooShort: 1,
      located: 3,
    });
    expect(
      r.located.map((x) => [x.docIndex, x.para, x.readers, x.likes, x.exact])
    ).toEqual([
      [5, 1, 2, 57, true],
      [2, 2, 1, 16, true],
    ]);
    // 合并时保留更长的那段原文
    expect(
      r.located[0].text.startsWith(
        "斯洛维克想摆脱专家对风险判断的绝对控制，因此"
      )
    ).toBe(true);
    expect(isPeerQuotesValid(r, index)).toBe(true);
    expect(quotesForChapter(r, 2)).toHaveLength(1);
    expect(quotesForChapter(null, 2)).toEqual([]);
  });

  it("uses the whole paragraph for near matches", () => {
    const r = locatePeerQuotes({
      bookKey: "b",
      subjectId: "1",
      index,
      bookLanguage: "zh",
      quotes: [
        q(
          "如果你听从自己的直觉，就经常会因为把随机事件看作是有规律的事件而犯错"
        ),
      ],
    });
    // 近似命中：记录书中对应位置的（规范化）原文，而不是摘录里的错字版本
    expect(r.located[0].exact).toBe(false);
    expect(r.located[0].text).toContain("看做是有规律的事件");
  });

  it("is invalidated when the book text changes", () => {
    const r = locatePeerQuotes({
      bookKey: "b",
      subjectId: "1",
      index,
      bookLanguage: "zh",
      quotes: [],
    });
    const changed = {
      ...index,
      chapters: [{ ...index.chapters[0], text: "改" }, index.chapters[1]],
    } as BookIndex;
    expect(indexFingerprint(changed)).not.toBe(r.indexHash);
    expect(isPeerQuotesValid(r, changed)).toBe(false);
  });
});
