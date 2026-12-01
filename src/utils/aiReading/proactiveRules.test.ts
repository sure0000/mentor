import { describe, expect, it } from "vitest";
import {
  MIN_BUBBLE_GAP_MS,
  addSpend,
  canShowBubble,
  conceptsOnPage,
  dayKey,
  downgradeLevel,
  enabledSignals,
  explainTargetOf,
  fastForwardKind,
  initialFrequency,
  parseBudget,
  recordOutcome,
  recordShown,
  resolveLevel,
  spentOn,
} from "./proactiveRules";
import type { PageMark } from "./pageBrief";

const mark = (kind: PageMark["kind"], quote: string): PageMark =>
  ({ kind, quote, para: 0, footnote: "", concept: "" }) as unknown as PageMark;

describe("levels", () => {
  it("defaults narrative books to quiet", () => {
    expect(resolveLevel(null, "narrative")).toBe("quiet");
    expect(resolveLevel(null, "argument")).toBe("normal");
    expect(resolveLevel("active", "narrative")).toBe("active");
    expect(resolveLevel("bogus", null)).toBe("normal");
  });

  it("downgrades one step and stops at quiet", () => {
    expect(downgradeLevel("active")).toBe("normal");
    expect(downgradeLevel("normal")).toBe("quiet");
    expect(downgradeLevel("quiet")).toBe("quiet");
    expect(downgradeLevel("off")).toBe("off");
  });

  it("only shows bubbles from normal up, fast-forward only when active", () => {
    expect(enabledSignals("quiet")).toEqual([]);
    expect(enabledSignals("normal")).not.toContain("fastForward");
    expect(enabledSignals("active")).toContain("fastForward");
  });
});

describe("frequency", () => {
  it("allows at most three bubbles per chapter, three minutes apart", () => {
    let s = initialFrequency();
    expect(canShowBubble(s, 1, 1000)).toBe(true);
    s = recordShown(s, 1, 1000);
    expect(canShowBubble(s, 1, 2000)).toBe(false);
    let t = 1000;
    for (let i = 0; i < 2; i++) {
      t += MIN_BUBBLE_GAP_MS;
      expect(canShowBubble(s, 1, t)).toBe(true);
      s = recordShown(s, 1, t);
    }
    expect(canShowBubble(s, 1, t + MIN_BUBBLE_GAP_MS)).toBe(false);
    expect(canShowBubble(s, 2, t + MIN_BUBBLE_GAP_MS)).toBe(true);
  });

  it("downgrades after three dismissals in a row; engaging resets", () => {
    let s = initialFrequency();
    s = recordOutcome(s, "dismissed").state;
    s = recordOutcome(s, "engaged").state;
    s = recordOutcome(s, "dismissed").state;
    s = recordOutcome(s, "dismissed").state;
    const r = recordOutcome(s, "dismissed");
    expect(r.downgrade).toBe(true);
    expect(r.state.dismissStreak).toBe(0);
  });
});

describe("budget", () => {
  it("resets every day", () => {
    const day = dayKey(new Date(2026, 10, 30, 23).getTime());
    expect(day).toBe("2026-11-30");
    const r = addSpend(addSpend(null, day, 0.005), day, 0.005);
    expect(spentOn(r, day)).toBeCloseTo(0.01);
    expect(spentOn(r, "2026-12-01")).toBe(0);
    expect(addSpend(r, "2026-12-01", 0.005).usd).toBe(0.005);
  });

  it("parses the budget setting", () => {
    expect(parseBudget("0.5")).toBe(0.5);
    expect(parseBudget("0")).toBe(0);
    expect(parseBudget("")).toBe(0.2);
    expect(parseBudget("-1")).toBe(0.2);
  });
});

describe("bubble content", () => {
  it("explains the hard spot first, then a key idea, then the longest paragraph", () => {
    expect(explainTargetOf({ marks: [mark("idea", "I"), mark("hard", "H")] }, [])).toBe("H");
    expect(explainTargetOf({ marks: [mark("term", "T"), mark("idea", "I")] }, [])).toBe("I");
    expect(explainTargetOf({ marks: [] }, ["short", "the longest one"])).toBe("the longest one");
  });

  it("suggests skimming or slowing down", () => {
    expect(fastForwardKind({ skimmable: true, marks: [] })).toBe("skim");
    expect(fastForwardKind({ skimmable: false, marks: [mark("idea", "x")] })).toBe("slowDown");
    expect(fastForwardKind({ skimmable: false, marks: [mark("term", "x")] })).toBeNull();
  });

  it("finds earlier concepts used on the page", () => {
    const concepts = [
      { term: "natural selection", firstDocIndex: 3 },
      { term: "use", firstDocIndex: 2 },
      { term: "struggle for existence", firstDocIndex: 6 },
      { term: "自然选择", firstDocIndex: 1 },
    ];
    const text = "We use the term Natural Selection here; the struggle for existence follows. 自然选择";
    // 回翻前在第 6 章读：第 6 章本身的概念不算，短英文词不算；已翻回第 1 章时不再提示第 1 章的概念
    expect(conceptsOnPage(concepts, text, 6, 1).map((c) => c.term)).toEqual(["natural selection"]);
  });
});
