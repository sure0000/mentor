// agent 在渲染端执行的工具：书源检索、本地书库、笔记、想读清单。
// 放在渲染端是为了复用现有的抓取策略（限速/缓存/熔断）和数据库封装，
// 主进程只通过 tool-request 请求、拿回结构化结果。
import {
  buildDoubanSearchUrl,
  fetchDoubanDetail,
  fetchDoubanList,
  type DoubanBook,
} from "../request/douban";
import {
  fetchGoodreadsDetail,
  fetchGoodreadsList,
  buildGoodreadsSearchUrl,
} from "../request/goodreads";
import DatabaseService from "../storage/databaseService";
import { ConfigService } from "../../assets/lib/kookit-extra-browser.min";
import {
  loadWantedBooks,
  type StoreSourceId,
  type WantedBook,
} from "../storage/wantToRead";
import { useAppStore } from "../../store/useAppStore";

type Args = Record<string, unknown>;

const str = (value: unknown) => (typeof value === "string" ? value.trim() : "");
const num = (value: unknown, fallback: number) =>
  typeof value === "number" && Number.isFinite(value) ? value : fallback;
const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, Math.round(value)));

const sourceOf = (value: unknown): StoreSourceId =>
  value === "goodreads" ? "goodreads" : "douban";

/** 给模型的候选书目：只保留判断需要的字段 */
const toCandidate = (book: DoubanBook, source: StoreSourceId, wanted: WantedBook[]) => ({
  id: book.id,
  title: book.title,
  author: book.abstract,
  rating: book.rating,
  votes: book.votes,
  url: book.url,
  coverUrl: book.coverUrl,
  source,
  inWantToRead: wanted.some((item) => item.sourceId === source && item.id === book.id),
});

const searchBooks = async (args: Args) => {
  const query = str(args.query);
  if (!query) throw new Error("query 不能为空");
  const source = sourceOf(args.source);
  const limit = clamp(num(args.limit, 6), 1, 10);
  const url =
    source === "goodreads"
      ? buildGoodreadsSearchUrl(query)
      : buildDoubanSearchUrl(query);
  const list =
    source === "goodreads" ? await fetchGoodreadsList(url) : await fetchDoubanList(url);
  const wanted = loadWantedBooks();
  const books = (list?.books || []).slice(0, limit);
  return {
    query,
    source,
    count: books.length,
    books: books.map((book) => toCandidate(book, source, wanted)),
  };
};

const findCandidate = (url: string): DoubanBook => {
  // fetch*Detail 只用到 id 与 url，其余字段用于缓存键，留空即可
  return {
    id: url,
    title: "",
    abstract: "",
    coverUrl: "",
    rating: null,
    votes: 0,
    url,
  } as DoubanBook;
};

const bookDetail = async (args: Args) => {
  const url = str(args.url);
  if (!url) throw new Error("url 不能为空");
  const source = sourceOf(args.source);
  const book = findCandidate(url);
  const detail =
    source === "goodreads" ? await fetchGoodreadsDetail(book) : await fetchDoubanDetail(book);
  return {
    title: detail.title,
    authors: detail.authors,
    publisher: detail.publisher,
    pubDate: detail.pubDate,
    isbn: detail.isbn,
    rating: detail.rating,
    votes: detail.votes,
    // 简介去掉标签，避免把整段 HTML 塞给模型
    summary: detail.summary.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 1200),
  };
};

interface LibraryRecord {
  key?: string;
  name?: string;
  author?: string;
  format?: string;
  subject?: string;
}

