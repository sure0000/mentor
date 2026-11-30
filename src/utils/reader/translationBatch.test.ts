import { describe, expect, it } from "vitest";
import { chunkTexts, runPool } from "./translationBatch";

describe("chunkTexts", () => {
  it("splits by item count and char count", () => {
    const texts = ["aaaa", "bbbb", "cccc", "dddd", "eeee"];
    expect(chunkTexts(texts, { maxItems: 2, maxChars: 100 })).toEqual([
      ["aaaa", "bbbb"],
      ["cccc", "dddd"],
      ["eeee"],
    ]);
    expect(chunkTexts(texts, { maxItems: 10, maxChars: 9 })).toEqual([
      ["aaaa", "bbbb"],
      ["cccc", "dddd"],
      ["eeee"],
    ]);
  });

  it("keeps an oversized text in its own batch", () => {
    expect(chunkTexts(["x".repeat(50), "y"], { maxItems: 10, maxChars: 10 })).toEqual([
      ["x".repeat(50)],
      ["y"],
    ]);
  });

  it("uses smaller limits for the first batch only", () => {
    const texts = Array.from({ length: 7 }, (_, i) => String(i));
    expect(
      chunkTexts(texts, { maxItems: 3, maxChars: 100, firstMaxItems: 1 })
    ).toEqual([["0"], ["1", "2", "3"], ["4", "5", "6"]]);
  });

  it("returns no batches for empty input", () => {
    expect(chunkTexts([], { maxItems: 3, maxChars: 10 })).toEqual([]);
  });
});

const defer = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
};

describe("runPool", () => {
  it("runs at most `limit` workers at once and processes every item in order of start", async () => {
    let running = 0;
    let peak = 0;
    const started: number[] = [];
    await runPool([1, 2, 3, 4, 5], 2, async (item) => {
      started.push(item);
      running++;
      peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, 5));
      running--;
    });
    expect(peak).toBe(2);
    expect(started).toEqual([1, 2, 3, 4, 5]);
  });

  it("starts the next item as soon as a lane frees up", async () => {
    const gates = [defer(), defer(), defer()];
    const started: number[] = [];
    const done = runPool([0, 1, 2], 2, async (i) => {
      started.push(i);
      await gates[i].promise;
    });
    await Promise.resolve();
    expect(started).toEqual([0, 1]);
    gates[1].resolve();
    await new Promise((r) => setTimeout(r, 0));
    expect(started).toEqual([0, 1, 2]);
    gates[0].resolve();
    gates[2].resolve();
    await done;
  });

  it("stops starting new work once shouldContinue is false", async () => {
    const seen: number[] = [];
    await runPool(
      [1, 2, 3, 4],
      1,
      async (item) => {
        seen.push(item);
      },
      () => seen.length < 2
    );
    expect(seen).toEqual([1, 2]);
  });

  it("keeps going when a worker throws", async () => {
    const seen: number[] = [];
    const originalError = console.error;
    console.error = () => {};
    try {
      await runPool([1, 2, 3], 1, async (item) => {
        seen.push(item);
        if (item === 1) throw new Error("boom");
      });
    } finally {
      console.error = originalError;
    }
    expect(seen).toEqual([1, 2, 3]);
  });
});
