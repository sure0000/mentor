// AI 伴读 v2 阶段 A：阅读目标与引导问题的生成与缓存（渲染进程）。
// 缓存：<数据目录>/ai-reading/<bookKey>/goals.json
import { getStorageLocation } from "../common";
import { getPrompt } from "./aiGateway";
import {
  AiTaskError,
  RunningTask,
  runStructured,
} from "./chapterPointsService";
import type { BookGuide } from "./bookGuide";
import {
  BookIndex,
  detectBookLanguage,
  languageInstruction,
} from "./indexText";
import {
  READING_GOALS_SCHEMA,
  ReadingGoals,
  ReadingPurpose,
  buildReadingGoalsPrompt,
  isGoalsValid,
  toReadingGoals,
} from "./readingGoals";

const goalsFile = (bookKey: string) =>
  window.electronAPI.path.join(
    getStorageLocation() || "",
    "ai-reading",
    bookKey,
    "goals.json"
  );

export const loadReadingGoals = (bookKey: string): ReadingGoals | null => {
  try {
    const fs = window.electronAPI.fs;
    const file = goalsFile(bookKey);
    if (!fs.existsSync(file)) return null;
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    return isGoalsValid(data, bookKey) ? data : null;
  } catch (e) {
    console.warn("AI goals cache unreadable", e);
    return null;
  }
};

export const deleteReadingGoals = (bookKey: string) => {
  try {
    const fs = window.electronAPI.fs;
    const file = goalsFile(bookKey);
    if (fs.existsSync(file)) fs.unlinkSync(file);
  } catch (e) {
    console.warn("AI goals cache not removed", e);
  }
};

const saveReadingGoals = (goals: ReadingGoals) => {
  const fs = window.electronAPI.fs;
  const file = goalsFile(goals.bookKey);
  const dir = window.electronAPI.path.dirname(file);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(goals, null, 1));
};

/** 导读重新生成后，引导问题依据的是旧导读 */
export const isGoalsStale = (goals: ReadingGoals, guide: BookGuide | null) =>
  !!guide && goals.guideCreatedAt !== guide.createdAt;

/** 生成阅读目标与引导问题：一次 AI 调用，依据已有的全书导读 */
export const generateReadingGoals = async (params: {
  bookTitle: string;
  index: BookIndex;
  guide: BookGuide;
  purpose: ReadingPurpose;
  userQuestion: string;
  onRunning?: (task: RunningTask) => void;
}): Promise<ReadingGoals> => {
  const { bookTitle, index, guide, purpose, userQuestion } = params;
  const out = await runStructured({
    system: getPrompt("readingGoals"),
    prompt: buildReadingGoalsPrompt(
      bookTitle,
      guide,
      purpose,
      userQuestion,
      languageInstruction(detectBookLanguage(index.chapters))
    ),
    schema: READING_GOALS_SCHEMA,
    onRunning: params.onRunning,
  });
  let goals: ReadingGoals;
  try {
    goals = toReadingGoals(out.raw, {
      bookKey: index.bookKey,
      guide,
      purpose,
      userQuestion,
      durationMs: out.durationMs,
    });
  } catch (e) {
    throw new AiTaskError("bad-output");
  }
  saveReadingGoals(goals);
  return goals;
};
