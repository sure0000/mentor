import { describe, expect, it } from "vitest";
import {
  buildProfile,
  emptyProfile,
  formatProfileForPrompt,
  sanitize,
  tokenize,
  topTerms,
} from "./profile";

describe("tokenize", () => {
  it("提取英文单词并过滤虚词", () => {
    expect(tokenize("The history of philosophy")).toEqual(
      expect.arrayContaining(["history", "philosophy"])
    );
    expect(tokenize("The history of philosophy")).not.toContain("the");
  });

  it("中文切二元组并过滤虚词", () => {
    const tokens = tokenize("历史的观念与哲学的起源");
    expect(tokens).toContain("历史");
    expect(tokens).toContain("哲学");
    expect(tokens).not.toContain("的观");
  });

  it("空文本返回空数组", () => {
    expect(tokenize("")).toEqual([]);
    expect(tokenize("   ")).toEqual([]);
  });

  it("忽略 HTML 标签内容", () => {
    expect(tokenize("<p>经济学原理</p>")).toContain("经济");
  });
});

describe("sanitize", () => {
  it("去掉邮箱、链接、路径与手机号", () => {
    const text =
      "联系 a.b@example.com 或访问 https://x.com/a?b=1，路径 /Users/getui/secret.txt，电话 13812345678";
    const clean = sanitize(text);
    expect(clean).not.toContain("a.b@example.com");
    expect(clean).not.toContain("https://x.com");
    expect(clean).not.toContain("/Users/getui");
    expect(clean).not.toContain("13812345678");
  });

  it("保留正常正文", () => {
    expect(sanitize("康德的三大批判")).toBe("康德的三大批判");
  });
});

describe("topTerms", () => {
  it("频次低于阈值的词被丢弃", () => {
    const terms = topTerms(["历史 历史 历史", "哲学"], 10, 2);
    expect(terms.map((t) => t.term)).toContain("历史");
    expect(terms.map((t) => t.term)).not.toContain("哲学");
  });

  it("出现在超过六成文档里的词被剔除", () => {
    const docs = ["历史 小说", "历史 诗歌", "历史 戏剧", "历史 散文", "历史 随笔"];
    const terms = topTerms(docs, 10, 1).map((t) => t.term);
    expect(terms).not.toContain("历史");
    expect(terms).toContain("小说");
  });

  it("按频次降序返回且不超过 limit", () => {
    const docs = ["小说 小说 小说 诗歌 诗歌 戏剧"];
    const terms = topTerms(docs, 2, 1);
    expect(terms).toHaveLength(2);
    expect(terms[0].term).toBe("小说");
    expect(terms[1].term).toBe("诗歌");
  });
});

describe("buildProfile", () => {
  const input = {
    books: [
      { key: "a", name: "万历十五年", author: "黄仁宇", format: "epub", modified: "2026-12-01" },
      { key: "b", name: "思想史", author: "黄仁宇/钱穆", format: "pdf", modified: "2026-11-01" },
      { key: "c", name: "未读的书", author: "某人", format: "epub", modified: "2026-10-01" },
    ],
    notes: [
      { bookKey: "a", text: "制度与道德的关系", notes: "" },
      { bookKey: "b", text: "制度史的研究方法", notes: "" },
    ],
    bookmarks: [{ bookKey: "a" }, { bookKey: "a" }, { bookKey: "b" }],
    wanted: [{ title: "中国历代政治得失" }],
    locations: { a: { percentage: "100" }, b: { percentage: "42" } },
    now: 1700000000000,
  };

  it("统计完成与在读", () => {
    const profile = buildProfile(input);
    expect(profile.library.total).toBe(3);
    expect(profile.library.finished).toBe(1);
    expect(profile.library.inProgress).toBe(1);
  });

  it("按格式聚合、按修改时间倒序取最近导入", () => {
    const profile = buildProfile(input);
    expect(profile.library.byFormat).toEqual({ epub: 2, pdf: 1 });
    expect(profile.library.recentTitles[0]).toBe("万历十五年");
  });

  it("作者与标记书按出现次数排序", () => {
    const profile = buildProfile(input);
    expect(profile.library.topAuthors[0]).toBe("黄仁宇");
    expect(profile.bookmarks.topBooks[0]).toBe("万历十五年");
  });

  it("保留想读清单并生成笔记关键词", () => {
    const profile = buildProfile(input);
    expect(profile.wanted.count).toBe(1);
    expect(profile.notes.total).toBe(2);
    expect(profile.notes.topTerms.map((t) => t.term)).toContain("制度");
  });

  it("没有 footer 数据时不产生空字段", () => {
    const profile = buildProfile(input);
    expect(profile.folders).toBeUndefined();
    expect(profile.browser).toBeUndefined();
  });

  it("容忍空输入", () => {
    const profile = buildProfile({
      books: [],
      notes: [],
      bookmarks: [],
      wanted: [],
      locations: {},
    });
    expect(profile.library.total).toBe(0);
    expect(profile.notes.topTerms).toEqual([]);
  });
});

describe("formatProfileForPrompt", () => {
  it("包含书库、想读与兴趣，且不包含原文句子", () => {
    const profile = buildProfile({
      books: [{ key: "a", name: "万历十五年", author: "黄仁宇", format: "epub" }],
      notes: [{ bookKey: "a", text: "制度与道德的关系这句话不该出现" }],
      bookmarks: [],
      wanted: [{ title: "中国历代政治得失" }],
      locations: {},
      interests: ["中国思想史"],
    });
    const text = formatProfileForPrompt(profile);
    expect(text).toContain("万历十五年");
    expect(text).toContain("中国历代政治得失");
    expect(text).toContain("中国思想史");
    expect(text).not.toContain("这句话不该出现");
  });

  it("空画像也能生成提示，不抛错", () => {
    const text = formatProfileForPrompt(emptyProfile(1));
    expect(text).toContain("读者画像");
    expect(text.length).toBeGreaterThan(10);
  });
});
