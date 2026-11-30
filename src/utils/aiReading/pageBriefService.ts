// AI 伴读 v3 K-B：按页伴读的调用与缓存（渲染进程）。
// 缓存：<数据目录>/ai-reading/<bookKey>/pages/<docIndex>.json（一章内各页的 PageBrief）。
// 同一页的并发请求合并为一次；生成完成后通知书页重绘页边注。
import { getStorageLocation } from "../common";
import { getPrompt } from "./aiGateway";
import { AiTaskError, RunningTask, hasAiBackend, runStructured } from "./chapterPointsService";
import { guideEntryFor } from "./bookGuide";
import { loadBookGuide } from "./bookGuideService";
import { loadBookProfile } from "./bookProfileService";
import { profileChapterOf } from "./bookProfile";
import { pageBriefLanguageLine } from "./companionLanguage";
import { BookIndex, detectBookLanguage } from "./indexText";
import {
  ChapterPageBriefs,
  MIN_PAGE_CHARS,
  PAGE_BRIEF_SCHEMA,
  PageBrief,
  buildPageBriefPrompt,
  earlierConceptsFor,
  isChapterBriefsValid,
  mergePageBrief,
  pageChars,
  pageKey,
  preparePageParagraphs,
  toPageBrief,
} from "./pageBrief";

/** 设置项：书页上显示「解读本页」入口（默认开启，值为 "no" 时关闭） */
export const PAGE_BRIEF_KEY = "isAiPageBrief";

const pagesDir = (bookKey: string) =>
  window.electronAPI.path.join(getStorageLocation() || "", "ai-reading", bookKey, "pages");
const pagesFile = (bookKey: string, docIndex: number) =>
  window.electronAPI.path.join(pagesDir(bookKey), `${docIndex}.json`);

export const loadChapterPageBriefs = (bookKey: string, docIndex: number): ChapterPageBriefs | null => {
  try {
    const fs = window.electronAPI.fs;
    const file = pagesFile(bookKey, docIndex);
    if (!fs.existsSync(file)) return null;
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    return isChapterBriefsValid(data, docIndex) ? data : null;
  } catch (e) {
    console.warn("AI page briefs unreadable", e);
    return null;
  }
};

const saveChapterPageBriefs = (bookKey: string, briefs: ChapterPageBriefs) => {
  const fs = window.electronAPI.fs;
  const dir = pagesDir(bookKey);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(pagesFile(bookKey, briefs.docIndex), JSON.stringify(briefs, null, 1));
};

// ---- 变化通知（书页重绘页边注、入口刷新） ----

type ChangeListener = (bookKey: string, docIndex: number) => void;
const changeListeners = new Set<ChangeListener>();

export const subscribePageBriefs = (listener: ChangeListener) => {
  changeListeners.add(listener);
  return () => {
    changeListeners.delete(listener);
  };
};

const notify = (bookKey: string, docIndex: number) => changeListeners.forEach((l) => l(bookKey, docIndex));

// ---- 页面输入 ----

export interface PageInput {
  docIndex: number;
  paragraphs: string[];
  key: string;
}

/** 整理可见段落；文字太少的页（插图、标题页）返回 null */
export const toPageInput = (visible: { docIndex: number; paragraphs: string[] } | null): PageInput | null => {
  if (!visible || visible.docIndex < 0) return null;
  const paragraphs = preparePageParagraphs(visible.paragraphs);
  if (pageChars(paragraphs) < MIN_PAGE_CHARS) return null;
  return { docIndex: visible.docIndex, paragraphs, key: pageKey(visible.docIndex, paragraphs) };
};

export const findPageBrief = (bookKey: string, page: Pick<PageInput, "docIndex" | "key">) =>
  loadChapterPageBriefs(bookKey, page.docIndex)?.pages.find((p) => p.key === page.key) || null;

// ---- 生成 ----

const inflight = new Map<string, { promise: Promise<PageBrief>; running: RunningTask | null }>();
const taskId = (bookKey: string, key: string) => `${bookKey}|${key}`;

export const isPageBriefRunning = (bookKey: string, key: string) => inflight.has(taskId(bookKey, key));

/** 停止本书所有进行中的按页伴读（清除缓存前调用，避免清除后又写回） */
export const cancelBookPageBriefs = (bookKey: string) => {
  for (const [id, task] of inflight) {
    if (id.startsWith(bookKey + "|")) task.running?.cancel();
  }
};

/**
 * 生成一页的伴读（一次短调用）。背景：书籍档案中本章的问题、观点、难点与全书主线；
 * 没有档案时只用导读（若有）。同一页正在生成时返回同一个 Promise。
 */
export const generatePageBrief = (params: {
  bookTitle: string;
  index: BookIndex;
  page: PageInput;
}): Promise<PageBrief> => {
  const { index, page } = params;
  const id = taskId(index.bookKey, page.key);
  const existing = inflight.get(id);
  if (existing) return existing.promise;
  const task: { promise: Promise<PageBrief>; running: RunningTask | null } = {
    promise: Promise.resolve(null as unknown as PageBrief),
    running: null,
  };
  task.promise = (async () => {
    if (!hasAiBackend()) throw new AiTaskError("no-service");
    const guide = loadBookGuide(index.bookKey);
    const profile = loadBookProfile(index);
    const entry = guideEntryFor(guide, page.docIndex);
    const chapterStart = entry?.docIndex ?? page.docIndex;
    const chapterTitle =
      entry?.title || index.chapters.find((c) => c.docIndex === page.docIndex)?.title || "";
    const earlierConcepts = earlierConceptsFor(guide?.concepts || [], chapterStart);
    const out = await runStructured({
      system: getPrompt("pageBrief"),
      prompt: buildPageBriefPrompt({
        bookTitle: params.bookTitle,
        chapterTitle,
        mainline: guide?.mainline || "",
        chapter: profileChapterOf(profile, page.docIndex),
        earlierConcepts,
        paragraphs: page.paragraphs,
        languageLine: pageBriefLanguageLine(detectBookLanguage(index.chapters)),
      }),
      schema: PAGE_BRIEF_SCHEMA,
      onRunning: (t) => (task.running = t),
    });
    let brief: PageBrief;
    try {
      brief = toPageBrief(out.raw, { docIndex: page.docIndex, paragraphs: page.paragraphs, earlierConcepts });
    } catch (e) {
      throw new AiTaskError("bad-output", "", out.costUsd);
    }
    saveChapterPageBriefs(
      index.bookKey,
      mergePageBrief(loadChapterPageBriefs(index.bookKey, page.docIndex), brief)
    );
    notify(index.bookKey, page.docIndex);
    return brief;
  })().finally(() => inflight.delete(id));
  inflight.set(id, task);
  return task.promise;
};
