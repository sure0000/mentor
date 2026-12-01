import { describe, expect, it } from "vitest";
import {
  ARGUMENT_TREE_SCHEMA,
  buildArgumentTreePrompt,
  countNodes,
  isArgumentTreeValid,
  toArgumentTree,
  treeFromRoles,
} from "./argumentTree";

const chapterText =
  "自然选择只保留有利的变异。生物繁殖的数量远超能存活的数量。因此必然发生生存斗争。鸽子的品种说明了人工选择的力量。";

describe("treeFromRoles", () => {
  const paragraphs = ["铺垫", "主张一", "理由一", "证据一", "证据二", "主张二", "证据三"];

  it("nests reasons under claims and evidence under the latest reason", () => {
    const tree = treeFromRoles({
      docIndex: 3,
      overview: "总主张",
      roles: ["setup", "claim", "reason", "evidence", "evidence", "claim", "evidence"],
      paragraphs,
      chapterText: paragraphs.join("\n"),
    })!;
    expect(tree.source).toBe("text");
    expect(tree.thesis).toBe("总主张");
    expect(tree.nodes.map((n) => n.text)).toEqual(["主张一", "主张二"]);
    expect(tree.nodes[0].children[0].children.map((n) => n.text)).toEqual(["证据一", "证据二"]);
    // 没有理由时证据直接挂在主张下
    expect(tree.nodes[1].children.map((n) => n.kind)).toEqual(["evidence"]);
    expect(tree.nodes[0].quote).toBe("主张一");
  });

  it("drops reasons before the first claim and returns null without claims", () => {
    const tree = treeFromRoles({
      docIndex: 0,
      overview: "",
      roles: ["reason", "claim"],
      paragraphs: ["孤立理由", "主张"],
      chapterText: "",
    })!;
    expect(tree.nodes).toHaveLength(1);
    expect(tree.nodes[0].children).toEqual([]);
    expect(
      treeFromRoles({ docIndex: 0, overview: "", roles: ["setup"], paragraphs: ["x"], chapterText: "" })
    ).toBeNull();
    expect(treeFromRoles({ docIndex: 0, overview: "", roles: undefined, paragraphs: [], chapterText: "" })).toBeNull();
  });
});

describe("toArgumentTree", () => {
  it("verifies quotes against the chapter and keeps unlocated nodes without a link", () => {
    const tree = toArgumentTree(
      {
        thesis: "生存斗争导致自然选择",
        claims: [
          {
            text: "变异必须经过筛选",
            quote: "自然选择只保留有利的变异",
            children: [
              {
                text: "繁殖过剩",
                quote: "生物繁殖的数量远超能存活的数量",
                children: [{ text: "鸽子", quote: "书里没有这句" }, { text: "", quote: "" }],
              },
            ],
          },
          { text: "", quote: "", children: [] },
        ],
      },
      { docIndex: 5, chapterText }
    );
    expect(tree.source).toBe("knowledge");
    expect(tree.nodes).toHaveLength(1);
    const reason = tree.nodes[0].children[0];
    expect(reason.kind).toBe("reason");
    expect(reason.quote).toBe("生物繁殖的数量远超能存活的数量");
    expect(reason.children).toHaveLength(1);
    expect(reason.children[0].kind).toBe("evidence");
    expect(reason.children[0].quote).toBe("");
    expect(reason.children[0].children).toEqual([]);
    expect(countNodes(tree.nodes)).toEqual({ total: 3, located: 2 });
    expect(isArgumentTreeValid(tree, 5, chapterText)).toBe(true);
    expect(isArgumentTreeValid(tree, 5, chapterText + "改")).toBe(false);
    expect(isArgumentTreeValid(tree, 6, chapterText)).toBe(false);
  });

  it("caps each level and rejects an empty tree", () => {
    const claim = { text: "c", quote: "", children: Array(8).fill({ text: "r", quote: "", children: [] }) };
    const tree = toArgumentTree({ thesis: "t", claims: Array(9).fill(claim) }, { docIndex: 0, chapterText });
    expect(tree.nodes).toHaveLength(6);
    expect(tree.nodes[0].children).toHaveLength(4);
    expect(() => toArgumentTree({ thesis: "t", claims: [] }, { docIndex: 0, chapterText })).toThrow();
  });
});

describe("prompt", () => {
  it("includes the chapter question and a clipped head", () => {
    const p = buildArgumentTreePrompt({
      bookTitle: "物种起源",
      chapterTitle: "第三章",
      mainline: "主线",
      chapter: { docIndex: 3, question: "Q", ideas: ["i"], hardSpots: [], keyTerms: [] },
      chapterHead: "开".repeat(500),
      languageLine: "用中文",
    });
    expect(p).toContain("本章要回答：Q");
    expect(p).toContain("开".repeat(300) + "…");
    expect(p).not.toContain("开".repeat(301));
    expect(ARGUMENT_TREE_SCHEMA.required).toEqual(["thesis", "claims"]);
  });
});
