// AI 伴读 v2 阶段 E1：读者视角摘要的抓取、归纳与缓存（渲染进程）。
// 缓存：<数据目录>/ai-reading/<bookKey>/peers/{source,raw,summary}.json
// 只在用户点击时请求豆瓣，且只请求匿名可见的公开页面；原始评论不上传，只交给用户配置的 AI 服务归纳。
import Book from "../../models/Book";
import { getStorageLocation } from "../common";
import { getPrompt } from "./aiGateway";
import {
  AiTaskError,
  RunningTask,
  runStructured,
} from "./chapterPointsService";
import { loadBookGuide } from "./bookGuideService";
import {
  buildDoubanSearchUrl,
  fetchDoubanList,
  DoubanBook,
} from "../request/douban";
import {
  fetchDoubanPeers,
  PeerComment,
  PeerFetchProgress,
  PeerReview,
} from "../request/doubanPeers";
import {
  PEER_SUMMARY_SCHEMA,
  PeerSource,
  PeerSummary,
  buildPeerSummaryPrompt,
  formatPeerInput,
  isPeerSummaryValid,
  rankDoubanCandidates,
  toPeerSummary,
} from "./peerSummary";

const peersDir = (bookKey: string) =>
  window.electronAPI.path.join(
    getStorageLocation() || "",
    "ai-reading",
    bookKey,
    "peers"
  );

const peersFile = (bookKey: string, name: "source" | "raw" | "summary") =>
  window.electronAPI.path.join(peersDir(bookKey), `${name}.json`);

const readJson = <T>(file: string): T | null => {
  try {
    const fs = window.electronAPI.fs;
    if (!fs.existsSync(file)) return null;
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch (e) {
    console.warn("AI peers cache unreadable", e);
    return null;
  }
};

const writeJson = (
  bookKey: string,
  name: "source" | "raw" | "summary",
  data: unknown
) => {
  const fs = window.electronAPI.fs;
  const dir = peersDir(bookKey);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(peersFile(bookKey, name), JSON.stringify(data, null, 1));
};

export const loadPeerSource = (bookKey: string): PeerSource | null => {
  const s = readJson<PeerSource>(peersFile(bookKey, "source"));
  return s && /^\d+$/.test(s.subjectId || "") ? s : null;
};

export const savePeerSource = (
  bookKey: string,
  book: DoubanBook
): PeerSource => {
  const source: PeerSource = {
    subjectId: book.id,
    title: book.title,
    abstract: book.abstract,
    confirmedAt: Date.now(),
  };
  writeJson(bookKey, "source", source);
  return source;
};

export const loadPeerSummary = (bookKey: string): PeerSummary | null => {
  const s = readJson<PeerSummary>(peersFile(bookKey, "summary"));
  return isPeerSummaryValid(s, bookKey) ? s : null;
};

type PeerRaw = {
  subjectId: string;
  comments: PeerComment[];
  reviews: PeerReview[];
  fetchedAt: number;
};

/** 原始评论缓存的有效期：一周内重新归纳不再请求豆瓣 */
const RAW_TTL = 7 * 24 * 3600 * 1000;

/** 按书名 + 作者搜索豆瓣，返回排序后的候选（最多 8 个），由用户确认 */
export const searchDoubanCandidates = async (
  book: Book
): Promise<DoubanBook[]> => {
  const query = [book.name, (book.author || "").split(/[,，、;；&]/)[0]]
    .filter(Boolean)
    .join(" ");
  const list = await fetchDoubanList(buildDoubanSearchUrl(query));
  return rankDoubanCandidates(book, list.books).slice(0, 8);
};

export type PeerJobProgress =
  PeerFetchProgress | { phase: "summary"; done: number; total: number };

/**
 * 抓取（或复用一周内的缓存）豆瓣评论，再用一次 AI 调用归纳。
 * 没有任何评论时抛 no-peer-content。
 */
export const generatePeerSummary = async (params: {
  book: Book;
  source: PeerSource;
  signal?: AbortSignal;
  onProgress?: (p: PeerJobProgress) => void;
  onRunning?: (task: RunningTask) => void;
}): Promise<PeerSummary> => {
  const { book, source } = params;
  let raw = readJson<PeerRaw>(peersFile(book.key, "raw"));
  if (
    !raw ||
    raw.subjectId !== source.subjectId ||
    Date.now() - raw.fetchedAt > RAW_TTL
  ) {
    const fetched = await fetchDoubanPeers(source.subjectId, {
      signal: params.signal,
      onProgress: params.onProgress,
    });
    raw = { subjectId: source.subjectId, ...fetched, fetchedAt: Date.now() };
    writeJson(book.key, "raw", raw);
  }
  if (raw.comments.length + raw.reviews.length === 0)
    throw new Error("no-peer-content");
  params.onProgress?.({ phase: "summary", done: 0, total: 1 });
  const guide = loadBookGuide(book.key);
  const input = formatPeerInput(raw.comments, raw.reviews);
  const out = await runStructured({
    system: getPrompt("peerSummary"),
    prompt: buildPeerSummaryPrompt({
      bookTitle: book.name,
      guide,
      peerInput: input.text,
      languageLine: "所有输出使用简体中文（examples 保持评论原文）。",
    }),
    schema: PEER_SUMMARY_SCHEMA,
    onRunning: params.onRunning,
  });
  let summary: PeerSummary;
  try {
    summary = toPeerSummary(out.raw, {
      bookKey: book.key,
      source,
      guide,
      comments: raw.comments,
      reviews: raw.reviews,
      durationMs: out.durationMs,
    });
  } catch (e) {
    throw new AiTaskError("bad-output");
  }
  writeJson(book.key, "summary", summary);
  return summary;
};
