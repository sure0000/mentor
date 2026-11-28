// AI 伴读 v2 阶段 D：阅读访问记录、回顾卡组装与读书笔记导出（渲染进程）。不调用 AI。
// 缓存：<数据目录>/ai-reading/<bookKey>/visit.json
import { saveAs } from "file-saver";
import Book from "../../models/Book";
import Note from "../../models/Note";
import { getStorageLocation } from "../common";
import { BookIndex } from "./indexText";
import { loadBookGuide } from "./bookGuideService";
import { loadChapterPoints } from "./chapterPointsService";
import { loadChapterMarks } from "./readingMarksService";
import { loadReadingGoals } from "./readingGoalsService";
import {
  loadAllReflections,
  loadChapterReflection,
} from "./chapterReflectionService";
import { loadPeerSummary } from "./peerSummaryService";
import { summarizeGoalProgress } from "./chapterReflection";
import {
  ReadingVisit,
  ResumeCard,
  buildReadingNotesMarkdown,
  buildResumeCard,
} from "./readingReview";

/** 设置项：隔几天重新打开书时显示回顾卡（默认开启，值为 "no" 时关闭） */
export const RESUME_CARD_KEY = "isAiResumeCard";

const visitFile = (bookKey: string) =>
  window.electronAPI.path.join(
    getStorageLocation() || "",
    "ai-reading",
    bookKey,
    "visit.json"
  );

export const loadVisit = (bookKey: string): ReadingVisit | null => {
  try {
    const fs = window.electronAPI.fs;
    const file = visitFile(bookKey);
    if (!fs.existsSync(file)) return null;
    const v = JSON.parse(fs.readFileSync(file, "utf8"));
    return v && v.bookKey === bookKey && Number.isFinite(v.lastAt) ? v : null;
  } catch (e) {
    return null;
  }
};

/** 记录本次阅读位置（只在已有 AI 伴读目录时写入，不为从未用过伴读的书建目录） */
export const saveVisit = (visit: ReadingVisit) => {
  try {
    const fs = window.electronAPI.fs;
    const file = visitFile(visit.bookKey);
    if (!fs.existsSync(window.electronAPI.path.dirname(file))) return;
    fs.writeFileSync(file, JSON.stringify(visit));
  } catch (e) {
    console.warn("AI visit not saved", e);
  }
};

const goalStatusOf = (index: BookIndex) => {
  const goals = loadReadingGoals(index.bookKey);
  return goals ? summarizeGoalProgress(goals, loadAllReflections(index)) : [];
};

/** 根据上次访问记录组装回顾卡（打开书时调用一次，须在更新访问记录之前） */
export const getResumeCard = (
  index: BookIndex,
  visit: ReadingVisit | null,
  now = Date.now()
): ResumeCard | null => {
  if (!visit) return null;
  const chapter = index.chapters.find((c) => c.docIndex === visit.docIndex);
  return buildResumeCard({
    visit,
    now,
    guide: loadBookGuide(index.bookKey),
    points: chapter ? loadChapterPoints(index.bookKey, chapter) : null,
    reflection: chapter ? loadChapterReflection(index.bookKey, chapter) : null,
    goalStatus: goalStatusOf(index),
  });
};

const sanitizeFileName = (name: string) =>
  name.replace(/[\\/:*?"<>|]+/g, "_").slice(0, 80) || "book";

/** 生成并下载个人读书笔记（Markdown）。notes 为阅读器已加载的划线与笔记 */
export const exportReadingNotes = (
  book: Book,
  index: BookIndex,
  notes: Note[]
) => {
  const mine = notes.filter((n) => n.bookKey === book.key);
  const chapters = index.chapters.map((c) => ({
    docIndex: c.docIndex,
    title: c.title,
    points: loadChapterPoints(index.bookKey, c),
    marks: loadChapterMarks(index.bookKey, c),
    reflection: loadChapterReflection(index.bookKey, c),
    highlights: mine
      .filter((n) => n.chapterIndex === c.docIndex)
      .sort(
        (a, b) =>
          parseFloat(a.percentage || "0") - parseFloat(b.percentage || "0")
      )
      .map((n) => ({ text: n.text, note: n.notes || "" })),
  }));
  const md = buildReadingNotesMarkdown({
    bookTitle: book.name,
    author: book.author,
    exportedAt: new Date(),
    guide: loadBookGuide(index.bookKey),
    goals: loadReadingGoals(index.bookKey),
    goalStatus: goalStatusOf(index),
    chapters,
    peers: loadPeerSummary(index.bookKey),
  });
  saveAs(
    new Blob([md], { type: "text/markdown;charset=utf-8" }),
    `${sanitizeFileName(book.name)}-读书笔记.md`
  );
  return md.length;
};