const readLocations = (): Record<string, unknown> => {
  try {
    const raw = ConfigService.getAllObjectConfig("recordLocation");
    return raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

const percentageOf = (key: string | undefined, locations: Record<string, unknown>) => {
  if (!key) return null;
  const entry = locations[key] as { percentage?: string | number } | undefined;
  const raw = entry?.percentage;
  const value = typeof raw === "string" ? Number(raw) : raw;
  return typeof value === "number" && Number.isFinite(value) ? Math.round(value) : null;
};

const libraryLookup = async (args: Args) => {
  const keyword = str(args.keyword).toLowerCase();
  const limit = clamp(num(args.limit, 12), 1, 30);
  const records = (await DatabaseService.getAllRecords("books")) as LibraryRecord[];
  const locations = readLocations();
  const books = Array.isArray(records) ? records : [];
  const matched = books.filter((book) => {
    if (!book) return false;
    if (!keyword) return true;
    return `${book.name || ""} ${book.author || ""} ${book.subject || ""}`
      .toLowerCase()
      .includes(keyword);
  });
  return {
    total: books.length,
    matched: matched.length,
    books: matched.slice(0, limit).map((book) => ({
      key: book.key,
      title: book.name,
      author: book.author,
      format: book.format,
      progress: percentageOf(book.key, locations),
    })),
  };
};

interface NoteRecord {
  key?: string;
  bookKey?: string;
  text?: string;
  notes?: string;
  tag?: string[];
  chapter?: string;
  date?: number;
}

const notesLookup = async (args: Args) => {
  const keyword = str(args.keyword).toLowerCase();
  const limit = clamp(num(args.limit, 8), 1, 20);
  const records = (await DatabaseService.getAllRecords("notes")) as NoteRecord[];
  const notes = Array.isArray(records) ? records : [];
  const matched = notes.filter((note) => {
    if (!note) return false;
    if (!keyword) return true;
    return `${note.text || ""} ${note.notes || ""} ${(note.tag || []).join(" ")}`
      .toLowerCase()
      .includes(keyword);
  });
  return {
    total: notes.length,
    matched: matched.length,
    notes: matched.slice(0, limit).map((note) => ({
      bookKey: note.bookKey,
      chapter: note.chapter,
      text: String(note.text || note.notes || "").slice(0, 400),
      tags: note.tag,
    })),
  };
};

const wantedBook = (input: unknown): WantedBook => {
  const book = (input || {}) as Record<string, unknown>;
  const source = sourceOf(book.source);
  const title = str(book.title);
  if (!title) throw new Error("book.title 不能为空");
  const url = str(book.url);
  return {
    id: str(book.id) || url || `agent:${source}:${title}`,
    title,
    abstract: str(book.author) || str(book.abstract),
    coverUrl: str(book.coverUrl),
    url,
    rating: typeof book.rating === "number" ? book.rating : null,
    votes: num(book.votes, 0),
    sourceId: source,
  };
};

const wantToList = async (args: Args) => {
  const action = str(args.action) || "list";
  if (action === "list") {
    const books = loadWantedBooks();
    return {
      action,
      count: books.length,
      books: books.slice(0, 20).map((book) => ({
        title: book.title,
        author: book.abstract,
        rating: book.rating,
        source: book.sourceId,
        url: book.url,
      })),
    };
  }
  const book = wantedBook(args.book);
  const before = loadWantedBooks();
  const existed = before.some((item) => item.sourceId === book.sourceId && item.id === book.id);
  const shouldRemove = action === "remove";
  if (shouldRemove === existed) {
    // remove 时不存在、add 时已存在，都不需要改动
    return { action, added: !shouldRemove, changed: false, title: book.title };
  }
  useAppStore.getState().handleToggleWantedBook(book);
  return { action, added: !shouldRemove, changed: true, title: book.title };
};

export const handleAgentToolRequest = async (tool: string, args: Args) => {
  switch (tool) {
    case "search_books":
      return searchBooks(args);
    case "get_book_detail":
      return bookDetail(args);
    case "library_lookup":
      return libraryLookup(args);
    case "notes_lookup":
      return notesLookup(args);
    case "want_to_read":
      return wantToList(args);
    default:
      throw new Error(`未知的工具：${tool}`);
  }
};

export { searchBooks, bookDetail, libraryLookup, notesLookup, wantToList };
