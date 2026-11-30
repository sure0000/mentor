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
  explainPeerLine,
  explainQuestion,
} from "./explainLayers";
import { loadPeerSummary } from "./peerSummaryService";
import { loadCachedIndex } from "./bookIndex";
import { guideEntryFor } from "./bookGuide";
import { loadBookGuide } from "./bookGuideService";
import { dependentConcepts, profileChapterOf } from "./bookProfile";
import { getCompanionSource, loadBookProfile } from "./bookProfileService";
import { peerPointsForChapter } from "./peerSummary";

const peerLineFor = (bookKey: string, docIndex: number) => {
  const summary = loadPeerSummary(bookKey);
  return explainPeerLine(
    peerPointsForChapter(summary, docIndex, "difficulties").map((p) => p.point),
    peerPointsForChapter(summary, docIndex, "misreadings").map((p) => p.point)
  );
};

/**
 * v3 K-B：「回到前文」时，用书籍档案找出选中文字依赖的前文概念，
 * 作为额外检索词（让检索命中这些概念的定义处）并在提问中点明。没有档案时为空。
 */
const contextHintFor = (book: Book, docIndex: number, selection: string) => {
  const index = loadCachedIndex(book);
  if (!index || getCompanionSource(index) !== "knowledge") return null;
  const guide = loadBookGuide(index.bookKey);
  if (!guide) return null;
  const chapterStart = guideEntryFor(guide, docIndex)?.docIndex ?? docIndex;
  const keyTerms = profileChapterOf(loadBookProfile(index), docIndex)?.keyTerms || [];
  const concepts = dependentConcepts(guide.concepts, chapterStart, selection, keyTerms);
  if (!concepts.length) return null;
  const titleOf = (d: number) => guide.chapters.find((c) => c.docIndex === d)?.title || "";
  return {
    query: concepts.map((c) => c.term).join(" "),
    line:
      "这段话可能依赖的前文概念（据你对本书的了解）：" +
      concepts.map((c) => `${c.term}（首次出现：${titleOf(c.firstDocIndex)}）`).join("；") +
      "。请在检索片段中找到它们的原文定义并引用。",
  };
};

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
  const hint = params.layer === "context" ? contextHintFor(params.book, params.docIndex, params.selection) : null;
  const peerLine = peerLineFor(params.book.key, params.docIndex);
  const qa = prepareQa({
    book: params.book,
    extraQuery: hint?.query,
    question: explainQuestion(
      params.layer,
      getPrompt("explainLayers"),
      [peerLine, hint?.line || ""].filter(Boolean).join("\n")
    ),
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
