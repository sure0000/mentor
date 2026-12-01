// AI 伴读 v3 I-C：问作者与观点交锋的调用与缓存（渲染进程）。
// 问作者：流式回答，不落盘（与读者的具体问题强相关）。
// 观点交锋：反驳列表与「作者会怎么回应」存 <数据目录>/ai-reading/<bookKey>/debates.json，按主张文字索引。
import Book from "../../models/Book";
import { getStorageLocation } from "../common";
import { getPrompt } from "./aiGateway";
import { AiTaskError, RunningTask, hasAiBackend, runStructured, runText } from "./chapterPointsService";
import { loadCachedIndex } from "./bookIndex";
import { getCompanionSource, loadBookIdentity, loadBookProfile } from "./bookProfileService";
import { prepareQa } from "./bookQaService";
import { parseSources, stripRefMarkers, stripSources } from "./bookQa";
import { debateLanguageLine } from "./companionLanguage";
import { detectBookLanguage } from "./indexText";
import type { ActionResult } from "./readingMarks";
import {
  DEBATE_SCHEMA,
  DEBATE_VERSION,
  Counterpoint,
  Debate,
  DebateFile,
  authorFeaturesFor,
  authorQuestion,
  authorReplyQuestion,
  buildDebatePrompt,
  debateKey,
  isDebateFileValid,
  toCounterpoints,
} from "./authorDebate";

const debatesFile = (bookKey: string) =>
  window.electronAPI.path.join(getStorageLocation() || "", "ai-reading", bookKey, "debates.json");

const loadDebateFile = (bookKey: string): DebateFile => {
  try {
    const fs = window.electronAPI.fs;
    const file = debatesFile(bookKey);
    if (!fs.existsSync(file)) return { version: DEBATE_VERSION, items: {} };
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    return isDebateFileValid(data) ? data : { version: DEBATE_VERSION, items: {} };
  } catch (e) {
    console.warn("AI debates unreadable", e);
    return { version: DEBATE_VERSION, items: {} };
  }
};

const saveDebate = (bookKey: string, debate: Debate) => {
  const fs = window.electronAPI.fs;
  const file = debatesFile(bookKey);
  if (!fs.existsSync(window.electronAPI.path.dirname(file))) return;
  const data = loadDebateFile(bookKey);
  data.items[debateKey(debate.claim)] = debate;
  fs.writeFileSync(file, JSON.stringify(data, null, 1));
};

export const loadDebate = (bookKey: string, claim: string): Debate | null =>
  loadDebateFile(bookKey).items[debateKey(claim)] || null;

/** 本书可用的作者互动：按识别出的类型；原文模式没有识别结果时都提供 */
export const authorFeatures = (book: Book) => {
  const index = loadCachedIndex(book);
  return authorFeaturesFor(index ? loadBookIdentity(index)?.genre : null);
};

/** 一次流式问答：系统提示换成作者角色，沿用全书问答的检索、知识背景与出处核对 */
const runAuthorQa = async (params: {
  book: Book;
  question: string;
  claim: string;
  docIndex: number;
  fallbackChapterText: string;
  onText: (delta: string) => void;
  onRunning?: (task: RunningTask) => void;
}): Promise<ActionResult> => {
  if (!hasAiBackend()) throw new AiTaskError("no-service");
  const qa = prepareQa({
    book: params.book,
    question: params.question,
    selection: params.claim.slice(0, 3000),
    history: [],
    currentDocIndex: params.docIndex,
    fallbackChapterText: params.fallbackChapterText,
    systemPrompt: "askAuthor",
  });
  const { text: raw, durationMs } = await runText({
    system: qa.system,
    prompt: qa.prompt,
    onText: params.onText,
    onRunning: params.onRunning,
  });
  return {
    content: stripRefMarkers(stripSources(raw)),
    sources: parseSources(raw, qa.context),
    usage: `${(durationMs / 1000).toFixed(1)}s`,
    createdAt: Date.now(),
  };
};

/** I4 问作者：读者针对一条主张的提问 / 质疑，以作者立场回答（不落盘） */
export const askAuthor = (params: {
  book: Book;
  claim: string;
  question: string;
  docIndex: number;
  fallbackChapterText: string;
  onText: (delta: string) => void;
  onRunning?: (task: RunningTask) => void;
}) => runAuthorQa({ ...params, question: authorQuestion(params.claim, params.question) });

/** I5 观点交锋：生成针对一条主张的反驳（一次短调用），缓存 */
export const generateDebate = async (params: {
  book: Book;
  claim: string;
  chapterTitle: string;
  onRunning?: (task: RunningTask) => void;
}): Promise<Debate> => {
  if (!hasAiBackend()) throw new AiTaskError("no-service");
  const index = loadCachedIndex(params.book);
  const knowledge = !!index && getCompanionSource(index) === "knowledge";
  const profile = knowledge && index ? loadBookProfile(index) : null;
  const out = await runStructured({
    system: getPrompt("debate"),
    prompt: buildDebatePrompt({
      bookTitle: params.book.name,
      work: profile?.identity.work || "",
      chapterTitle: params.chapterTitle,
      claim: params.claim,
      critiques: profile?.context.critiques || [],
      languageLine: debateLanguageLine(index ? detectBookLanguage(index.chapters) : "zh"),
    }),
    schema: DEBATE_SCHEMA,
    onRunning: params.onRunning,
  });
  const debate: Debate = {
    version: DEBATE_VERSION,
    claim: params.claim,
    counters: toCounterpoints(out.raw),
    replies: {},
    createdAt: Date.now(),
  };
  saveDebate(params.book.key, debate);
  return debate;
};

/** 交锋卡片下的「作者会怎么回应？」：一次流式调用，结果存入该交锋 */
export const askAuthorReply = async (params: {
  book: Book;
  debate: Debate;
  counterIndex: number;
  docIndex: number;
  fallbackChapterText: string;
  onText: (delta: string) => void;
  onRunning?: (task: RunningTask) => void;
}): Promise<Debate> => {
  const counter: Counterpoint | undefined = params.debate.counters[params.counterIndex];
  if (!counter) throw new AiTaskError("bad-output");
  const result = await runAuthorQa({
    book: params.book,
    claim: params.debate.claim,
    question: authorReplyQuestion(params.debate.claim, counter),
    docIndex: params.docIndex,
    fallbackChapterText: params.fallbackChapterText,
    onText: params.onText,
    onRunning: params.onRunning,
  });
  // 生成期间可能已重新生成过交锋：以磁盘上的最新版本为准，反驳列表变了就不写回
  const latest = loadDebate(params.book.key, params.debate.claim) || params.debate;
  if (latest.counters[params.counterIndex]?.who !== counter.who) return latest;
  const next = { ...latest, replies: { ...latest.replies, [params.counterIndex]: result } };
  saveDebate(params.book.key, next);
  return next;
};
