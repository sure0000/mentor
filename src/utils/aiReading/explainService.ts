// AI 伴读 v2 阶段 B：「没看懂」分层解释的调用（渲染进程）。不落盘：解释与选中文字强相关，关掉即弃。
import Book from "../../models/Book";
import { getPrompt } from "./aiGateway";
import { prepareQa } from "./bookQaService";
import { parseSources, stripRefMarkers, stripSources } from "./bookQa";
import {
  AiTaskError,
  RunningTask,
  hasAiBackend,
  runText,
} from "./chapterPointsService";
import {
  ExplainLayer,
  ExplainResult,
  explainHistory,
  explainQuestion,
} from "./explainLayers";

/** 运行一层解释：上下文 = 选中文字 + 当前章 + 全书检索；前面几层作为对话历史 */
export const runExplainLayer = async (params: {
  book: Book;
  selection: string;
  docIndex: number;
  fallbackChapterText: string;
  layer: ExplainLayer;
  done: ExplainResult[];
  layerTitle: (layer: ExplainLayer) => string;
  onText: (delta: string) => void;
  onRunning?: (task: RunningTask) => void;
}): Promise<ExplainResult> => {
  if (!hasAiBackend()) throw new AiTaskError("no-service");
  const qa = prepareQa({
    book: params.book,
    question: explainQuestion(params.layer, getPrompt("explainLayers")),
    selection: params.selection.slice(0, 3000),
    history: explainHistory(params.done, params.layerTitle),
    currentDocIndex: params.docIndex,
    fallbackChapterText: params.fallbackChapterText,
  });
  const { text: raw, durationMs } = await runText({
    system: qa.system,
    prompt: qa.prompt,
    onText: params.onText,
    onRunning: params.onRunning,
  });
  return {
    layer: params.layer,
    content: stripRefMarkers(stripSources(raw)),
    sources: parseSources(raw, qa.context),
    usage: `${(durationMs / 1000).toFixed(1)}s`,
  };
};
