import { describe, expect, it } from "vitest";
import { appendAgentEvent, settleItems, type TranscriptItem } from "./transcript";
import type { AgentEvent } from "../../../utils/agent/types";

const options = {
  showThinking: true,
  errorText: (code?: string) => (code === "aborted" ? "已停止。" : "出错了"),
  foldersText: (folders: { label: string; totalFiles: number; truncated?: boolean }[]) =>
    `已读取本地书目：${folders
      .map((folder) => `${folder.label} ${folder.totalFiles} 个文件${folder.truncated ? "（已截断）" : ""}`)
      .join("、")}`,
};

const sid = "s1";
const delta = (text: string): AgentEvent => ({ type: "text-delta", sessionId: sid, delta: text });
const thinking = (text: string): AgentEvent => ({
  type: "thinking-delta",
  sessionId: sid,
  delta: text,
});
const toolStart = (callId: string, tool: string): AgentEvent => ({
  type: "tool-start",
  sessionId: sid,
  callId,
  tool,
  label: tool,
  args: '{"query":"明代"}',
});
const toolEnd = (callId: string, ok = true): AgentEvent => ({
  type: "tool-end",
  sessionId: sid,
  callId,
  tool: "search_books",
  ok,
  summary: ok ? "找到 2 个候选项" : "超时",
  details: { books: [{ title: "万历十五年" }] },
});

const apply = (items: TranscriptItem[], ...events: AgentEvent[]) =>
  events.reduce((acc, event) => appendAgentEvent(acc, event, options), items);

describe("appendAgentEvent", () => {
  it("连续增量的正文合并成一条消息", () => {
    const items = apply([], delta("明代"), delta("财政"));
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: "assistant", text: "明代财政", streaming: true });
  });

  it("工具调用之后的正文另起一条，不并进上一段落", () => {
    const items = apply([], delta("我先查一下。"), toolStart("c1", "search_books"), toolEnd("c1"), delta("找到了。"));
    expect(items.map((item) => item.kind)).toEqual(["assistant", "tool", "assistant"]);
    expect(items[2]).toMatchObject({ text: "找到了。" });
  });

  it("showThinking 关闭时丢弃思考增量", () => {
    expect(appendAgentEvent([], thinking("想想"), { ...options, showThinking: false })).toEqual([]);
    expect(appendAgentEvent([], thinking("想想"), options)[0]).toMatchObject({
      kind: "thinking",
      text: "想想",
    });
  });

  it("工具结果按 callId 回填，而不是写到最后一个条目上", () => {
    const items = apply([], toolStart("c1", "search_books"), toolStart("c2", "notes_lookup"), toolEnd("c1"));
    expect(items[0]).toMatchObject({ state: "ok", summary: "找到 2 个候选项" });
    expect(items[1]).toMatchObject({ state: "running" });
  });

  it("失败的工具体现在卡片状态上", () => {
    const items = apply([], toolStart("c1", "search_books"), toolEnd("c1", false));
    expect(items[0]).toMatchObject({ state: "error", summary: "超时" });
  });

  it("交付书单不额外插工具行", () => {
    const items = apply([], toolStart("c9", "present_books"));
    expect(items).toEqual([]);
  });

  it("自动目录扫描结果落成一条弱提示，书单事件照常追加", () => {
    const items = apply(
      [],
      {
        type: "folders",
        sessionId: sid,
        folders: [
          { label: "Documents", totalFiles: 37, extensions: { epub: 37 } },
          { label: "Books", totalFiles: 12, extensions: { pdf: 12 }, truncated: true },
        ],
      },
      delta("从你的本地书目看，你偏好历史类。")
    );
    expect(items.map((item) => item.kind)).toEqual(["notice", "assistant"]);
    expect(items[0]).toMatchObject({ kind: "notice", tone: "muted" });
    expect(items[0].kind === "notice" && items[0].text).toBe(
      "已读取本地书目：Documents 37 个文件、Books 12 个文件（已截断）"
    );
  });

  it("目录扫描为空时不插提示条目", () => {
    expect(apply([], { type: "folders", sessionId: sid, folders: [] })).toEqual([]);
  });

  it("书单事件追加成卡片，保留理由与来源", () => {
    const items = apply(
      [],
      {
        type: "books",
        sessionId: sid,
        intro: "围绕制度史",
        items: [
          { title: "万历十五年", reason: "你在读明史", source: "douban", url: "https://book.douban.com/x" },
        ],
      }
    );
    expect(items[0]).toMatchObject({ kind: "books", intro: "围绕制度史" });
    expect(items[0].kind === "books" && items[0].books[0].reason).toBe("你在读明史");
  });

  it("报错变成提示条目，用户中止时标为 muted", () => {    const failed = appendAgentEvent([], { type: "error", sessionId: sid, message: "429 Too Many Requests", code: "rate-limit" }, options);
    expect(failed[0]).toMatchObject({ kind: "notice", tone: "error", text: "出错了" });
    const aborted = appendAgentEvent([], { type: "error", sessionId: sid, message: "aborted", code: "aborted" }, options);
    expect(aborted[0]).toMatchObject({ kind: "notice", tone: "muted", text: "已停止。" });
  });

  it("会话生命周期事件不改动对话流", () => {
    const items = apply([], delta("hi"));
    expect(apply(items, { type: "turn-start", sessionId: sid, turn: 2 })).toBe(items);
    expect(apply(items, { type: "done", sessionId: sid })).toBe(items);
    expect(apply(items, { type: "session-start", sessionId: sid })).toBe(items);
  });
});

describe("settleItems", () => {
  it("收尾时把未完成的工具标红，并结束流式状态", () => {
    const items: TranscriptItem[] = [
      { kind: "assistant", id: "a", text: "查", streaming: true },
      {
        kind: "tool",
        id: "tool-c1",
        callId: "c1",
        tool: "search_books",
        label: "检索书城",
        state: "running",
      },
    ];
    const settled = settleItems(items, "未返回结果");
    expect(settled[0]).toMatchObject({ streaming: false });
    expect(settled[1]).toMatchObject({ state: "error", summary: "未返回结果" });
  });

  it("已经完成的工具不受影响", () => {
    const items: TranscriptItem[] = [
      {
        kind: "tool",
        id: "tool-c1",
        callId: "c1",
        tool: "search_books",
        label: "检索书城",
        state: "ok",
        summary: "找到 2 个候选项",
      },
    ];
    expect(settleItems(items, "未返回结果")[0]).toEqual(items[0]);
  });
});
