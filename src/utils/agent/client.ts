// 渲染端与主进程 agent 之间的薄封装：拼 payload、转发事件、回填工具结果。
import { resolveAiBackend } from "../aiReading/aiGateway";
import { handleAgentToolRequest } from "./localTools";
import type {
  AgentBackend,
  AgentChannelEvent,
  AgentEvent,
  AgentToolRequest,
} from "./types";

export const createAgentSessionId = () =>
  `agent-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

/** 浏览器模式（yarn start）没有 electronAPI，AI 荐书整体不可用 */
export const isAgentAvailable = () => !!window.electronAPI?.agent;

/** 复用「设置 > AI」里的助手模型；未配置时返回 null */
export const resolveAgentBackend = (): AgentBackend | null => {
  const backend = resolveAiBackend("assistance");
  if (!backend || !backend.endpoint || !backend.modelId) return null;
  return {
    endpoint: backend.endpoint,
    apiKey: backend.apiKey || "",
    modelId: backend.modelId,
    providerId: backend.providerId || "",
  };
};

export interface AgentGrantsPayload {
  roots?: Record<string, string>;
  browser?: boolean;
  clipboard?: boolean;
}

export interface RunAgentTurnParams {
  sessionId: string;
  backend: AgentBackend;
  profileText: string;
  grants: AgentGrantsPayload;
  message?: string;
  /** 是否请求并展示模型的思考过程 */
  showThinking?: boolean;
  /** false 时不复用上次落盘的会话记录，从空对话开始 */
  resume?: boolean;
  onEvent: (event: AgentEvent) => void;
}

const isToolRequest = (event: AgentChannelEvent): event is AgentToolRequest =>
  (event as AgentToolRequest).type === "tool-request";

/**
 * 跑一轮对话。事件在 chat 返回前由主进程推送，返回后自动解绑。
 * 同一 sessionId 复用主进程里的 agent 实例，保留上下文。
 */
export const runAgentTurn = async (params: RunAgentTurnParams) => {
  const { sessionId, onEvent } = params;
  const off = window.electronAPI.agent.onEvent((payload) => {
    if (!payload || payload.sessionId !== sessionId) return;
    if (isToolRequest(payload)) {
      void answerToolRequest(payload);
      return;
    }
    onEvent(payload as AgentEvent);
  });
  try {
    return await window.electronAPI.agent.chat({
      sessionId,
      backend: params.backend,
      profileText: params.profileText,
      grants: params.grants,
      message: params.message,
      showThinking: params.showThinking,
      resume: params.resume,
    });
  } finally {
    off();
  }
};

/** 主进程在等这个结果，失败也要回填，否则那边会一直挂到超时 */
const answerToolRequest = async (request: AgentToolRequest) => {
  let response;
  try {
    const data = await handleAgentToolRequest(request.tool, request.args);
    response = { requestId: request.requestId, ok: true, data };
  } catch (error) {
    response = {
      requestId: request.requestId,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
  try {
    await window.electronAPI.agent.sendToolResult(response);
  } catch (error) {
    console.warn("agent tool result failed", error);
  }
};

export const abortAgentTurn = (sessionId: string) =>
  window.electronAPI?.agent?.abort(sessionId).catch(() => undefined);

export const disposeAgentSession = (sessionId: string) => {
  window.electronAPI?.agent?.dispose(sessionId).catch(() => undefined);
};
