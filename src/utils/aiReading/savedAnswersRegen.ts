// AI 伴读：重新生成一条已保存的回答（问 AI 的一次提问 / 没看懂的一层 / 问作者的一次追问）。
// 与首次生成的调用完全一致，只是把结果写回原记录，不新增一条。
import Book from "../../models/Book";
import { prepareQa } from "./bookQaService";
import {
  parseSources,
  stripRefMarkers,
  stripSources,
} from "./bookQa";
import { runText, RunningTask } from "./chapterPointsService";
import { EXPLAIN_LAYERS, ExplainLayer, ExplainResult } from "./explainLayers";
import { runExplainLayer } from "./explainService";
import { askAuthor } from "./authorDebateService";
import { SavedAnswer, SavedTurn } from "./savedAnswers";

export const isExplainLayer = (v: string): v is ExplainLayer =>
  (EXPLAIN_LAYERS as string[]).includes(v);

/** 问 AI 的重新生成：与 popupAssist 的全书问答同一条路径（当前章 + 全书检索 + 出处核对） */
const rerunAsk = async (params: {
  book: Book;
  question: string;
  anchor: string;
  docIndex: number;
  fallbackChapterText: string;
  onText: (delta: string) => void;
  onRunning?: (task: RunningTask) => void;
}): Promise<SavedTurn> => {
  const qa = prepareQa({
    book: params.book,
    question: params.question,
    selection: params.anchor.slice(0, 3000),
    history: [],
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
    question: params.question,
    content: stripRefMarkers(stripSources(raw)),
    sources: parseSources(raw, qa.context),
    usage: `${(durationMs / 1000).toFixed(1)}s`,
    createdAt: Date.now(),
  };
};

/**
 * 重新生成某一轮。没看懂按层重跑：前面已完成的层作为对话历史，保证与首次生成时一致。
 * layerTitle 用于把层 id 变成提示词里的层名（各语言不同），由调用方传入。
 */
export const regenerateSavedTurn = async (params: {
  book: Book;
  entry: SavedAnswer;
  turnIndex: number;
  fallbackChapterText: string;
  layerTitle: (layer: ExplainLayer) => string;
  onText: (delta: string) => void;
  onRunning?: (task: RunningTask) => void;
}): Promise<SavedTurn> => {
  const turn = params.entry.turns[params.turnIndex];
  if (!turn) throw new Error("turn not found");
  if (params.entry.kind === "explain") {
    if (!isExplainLayer(turn.question)) throw new Error("not an explain layer");
    const done: ExplainResult[] = params.entry.turns
      .slice(0, params.turnIndex)
      .filter((t) => isExplainLayer(t.question))
      .map((t) => ({
        layer: t.question as ExplainLayer,
        content: t.content,
        sources: t.sources || [],
        usage: t.usage || "",
      }));
    const result = await runExplainLayer({
      book: params.book,
      selection: params.entry.anchor,
      docIndex: params.entry.docIndex,
      fallbackChapterText: params.fallbackChapterText,
      layer: turn.question,
      done,
      layerTitle: params.layerTitle,
      onText: params.onText,
      onRunning: params.onRunning,
    });
    return { ...result, question: result.layer, createdAt: Date.now() };
  }
  if (params.entry.kind === "author") {
    const result = await askAuthor({
      book: params.book,
      claim: params.entry.anchor,
      question: turn.question,
      docIndex: params.entry.docIndex,
      fallbackChapterText: params.fallbackChapterText,
      onText: params.onText,
      onRunning: params.onRunning,
    });
    return {
      question: turn.question,
      content: result.content,
      sources: result.sources,
      usage: result.usage,
      createdAt: Date.now(),
    };
  }
  return rerunAsk({
    book: params.book,
    question: turn.question,
    anchor: params.entry.anchor,
    docIndex: params.entry.docIndex,
    fallbackChapterText: params.fallbackChapterText,
    onText: params.onText,
    onRunning: params.onRunning,
  });
};
