// AI 伴读 v2 阶段 C：章末复述反馈的生成与缓存（渲染进程）。
// 缓存：<数据目录>/ai-reading/<bookKey>/reflections/<docIndex>.json
import { getStorageLocation } from "../common";
import { getPrompt } from "./aiGateway";
import {
  AiTaskError,
  RunningTask,
  runStructured,
} from "./chapterPointsService";
import { CURRENT_CHAPTER_MAX } from "./bookQa";
import { BookIndex, IndexChapter } from "./indexText";
import { loadChapterMarks } from "./readingMarksService";
import { loadReadingGoals } from "./readingGoalsService";
import {
  ChapterReflection,
  REFLECTION_SCHEMA,
  buildReflectionPrompt,
  isReflectionValid,
  toChapterReflection,
} from "./chapterReflection";

const reflectionsDir = (bookKey: string) =>
  window.electronAPI.path.join(
    getStorageLocation() || "",
    "ai-reading",
    bookKey,
    "reflections"
  );

const reflectionFile = (bookKey: string, docIndex: number) =>
  window.electronAPI.path.join(reflectionsDir(bookKey), `${docIndex}.json`);

export const loadChapterReflection = (
  bookKey: string,
  chapter: IndexChapter
): ChapterReflection | null => {
  try {
    const fs = window.electronAPI.fs;
    const file = reflectionFile(bookKey, chapter.docIndex);
    if (!fs.existsSync(file)) return null;
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    return isReflectionValid(data, chapter) ? data : null;
  } catch (e) {
    console.warn("AI reflection cache unreadable", e);
    return null;
  }
};

/** 本书所有有效的复述（按章节顺序），用于汇总引导问题进度 */
export const loadAllReflections = (index: BookIndex): ChapterReflection[] =>
  index.chapters
    .map((c) => loadChapterReflection(index.bookKey, c))
    .filter((r): r is ChapterReflection => !!r);

const saveChapterReflection = (
  bookKey: string,
  reflection: ChapterReflection
) => {
  const fs = window.electronAPI.fs;
  const dir = reflectionsDir(bookKey);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    reflectionFile(bookKey, reflection.docIndex),
    JSON.stringify(reflection, null, 1)
  );
};

/** 对读者的复述生成反馈（一次 AI 调用），同时判断本章对各引导问题的回答程度 */
export const generateChapterReflection = async (params: {
  bookTitle: string;
  index: BookIndex;
  chapter: IndexChapter;
  summary: string;
  onRunning?: (task: RunningTask) => void;
}): Promise<ChapterReflection> => {
  const { index, chapter } = params;
  const questions = loadReadingGoals(index.bookKey)?.questions || [];
  const out = await runStructured({
    system: getPrompt("chapterReflection"),
    prompt: buildReflectionPrompt({
      bookTitle: params.bookTitle,
      chapterTitle: chapter.title,
      chapterText: chapter.text,
      marks: loadChapterMarks(index.bookKey, chapter),
      questions,
      summary: params.summary,
      maxChars: CURRENT_CHAPTER_MAX,
      // 读英文书的中文读者常用中文复述：反馈跟随复述的语言，而不是书的语言
      languageLine: "反馈（text、comment、note）使用读者复述所用的语言。",
    }),
    schema: REFLECTION_SCHEMA,
    onRunning: params.onRunning,
  });
  let reflection: ChapterReflection;
  try {
    reflection = toChapterReflection(out.raw, {
      docIndex: chapter.docIndex,
      chapterTitle: chapter.title,
      chapterText: chapter.text,
      summary: params.summary,
      questions,
      durationMs: out.durationMs,
    });
  } catch (e) {
    throw new AiTaskError("bad-output");
  }
  saveChapterReflection(index.bookKey, reflection);
  return reflection;
};
