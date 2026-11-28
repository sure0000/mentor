import { describe, expect, it } from "vitest";
import {
  PEER_SUMMARY_VERSION,
  buildPeerSummaryPrompt,
  difficultiesForChapter,
  formatPeerInput,
  isPeerSummaryValid,
  peerHintForMarks,
  rankDoubanCandidates,
  toPeerSummary,
} from "./peerSummary";
import type { DoubanBook } from "../request/douban";
import type { PeerComment, PeerReview } from "../request/doubanPeers";
import type { BookGuide } from "./bookGuide";

const cand = (
  id: string,
  title: string,
  abstract: string,
  votes: number
): DoubanBook => ({
  id,
  title,
  abstract,
  coverUrl: "",
  rating: null,
  votes,
  url: "",
});

describe("rankDoubanCandidates", () => {
  it("prefers exact title, then author match, then popularity", () => {
    const ranked = rankDoubanCandidates(
      { name: "思考，快与慢", author: "丹尼尔·卡尼曼" },
      [
        cand("1", "思考，快与慢（精装）的读书笔记", "某人 / 2015", 50000),
        cand(
          "2",
          "思考，快与慢",
          "[美] 丹尼尔·卡尼曼 / 中信出版社 / 2012",
          100000
        ),
        cand("3", "思考，快与慢", "[美] 丹尼尔·卡尼曼 / 另一译本 / 2020", 300),
        cand("4", "快思慢想", "Daniel Kahneman", 900000),
      ]
    );
    expect(ranked.map((c) => c.id)).toEqual(["2", "3", "1", "4"]);
  });

  it("ignores subtitles and brackets in titles", () => {
    const ranked = rankDoubanCandidates(
      { name: "Frankenstein: or, The Modern Prometheus", author: "" },
      [
        cand("a", "Dracula", "", 10),
        cand("b", "Frankenstein", "Mary Shelley", 10),
      ]
    );
    expect(ranked[0].id).toBe("b");
  });
});

const comments: PeerComment[] = [
  {
    id: "c1",
    text: "第三章锚定效应讲得太绕了，读了三遍才懂",
    stars: 4,
    votes: 10,
  },
  { id: "c2", text: "翻译太糟糕了，很多句子不通顺", stars: 2, votes: 500 },
];
const reviews: PeerReview[] = [
  {
    id: "r1",
    title: "好奇的理性",
    text: "这本书最有用的是系统一与系统二的区分，改变了我做决策的方式。",
    stars: 5,
    votes: 1225,
  },
];

describe("formatPeerInput", () => {
  it("numbers reviews and comments by votes and respects the budget", () => {
    const { text, used } = formatPeerInput(comments, reviews);
    expect(text.indexOf("[R1] 《好奇的理性》")).toBe(0);
    expect(text.indexOf("[C1]（2星，500）翻译太糟糕了")).toBeGreaterThan(0);
    expect(used).toEqual({ comments: 2, reviews: 1 });
    expect(formatPeerInput(comments, reviews, 60).used.reviews).toBe(0);
  });
});

const guide = {
  mainline: "人有两套思维系统",
  chapters: [
    {
      docIndex: 1,
      title: "系统一与系统二",
      summary: "两套系统",
      advice: "",
      reason: "",
    },
    { docIndex: 3, title: "锚定效应", summary: "锚定", advice: "", reason: "" },
  ],
} as unknown as BookGuide;

describe("buildPeerSummaryPrompt", () => {
  it("includes chapters, mainline and the review text", () => {
    const p = buildPeerSummaryPrompt({
      bookTitle: "思考",
      guide,
      peerInput: "[C1] x",
      languageLine: "用中文",
    });
    expect(p).toContain('<chapter id="3" title="锚定效应">锚定</chapter>');
    expect(p).toContain("本书主线（用于判断误读）：人有两套思维系统");
    expect(p).toContain("<reviews>\n[C1] x\n</reviews>");
  });

  it("asks to leave chapter ids empty without a guide", () => {
    expect(
      buildPeerSummaryPrompt({ bookTitle: "b", guide: null, peerInput: "" })
    ).toContain("chapterIds 一律留空");
  });
});

const source = {
  subjectId: "10785583",
  title: "思考，快与慢",
  abstract: "",
  confirmedAt: 1,
};
const ctx = { bookKey: "b", source, guide, comments, reviews, durationMs: 2 };

describe("toPeerSummary", () => {
  it("keeps only verified examples and known chapter ids", () => {
    const s = toPeerSummary(
      {
        overall: "评价两极",
        gains: [
          {
            point: "系统一与系统二的区分很有用",
            examples: [
              "“系统一和系统二的划分改变了我的决策”",
              "这本书最有用的是系统一与系统二的区分",
            ],
            chapterIds: [1, 99],
          },
        ],
        difficulties: [
          {
            point: "锚定一章难懂",
            examples: ["锚定效应讲得太绕了"],
            chapterIds: [3, 3],
          },
        ],
        controversies: [
          {
            point: "翻译差",
            examples: ["读者编造的一句评论内容"],
            chapterIds: [],
          },
        ],
        misreadings: [{ point: " ", examples: [], chapterIds: [] }],
      },
      ctx
    );
    expect(s.version).toBe(PEER_SUMMARY_VERSION);
    expect(s.gains[0].examples).toEqual([
      "这本书最有用的是系统一与系统二的区分",
    ]);
    expect(s.gains[0].docIndexes).toEqual([1]);
    expect(s.difficulties[0]).toEqual({
      point: "锚定一章难懂",
      examples: ["锚定效应讲得太绕了"],
      docIndexes: [3],
    });
    expect(s.controversies[0].examples).toEqual([]);
    expect(s.misreadings).toEqual([]);
    expect(s).toMatchObject({
      commentCount: 2,
      reviewCount: 1,
      overall: "评价两极",
    });
    expect(isPeerSummaryValid(s, "b")).toBe(true);
    expect(isPeerSummaryValid(s, "x")).toBe(false);
    expect(difficultiesForChapter(s, 3)).toHaveLength(1);
    expect(difficultiesForChapter(null, 3)).toEqual([]);
    // E3：标注提示只含本章的难点与误读
    expect(peerHintForMarks(s, 3)).toContain("- 读者觉得难：锚定一章难懂");
    expect(peerHintForMarks(s, 3)).not.toContain("翻译差");
    expect(peerHintForMarks(s, 1)).toBe("");
    expect(peerHintForMarks(null, 3)).toBe("");
  });

  it("throws when the output is empty", () => {
    expect(() => toPeerSummary({ overall: "", gains: [] }, ctx)).toThrow();
  });
});
