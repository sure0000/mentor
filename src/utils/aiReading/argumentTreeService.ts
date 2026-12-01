// AI 伴读 v3 I-B：本章论证树的调用与缓存（渲染进程）。
// 缓存：<数据目录>/ai-reading/<bookKey>/structure/<docIndex>.json（知识模式生成的论证树）。
// 原文模式由章节标注的段落角色在本地组装，不缓存、不调用。
import { getStorageLocation } from "../common";
import { getPrompt } from "./aiGateway";
import { AiTaskError, RunningTask, hasAiBackend, runStructured } from "./chapterPointsService";
import { guideEntryFor } from "./bookGuide";
import { loadBookGuide } from "./bookGuideService";
import { loadBookProfile } from "./bookProfileService";
import { profileChapterOf } from "./bookProfile";
import { argumentTreeLanguageLine } from "./companionLanguage";
import { BookIndex, IndexChapter, detectBookLanguage } from "./indexText";
import { chapterParagraphs, loadChapterMarks } from "./readingMarksService";
import {
  ARGUMENT_TREE_SCHEMA,
  ArgumentTree,
  buildArgumentTreePrompt,
  isArgumentTreeValid,
  toArgumentTree,
  treeFromRoles,
} from "./argumentTree";

const treeDir = (bookKey: string) =>
  window.electronAPI.path.join(getStorageLocation() || "", "ai-reading", bookKey, "structure");
const treeFile = (bookKey: string, docIndex: number) =>
  window.electronAPI.path.join(treeDir(bookKey), `${docIndex}.json`);

const loadKnowledgeTree = (bookKey: string, chapter: IndexChapter): ArgumentTree | null => {
  try {
    const fs = window.electronAPI.fs;
    const file = treeFile(bookKey, chapter.docIndex);
    if (!fs.existsSync(file)) return null;
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    return isArgumentTreeValid(data, chapter.docIndex, chapter.text) ? data : null;
  } catch (e) {
    console.warn("AI argument tree unreadable", e);
    return null;
  }
};

/**
 * 本章的论证树：本章有原文标注（含段落角色）时由角色组装（更可靠，优先）；
 * 否则用知识模式生成过的缓存。都没有时为 null。
 */
export const loadArgumentTree = (bookKey: string, chapter: IndexChapter): ArgumentTree | null => {
  const marks = loadChapterMarks(bookKey, chapter);
  const fromRoles = marks
    ? treeFromRoles({
        docIndex: chapter.docIndex,
        overview: marks.overview,
        roles: marks.roles,
        paragraphs: chapterParagraphs(chapter),
        chapterText: chapter.text,
      })
    : null;
  return fromRoles || loadKnowledgeTree(bookKey, chapter);
};

const inflight = new Map<string, { promise: Promise<ArgumentTree>; running: RunningTask | null }>();
const taskId = (bookKey: string, docIndex: number) => `${bookKey}|${docIndex}`;

export const isArgumentTreeRunning = (bookKey: string, docIndex: number) =>
  inflight.has(taskId(bookKey, docIndex));

/** 停止本书所有进行中的论证树生成（清除缓存前调用，避免清除后又写回） */
export const cancelBookArgumentTrees = (bookKey: string) => {
  for (const [id, task] of inflight) {
    if (id.startsWith(bookKey + "|")) task.running?.cancel();
  }
};

/** 知识模式：凭模型对本书的了解生成本章论证树（一次短调用），短引在本章原文中核对 */
export const generateArgumentTree = (params: {
  bookTitle: string;
  index: BookIndex;
  chapter: IndexChapter;
}): Promise<ArgumentTree> => {
  const { index, chapter } = params;
  const id = taskId(index.bookKey, chapter.docIndex);
  const existing = inflight.get(id);
  if (existing) return existing.promise;
  const task: { promise: Promise<ArgumentTree>; running: RunningTask | null } = {
    promise: Promise.resolve(null as unknown as ArgumentTree),
    running: null,
  };
  task.promise = (async () => {
    if (!hasAiBackend()) throw new AiTaskError("no-service");
    const guide = loadBookGuide(index.bookKey);
    const out = await runStructured({
      system: getPrompt("argumentTree"),
      prompt: buildArgumentTreePrompt({
        bookTitle: params.bookTitle,
        chapterTitle: guideEntryFor(guide, chapter.docIndex)?.title || chapter.title,
        mainline: guide?.mainline || "",
        chapter: profileChapterOf(loadBookProfile(index), chapter.docIndex),
        chapterHead: chapter.text,
        languageLine: argumentTreeLanguageLine(detectBookLanguage(index.chapters)),
      }),
      schema: ARGUMENT_TREE_SCHEMA,
      onRunning: (t) => (task.running = t),
    });
    let tree: ArgumentTree;
    try {
      tree = toArgumentTree(out.raw, { docIndex: chapter.docIndex, chapterText: chapter.text });
    } catch (e) {
      throw new AiTaskError("bad-output", "", out.costUsd);
    }
    const fs = window.electronAPI.fs;
    const dir = treeDir(index.bookKey);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(treeFile(index.bookKey, chapter.docIndex), JSON.stringify(tree, null, 1));
    return tree;
  })().finally(() => inflight.delete(id));
  inflight.set(id, task);
  return task.promise;
};
