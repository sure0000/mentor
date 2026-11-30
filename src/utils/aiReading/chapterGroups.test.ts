import { describe, expect, it } from "vitest";
import { findGroup, groupChapters } from "./chapterGroups";

describe("groupChapters", () => {
  it("merges consecutive pages that inherit the same chapter title (PDF)", () => {
    const groups = groupChapters([
      { docIndex: 6, title: "Contents" },
      { docIndex: 7, title: "Contents" },
      { docIndex: 12, title: "Preface" },
      { docIndex: 13, title: "Preface" },
      { docIndex: 14, title: "Chapter 1" },
    ]);
    expect(groups).toEqual([
      { key: 6, title: "Contents", docIndexes: [6, 7] },
      { key: 12, title: "Preface", docIndexes: [12, 13] },
      { key: 14, title: "Chapter 1", docIndexes: [14] },
    ]);
  });

  it("keeps non-adjacent sections with the same name separate", () => {
    const groups = groupChapters([
      { docIndex: 1, title: "1.1" },
      { docIndex: 2, title: "Practice" },
      { docIndex: 3, title: "2.1" },
      { docIndex: 4, title: "Practice" },
    ]);
    expect(groups.map((g) => g.key)).toEqual([1, 2, 3, 4]);
  });

  it("finds the chapter a page belongs to", () => {
    const groups = groupChapters([
      { docIndex: 0, title: "A" },
      { docIndex: 1, title: "A" },
      { docIndex: 2, title: "B" },
    ]);
    expect(findGroup(groups, 1)?.key).toBe(0);
    expect(findGroup(groups, 2)?.key).toBe(2);
    expect(findGroup(groups, 9)).toBeNull();
  });
});
