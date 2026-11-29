// @vitest-environment jsdom
import { beforeEach, expect, it } from "vitest";
import {
  linkStoreEdition, loadWantedBooks, loadWantedSyncState, mergeWantedSyncState, parseWantedSyncState,
  removeStartedBook, toggleWantedBook, type WantedBook,
} from "./wantToRead";

const book: WantedBook = {
  id: "42", sourceId: "douban", title: "红楼梦", abstract: "曹雪芹",
  coverUrl: "", votes: 0, rating: null, url: "https://book.douban.com/subject/42/",
};
beforeEach(() => localStorage.clear());

it("keeps a downloaded book until its matching file opens, without removing namesakes", () => {
  const other = { ...book, sourceId: "goodreads" as const };
  toggleWantedBook(toggleWantedBook([], book), other);
  linkStoreEdition("hash", book);
  expect(loadWantedBooks()).toEqual([other, book]);
  expect(removeStartedBook("different")).toBeUndefined();
  expect(removeStartedBook("hash")).toEqual([other]);
  expect(removeStartedBook("hash")).toBeUndefined();
  expect(loadWantedBooks()).toEqual([other]);
});

it("also matches a separately imported edition by ISBN, never by an empty ISBN", () => {
  toggleWantedBook([], { ...book, isbn: "978-7-02-000220-7" });
  expect(removeStartedBook("other", "")).toBeUndefined();
  expect(removeStartedBook("other", "9787020002207")).toEqual([]);
});

it("saves a catalog book without a downloaded file and restores it on reload", () => {
  expect(loadWantedBooks()).toEqual([]);
  toggleWantedBook([], book);
  expect(loadWantedBooks()).toEqual([book]);
  toggleWantedBook(loadWantedBooks(), { ...book, title: "新版书名" });
  expect(loadWantedBooks()).toEqual([]);
});

it("keeps matching ids from different catalogs independent", () => {
  const other = { ...book, sourceId: "goodreads" as const, url: "https://www.goodreads.com/book/show/42" };
  toggleWantedBook(toggleWantedBook([], book), other);
  expect(loadWantedBooks()).toEqual([other, book]);
  toggleWantedBook(loadWantedBooks(), book);
  expect(loadWantedBooks()).toEqual([other]);
});

it("recovers from malformed persisted data", () => {
  localStorage.setItem("mentor-want-to-read", "invalid");
  expect(loadWantedBooks()).toEqual([]);
  localStorage.setItem("mentor-want-to-read", JSON.stringify([null, {}, book]));
  expect(loadWantedBooks()).toEqual([book]);
});

const other: WantedBook = { ...book, id: "7", title: "西游记" };
const third: WantedBook = { ...book, id: "9", title: "水浒传" };

it("records when each book is added or removed, including when its file opens", () => {
  toggleWantedBook([], book);
  toggleWantedBook(loadWantedBooks(), other);
  toggleWantedBook(loadWantedBooks(), other);
  linkStoreEdition("hash", book);
  removeStartedBook("hash");
  const { added, deleted } = loadWantedSyncState();
  expect(Object.keys(added).sort()).toEqual(["douban:42", "douban:7"]);
  expect(Object.keys(deleted).sort()).toEqual(["douban:42", "douban:7"]);
});

it("merges both devices' books instead of overwriting either list", () => {
  const merged = mergeWantedSyncState(
    { books: [book], added: { "douban:42": 10 }, deleted: {} },
    { books: [other], added: { "douban:7": 20 }, deleted: {} },
  );
  expect(merged.books).toEqual([other, book]);
});

it("lets the latest add or remove win for the same book", () => {
  const removedLater = mergeWantedSyncState(
    { books: [book], added: { "douban:42": 10 }, deleted: {} },
    { books: [], added: { "douban:42": 10 }, deleted: { "douban:42": 30 } },
  );
  expect(removedLater.books).toEqual([]);
  const addedAgain = mergeWantedSyncState(
    { books: [book], added: { "douban:42": 40 }, deleted: {} },
    { books: [], added: {}, deleted: { "douban:42": 30 } },
  );
  expect(addedAgain.books).toEqual([book]);
});

it("keeps books saved before syncing existed unless another device removed them", () => {
  // 升级前加的书没有时间戳
  const merged = mergeWantedSyncState(
    { books: [book, other, third], added: {}, deleted: {} },
    { books: [], added: {}, deleted: { "douban:7": 5 } },
  );
  expect(merged.books).toEqual([book, third]);
});

it("ignores malformed cloud data", () => {
  expect(parseWantedSyncState("not json")).toEqual({ books: [], added: {}, deleted: {} });
  expect(parseWantedSyncState(JSON.stringify({ books: [null, book], added: { a: "x", b: 2 }, deleted: [] })))
    .toEqual({ books: [book], added: { b: 2 }, deleted: {} });
});
