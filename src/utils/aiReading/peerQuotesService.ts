// AI 伴读 v2 阶段 E2：读者摘录的抓取、定位与缓存（渲染进程）。不调用 AI。
// 缓存：<数据目录>/ai-reading/<bookKey>/peers/quotes.json（定位结果）、quotes-raw.json（原始摘录，一周有效）
// 豆瓣条目复用 E1 中用户确认的 peers/source.json。
import { getStorageLocation } from "../common";
import { BookIndex, detectBookLanguage } from "./indexText";
import {
  fetchDoubanQuotes,
  PeerFetchProgress,
  PeerQuote,
} from "../request/doubanPeers";
import { PeerSource } from "./peerSummary";
import {
  PeerQuotesResult,
  isPeerQuotesValid,
  locatePeerQuotes,
} from "./peerQuotes";

/** 设置项：书页上显示读者摘录（默认开启；只有获取过摘录的书才会显示） */
export const PEER_QUOTES_RENDER_KEY = "aiPeerQuotesOnPage";

const file = (bookKey: string, name: "quotes" | "quotes-raw") =>
  window.electronAPI.path.join(
    getStorageLocation() || "",
    "ai-reading",
    bookKey,
    "peers",
    `${name}.json`
  );

const readJson = <T>(path: string): T | null => {
  try {
    const fs = window.electronAPI.fs;
    if (!fs.existsSync(path)) return null;
    return JSON.parse(fs.readFileSync(path, "utf8")) as T;
  } catch (e) {
    console.warn("AI peer quotes cache unreadable", e);
    return null;
  }
};

const writeJson = (path: string, data: unknown) => {
  const fs = window.electronAPI.fs;
  const dir = window.electronAPI.path.dirname(path);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path, JSON.stringify(data, null, 1));
};

export const loadPeerQuotes = (index: BookIndex): PeerQuotesResult | null => {
  const r = readJson<PeerQuotesResult>(file(index.bookKey, "quotes"));
  return isPeerQuotesValid(r, index) ? r : null;
};

type QuotesRaw = { subjectId: string; quotes: PeerQuote[]; fetchedAt: number };
const RAW_TTL = 7 * 24 * 3600 * 1000;

// ---- 变化通知：书页渲染订阅 ----
type Listener = (bookKey: string) => void;
const listeners = new Set<Listener>();
export const subscribePeerQuotesChanged = (l: Listener) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};
export const notifyPeerQuotesChanged = (bookKey: string) =>
  listeners.forEach((l) => l(bookKey));

/** 抓取（或复用一周内的缓存）原文摘录，在全书原文里定位后保存 */
export const generatePeerQuotes = async (params: {
  index: BookIndex;
  source: PeerSource;
  signal?: AbortSignal;
  onProgress?: (p: PeerFetchProgress) => void;
}): Promise<PeerQuotesResult> => {
  const { index, source } = params;
  let raw = readJson<QuotesRaw>(file(index.bookKey, "quotes-raw"));
  if (
    !raw ||
    raw.subjectId !== source.subjectId ||
    Date.now() - raw.fetchedAt > RAW_TTL
  ) {
    const quotes = await fetchDoubanQuotes(source.subjectId, {
      signal: params.signal,
      onProgress: params.onProgress,
    });
    raw = { subjectId: source.subjectId, quotes, fetchedAt: Date.now() };
    writeJson(file(index.bookKey, "quotes-raw"), raw);
  }
  const result = locatePeerQuotes({
    bookKey: index.bookKey,
    subjectId: source.subjectId,
    index,
    quotes: raw.quotes,
    bookLanguage: detectBookLanguage(index.chapters),
  });
  writeJson(file(index.bookKey, "quotes"), result);
  notifyPeerQuotesChanged(index.bookKey);
  return result;
};
