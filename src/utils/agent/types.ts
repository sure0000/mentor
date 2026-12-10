// AI 荐书：本地画像与 agent 会话的共享类型。
// 画像由本地确定性聚合得到，是唯一允许发给模型的用户数据。

import type { StoreSourceId } from "../storage/wantToRead";

export interface ProfileBookInput {
  key?: string;
  name?: string;
  author?: string;
  format?: string;
  subject?: string;
  modified?: string;
  publisher?: string;
}

export interface ProfileNoteInput {
  bookKey?: string;
  text?: string;
  notes?: string;
  tag?: string[];
}

export interface ProfileBookmarkInput {
  bookKey?: string;
  label?: string;
}

export interface ProfileWantedInput {
  title?: string;
  abstract?: string;
}

export interface FolderSummary {
  /** 用户可见的目录名，不含完整路径 */
  label: string;
  totalFiles: number;
  extensions: Record<string, number>;
  topTerms: string[];
  truncated: boolean;
}

export interface BrowserSummary {
  topDomains: { domain: string; visits: number }[];
  days: number;
}

export interface ProfileInput {
  books: ProfileBookInput[];
  notes: ProfileNoteInput[];
  bookmarks: ProfileBookmarkInput[];
  wanted: ProfileWantedInput[];
  /** 阅读进度：bookKey -> { percentage } */
  locations: Record<string, { percentage?: string | number }>;
  folders?: FolderSummary[];
  browser?: BrowserSummary;
  interests?: string[];
  now?: number;
}

export interface Term {
  term: string;
  count: number;
}

export interface UserProfile {
  version: 1;
  generatedAt: number;
  library: {
    total: number;
    finished: number;
    inProgress: number;
    byFormat: Record<string, number>;
    recentTitles: string[];
    topAuthors: string[];
    topSubjects: string[];
  };
  notes: { total: number; topTerms: Term[] };
  bookmarks: { total: number; topBooks: string[] };
  wanted: { count: number; recentTitles: string[] };
  folders?: FolderSummary[];
  browser?: BrowserSummary;
  /** 用户可编辑的口味标签，参与 prompt */
  interests: string[];
}

/** agent 交付的一本书：检索到的真实书目 + 推荐理由 */
export interface AgentBook {
  title: string;
  author?: string;
  reason?: string;
  url?: string;
  coverUrl?: string;
  rating?: number | null;
  votes?: number;
  source: StoreSourceId;
}

/** 主进程推给渲染端的事件 */
export type AgentEvent =
  | { type: "session-start"; sessionId: string; model?: string; resumed?: boolean }
  | { type: "turn-start"; sessionId: string; turn: number }
  | { type: "text-delta"; sessionId: string; delta: string }
  | { type: "thinking-delta"; sessionId: string; delta: string }
  | {
      type: "tool-start";
      sessionId: string;
      callId: string;
      tool: string;
      label: string;
      args?: string;
    }
  | {
      type: "tool-end";
      sessionId: string;
      callId: string;
      tool: string;
      ok: boolean;
      summary?: string;
      details?: unknown;
    }
  | { type: "books"; sessionId: string; intro: string; items: AgentBook[] }
  | {
      /** 主进程自动扫描本地目录后的结果，渲染端并入画像 */
      type: "folders";
      sessionId: string;
      folders: {
        label: string;
        totalFiles: number;
        extensions: Record<string, number>;
        titles?: string[];
        truncated?: boolean;
      }[];
    }
  | { type: "error"; sessionId: string; message: string; code?: AgentErrorCode }
  | { type: "done"; sessionId: string };

/** 主进程要求渲染端执行的工具（书源抓取、本地数据库都在渲染端） */
export interface AgentToolRequest {
  type: "tool-request";
  sessionId: string;
  requestId: string;
  tool: string;
  args: Record<string, unknown>;
}

export interface AgentToolResponse {
  requestId: string;
  ok: boolean;
  data?: unknown;
  error?: string;
}

export type AgentChannelEvent = AgentEvent | AgentToolRequest;

/** 失败原因分类，供界面给出可操作的提示 */
export type AgentErrorCode =
  | "tool-calling-unsupported"
  | "auth"
  | "model-not-found"
  | "rate-limit"
  | "aborted"
  | "failed";

export interface AgentBackend {
  endpoint: string;
  apiKey: string;
  modelId: string;
  providerId: string;
}

export interface AgentGrants {
  /** 由主进程 folder-grant 写入后返回的临时 id */
  folderRootId?: string;
  browser: boolean;
  clipboard: boolean;
}
