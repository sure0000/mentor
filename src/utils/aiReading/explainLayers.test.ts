import { describe, expect, it } from "vitest";
import {
  EXPLAIN_LAYERS,
  ExplainResult,
  explainHistory,
  explainPeerLine,
  explainQuestion,
  nextLayer,
} from "./explainLayers";

const result = (
  layer: ExplainResult["layer"],
  content: string
): ExplainResult => ({
  layer,
  content,
  sources: [],
  usage: "1s",
});

describe("explainQuestion", () => {
  it("combines the editable base with the fixed task of the layer", () => {
    const q = explainQuestion("steps", "基础说明");
    expect(q.startsWith("基础说明")).toBe(true);
    expect(q).toContain("拆成推理步骤");
    expect(q).toContain("不要重复");
  });

  it("asks the context layer to cite earlier text", () => {
    expect(explainQuestion("context")).toContain("出处块");
  });
});

describe("nextLayer", () => {
  it("walks through the layers in order and stops at the end", () => {
    expect(nextLayer([])).toBe("rephrase");
    expect(nextLayer([result("rephrase", "a")])).toBe("example");
    expect(nextLayer(EXPLAIN_LAYERS.map((l) => result(l, l)))).toBeNull();
  });
});

describe("explainHistory", () => {
  it("turns finished layers into chat turns", () => {
    const h = explainHistory(
      [result("rephrase", "简单说"), result("example", "比如")],
      (l) => `标题-${l}`
    );
    expect(h).toEqual([
      { role: "user", content: "标题-rephrase" },
      { role: "assistant", content: "简单说" },
      { role: "user", content: "标题-example" },
      { role: "assistant", content: "比如" },
    ]);
  });
});

describe("explainPeerLine", () => {
  it("adds reader difficulties and misreadings only when present", () => {
    expect(explainPeerLine([], [])).toBe("");
    const line = explainPeerLine(["锚定一章难懂"], ["把锚定当成固执"]);
    expect(line).toContain("豆瓣读者反映本章难懂的地方：锚定一章难懂");
    expect(line).toContain("主动澄清");
    expect(explainQuestion("rephrase", "基础", line).endsWith(line)).toBe(true);
    expect(explainQuestion("rephrase", "基础")).not.toContain("豆瓣");
  });
});
