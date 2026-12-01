import { describe, expect, it } from "vitest";
import {
  IDLE_AFTER_MS,
  PageTurn,
  accrueDwell,
  detectBackFlip,
  dwellThreshold,
  isFastForward,
  median,
  pushDwell,
} from "./readingSignals";

const turn = (at: number, docIndex: number, page: number): PageTurn => ({ at, pos: { docIndex, page } });
const sameChapter = () => 0;

describe("dwell", () => {
  it("accrues only while active and caps long gaps", () => {
    expect(accrueDwell(1000, 0, 2000, false)).toBe(3000);
    expect(accrueDwell(1000, 0, 2000, true)).toBe(1000);
    expect(accrueDwell(0, 0, IDLE_AFTER_MS, false)).toBe(10_000);
  });

  it("ignores very short pages and keeps the last 20", () => {
    expect(pushDwell([], 1000)).toEqual([]);
    const h = Array.from({ length: 25 }, (_, i) => 10_000 + i);
    expect(h.reduce(pushDwell, [] as number[])).toHaveLength(20);
  });

  it("uses the personal median once enough pages were read", () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([1, 2, 3, 4])).toBe(2.5);
    expect(dwellThreshold([], "normal")).toBe(90_000);
    expect(dwellThreshold([40_000, 40_000, 40_000, 40_000, 40_000], "normal")).toBe(100_000);
    // 读得快的人不会低于下限
    expect(dwellThreshold([5_000, 5_000, 5_000, 5_000, 5_000], "normal")).toBe(45_000);
    expect(dwellThreshold([5_000, 5_000, 5_000, 5_000, 5_000], "active")).toBe(30_000);
  });
});

describe("fast forward", () => {
  it("needs three forward turns within 30 seconds", () => {
    const turns = [turn(0, 1, 1), turn(5_000, 1, 2), turn(10_000, 1, 3), turn(15_000, 2, 0)];
    expect(isFastForward(turns, 15_000)).toBe(true);
    expect(isFastForward(turns.slice(0, 3), 10_000)).toBe(false);
  });

  it("does not count slow reading or a turn back", () => {
    const slow = [turn(0, 1, 1), turn(20_000, 1, 2), turn(40_000, 1, 3), turn(60_000, 1, 4)];
    expect(isFastForward(slow, 60_000)).toBe(false);
    const back = [turn(0, 1, 1), turn(2_000, 1, 2), turn(4_000, 1, 1), turn(6_000, 1, 2), turn(8_000, 1, 3)];
    expect(isFastForward(back, 8_000)).toBe(false);
  });
});

describe("back flip", () => {
  it("detects going back two or more pages from the farthest point", () => {
    const turns = [turn(0, 3, 4), turn(1_000, 3, 5), turn(2_000, 3, 6), turn(3_000, 3, 4)];
    expect(detectBackFlip(turns, sameChapter)).toEqual({ docIndex: 3, page: 6 });
  });

  it("ignores a single page back", () => {
    const turns = [turn(0, 3, 4), turn(1_000, 3, 5), turn(2_000, 3, 4)];
    expect(detectBackFlip(turns, sameChapter)).toBeNull();
  });

  it("detects jumping back to an earlier chapter", () => {
    const turns = [turn(0, 5, 0), turn(1_000, 5, 1), turn(2_000, 2, 9)];
    expect(detectBackFlip(turns, (d) => d)).toEqual({ docIndex: 5, page: 1 });
  });

  it("forgets positions older than five minutes", () => {
    const turns = [turn(0, 3, 9), turn(400_000, 3, 2), turn(401_000, 3, 1)];
    expect(detectBackFlip(turns, sameChapter)).toBeNull();
  });
});
