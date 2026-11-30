import { describe, expect, it } from "vitest";
import { LruCache, makeTransKey } from "./transCache";

describe("LruCache", () => {
  it("returns stored values and misses unknown keys", () => {
    const cache = new LruCache<string>(2);
    cache.set("a", "1");
    expect(cache.get("a")).toBe("1");
    expect(cache.get("b")).toBeUndefined();
  });

  it("evicts the least recently used entry", () => {
    const cache = new LruCache<string>(2);
    cache.set("a", "1");
    cache.set("b", "2");
    cache.get("a");
    cache.set("c", "3");
    expect(cache.get("b")).toBeUndefined();
    expect(cache.get("a")).toBe("1");
    expect(cache.get("c")).toBe("3");
    expect(cache.size).toBe(2);
  });

  it("overwrites an existing key without growing", () => {
    const cache = new LruCache<string>(2);
    cache.set("a", "1");
    cache.set("a", "2");
    expect(cache.get("a")).toBe("2");
    expect(cache.size).toBe(1);
  });
});

describe("makeTransKey", () => {
  it("distinguishes service, languages and text", () => {
    const base = makeTransKey("ai:m1", "auto", "zh", "hello");
    expect(makeTransKey("ai:m2", "auto", "zh", "hello")).not.toBe(base);
    expect(makeTransKey("ai:m1", "en", "zh", "hello")).not.toBe(base);
    expect(makeTransKey("ai:m1", "auto", "ja", "hello")).not.toBe(base);
    expect(makeTransKey("ai:m1", "auto", "zh", "hello!")).not.toBe(base);
  });

  it("ignores surrounding whitespace in the text", () => {
    expect(makeTransKey("s", "", "zh", "  hi \n")).toBe(makeTransKey("s", "", "zh", "hi"));
  });
});
