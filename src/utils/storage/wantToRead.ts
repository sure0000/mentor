import type { DoubanBook } from "../request/douban";

export type StoreSourceId = "douban" | "goodreads";
export interface WantedBook extends DoubanBook {
  sourceId: StoreSourceId;
  isbn?: string;
}

export const WANTED_BOOKS_KEY = "mentor-want-to-read";
/** 同步用的时间戳：每本书最近一次加入 / 移出的时间（key 为 sourceId:id） */
export const WANTED_SYNC_KEY = "mentor-want-to-read-sync";
const editionKey = (md5: string) => "mentor-store-edition:" + md5;
export const sameStoreBook = (a: WantedBook, b: WantedBook) =>
  a.sourceId === b.sourceId && a.id === b.id;

const validWantedBooks = (data: unknown): WantedBook[] =>
  Array.isArray(data) ? data.filter((b) =>
    b && (b.sourceId === "douban" || b.sourceId === "goodreads") &&
    typeof b.id === "string" && typeof b.title === "string" &&
    typeof b.url === "string" && typeof b.abstract === "string" &&
    typeof b.coverUrl === "string" && typeof b.votes === "number" &&
    (b.rating === null || typeof b.rating === "number")
  ) : [];

export const loadWantedBooks = (): WantedBook[] => {
  try {
    return validWantedBooks(JSON.parse(localStorage.getItem(WANTED_BOOKS_KEY) || "[]"));
  } catch {
    return [];
  }
};

export const toggleWantedBook = (books: WantedBook[], book: WantedBook) => {
  const isWanted = books.some((b) => sameStoreBook(b, book));
  const next = isWanted
    ? books.filter((b) => !sameStoreBook(b, book))
    : [book, ...books];
  localStorage.setItem(WANTED_BOOKS_KEY, JSON.stringify(next));
  stampWanted([book], isWanted ? "deleted" : "added");
  return next;
};

type CatalogId = Pick<WantedBook, "sourceId" | "id">;

// 同一个下载文件可以来自多个书目；不按文件名或书名猜测对应关系。
export const linkStoreEdition = (md5: string, book: CatalogId) => {
  if (!md5) return;
  const key = editionKey(md5);
  const ids: CatalogId[] = JSON.parse(localStorage.getItem(key) || "[]");
  if (!ids.some((b) => b.sourceId === book.sourceId && b.id === book.id)) {
    localStorage.setItem(key, JSON.stringify([...ids, { sourceId: book.sourceId, id: book.id }]));
  }
};

const normalizeIsbn = (value?: string) => {
  const isbn = typeof value === "string" ? value.replace(/[-\s]/g, "").toUpperCase() : "";
  return /^(?:\d{9}[\dX]|97[89]\d{10})$/.test(isbn) ? isbn : "";
};

export const removeStartedBook = (md5: string, isbn?: string) => {
  const books = loadWantedBooks();
  if (!books.length) return;
  const ids: CatalogId[] = JSON.parse(localStorage.getItem(editionKey(md5)) || "[]");
  const number = normalizeIsbn(isbn);
  const next = books.filter((book) =>
    !(number && normalizeIsbn(book.isbn) === number) &&
    !ids.some((b) => b.id === book.id && b.sourceId === book.sourceId)
  );
  if (next.length === books.length) return;
  localStorage.setItem(WANTED_BOOKS_KEY, JSON.stringify(next));
  stampWanted(books.filter((b) => !next.includes(b)), "deleted");
  return next;
};

// ---- 云同步 ----
// 书单按书合并而不是整份覆盖：两台设备各自加的书都保留；同一本书以最近一次加入 / 移出为准。

type Stamps = Record<string, number>;
export interface WantedSyncState {
  books: WantedBook[];
  added: Stamps;
  deleted: Stamps;
}

const wantedKey = (b: CatalogId) => b.sourceId + ":" + b.id;

const toStamps = (value: unknown): Stamps => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value).filter(([, v]) => typeof v === "number" && Number.isFinite(v))
  ) as Stamps;
};

const loadStamps = () => {
  try {
    const data = JSON.parse(localStorage.getItem(WANTED_SYNC_KEY) || "{}");
    return { added: toStamps(data?.added), deleted: toStamps(data?.deleted) };
  } catch {
    return { added: {}, deleted: {} };
  }
};

const stampWanted = (books: CatalogId[], kind: "added" | "deleted") => {
  const stamps = loadStamps();
  const now = Date.now();
  for (const b of books) stamps[kind][wantedKey(b)] = now;
  localStorage.setItem(WANTED_SYNC_KEY, JSON.stringify(stamps));
};

export const loadWantedSyncState = (): WantedSyncState => ({
  books: loadWantedBooks(),
  ...loadStamps(),
});

/** 解析云端的 want-to-read.json；格式不对的部分丢弃 */
export const parseWantedSyncState = (text: string): WantedSyncState => {
  try {
    const data = JSON.parse(text || "{}");
    return {
      books: validWantedBooks(data?.books),
      added: toStamps(data?.added),
      deleted: toStamps(data?.deleted),
    };
  } catch {
    return { books: [], added: {}, deleted: {} };
  }
};

/**
 * 合并本地与云端：每本书取两边最近的加入时间与移出时间，加入晚于移出才保留。
 * 升级前加的书没有加入时间（视为 0）：保留，除非某台设备之后移出过它。
 * 顺序：按加入时间从新到旧，相同时本地在前。
 */
export const mergeWantedSyncState = (local: WantedSyncState, cloud: WantedSyncState): WantedSyncState => {
  const max = (a: Stamps, b: Stamps) => {
    const out: Stamps = { ...a };
    for (const [k, v] of Object.entries(b)) out[k] = Math.max(out[k] ?? 0, v);
    return out;
  };
  const added = max(local.added, cloud.added);
  const deleted = max(local.deleted, cloud.deleted);
  const seen = new Set<string>();
  const candidates: { book: WantedBook; order: number }[] = [];
  [...local.books, ...cloud.books].forEach((book, order) => {
    const key = wantedKey(book);
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push({ book, order });
  });
  const books = candidates
    .filter(({ book }) => (added[wantedKey(book)] ?? 0) > (deleted[wantedKey(book)] ?? -1))
    .sort((a, b) => (added[wantedKey(b.book)] ?? 0) - (added[wantedKey(a.book)] ?? 0) || a.order - b.order)
    .map(({ book }) => book);
  return { books, added, deleted };
};

export const saveWantedSyncState = (state: WantedSyncState) => {
  localStorage.setItem(WANTED_BOOKS_KEY, JSON.stringify(state.books));
  localStorage.setItem(WANTED_SYNC_KEY, JSON.stringify({ added: state.added, deleted: state.deleted }));
};
