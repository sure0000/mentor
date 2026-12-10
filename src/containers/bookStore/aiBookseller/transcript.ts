// 对话流的更新逻辑：把主进程事件折算成界面条目。
// 抽成纯函数是为了能直接测——流式增量合并、工具卡片按 callId 回填都不依赖 React。
import type { AgentBook, AgentErrorCode, AgentEvent } from "../../../utils/agent/types";

export type ToolState = "running" | "ok" | "error";

export interface ToolItem {
  kind: "tool";
  id: string;
  callId: string;
  tool: string;
  label: string;
  args?: string;
  state: ToolState;
  summary?: string;
  details?: unknown;
}

export type TranscriptItem =
  | { kind: "user"; id: string; text: string }
  | { kind: "assistant"; id: string; text: string; streaming?: boolean }
  | { kind: "thinking"; id: string; text: string }
  | ToolItem
  | { kind: "books"; id: string; intro: string; books: AgentBook[] }
  | { kind: "notice"; id: string; text: string; tone: "error" | "muted" };

let seq = 0;
const nextId = (prefix: string) => `${prefix}-${Date.now()}-${seq++}`;

const appendAssistant = (items: TranscriptItem[], delta: string): TranscriptItem[] => {
  const last = items[items.length - 1];
  if (last && last.kind === "assistant") {
    const next = items.slice();
    next[next.length - 1] = { ...last, text: last.text + delta, streaming: true };
    return next;
  }
  return [...items, { kind: "assistant", id: nextId("a"), text: delta, streaming: true }];
};

const appendThinking = (items: TranscriptItem[], delta: string): TranscriptItem[] => {
  const last = items[items.length - 1];
  if (last && last.kind === "thinking") {
    const next = items.slice();
    next[next.length - 1] = { ...last, text: last.text + delta };
    return next;
  }
  return [...items, { kind: "thinking", id: nextId("t"), text: delta }];
};

export interface AppendOptions {
  showThinking: boolean;
  errorText: (code?: AgentErrorCode) => string;
  /** 自动目录扫描的汇总文案，由组件负责翻译 */
  foldersText: (folders: FolderScanSummary[]) => string;
}

export type FolderScanSummary = Extract<AgentEvent, { type: "folders" }>["folders"][number];

export const appendAgentEvent = (
  items: TranscriptItem[],
  event: AgentEvent,
  options: AppendOptions
): TranscriptItem[] => {
  switch (event.type) {
    case "text-delta":
      return appendAssistant(items, event.delta);
    case "thinking-delta":
      return options.showThinking ? appendThinking(items, event.delta) : items;
    case "tool-start":
      // 交付书单本身渲染成卡片，不再额外插一条工具行
      if (event.tool === "present_books") return items;
      return [
        ...items,
        {
          kind: "tool",
          id: `tool-${event.callId}`,
          callId: event.callId,
          tool: event.tool,
          label: event.label,
          args: event.args,
          state: "running",
        },
      ];
    case "tool-end":
      return items.map((item) =>
        item.kind === "tool" && item.callId === event.callId
          ? {
              ...item,
              state: event.ok ? "ok" : "error",
              summary: event.summary,
              details: event.details,
            }
          : item
      );
    case "books":
      return [
        ...items,
        { kind: "books", id: nextId("books"), intro: event.intro, books: event.items },
      ];
    case "folders":
      // 扫描是主进程静默做的；落一条弱提示，否则用户看不到它读过本地目录
      if (!event.folders?.length) return items;
      return [
        ...items,
        { kind: "notice", id: nextId("f"), text: options.foldersText(event.folders), tone: "muted" },
      ];
    case "error":
      return [
        ...items,
        {
          kind: "notice",
          id: nextId("e"),
          text: options.errorText(event.code),
          tone: event.code === "aborted" ? "muted" : "error",
        },
      ];
    default:
      return items;
  }
};

/** 一轮结束：还在转的工具标红，流式的正文收尾 */
export const settleItems = (items: TranscriptItem[], failText: string): TranscriptItem[] =>
  items.map((item) => {
    if (item.kind === "tool" && item.state === "running") {
      return { ...item, state: "error", summary: failText };
    }
    if (item.kind === "assistant" && item.streaming) {
      return { ...item, streaming: false };
    }
    return item;
  });
