// AI 伴读 v3 I-A：读者互动记录的读写（渲染进程），以及按章取互动种子。
// 缓存：<数据目录>/ai-reading/<bookKey>/interactions.json（清除本书 AI 缓存时随目录删除）。
import { ConfigService } from "../../assets/lib/kookit-extra-browser.min";
import { getStorageLocation } from "../common";
import { getCompanionSource, loadBookIdentity, loadBookProfile } from "./bookProfileService";
import { profileChapterOf } from "./bookProfile";
import type { BookIndex } from "./indexText";
import {
  BookInteractions,
  emptyInteractions,
  genreAllowsInteractions,
  isInteractionsValid,
} from "./interactions";

/** 设置项：章末小测与进章预测（默认开启，值为 "no" 时关闭） */
export const QUIZ_KEY = "aiQuizEnabled";

export const isQuizEnabled = () => ConfigService.getReaderConfig(QUIZ_KEY) !== "no";

const interactionsFile = (bookKey: string) =>
  window.electronAPI.path.join(getStorageLocation() || "", "ai-reading", bookKey, "interactions.json");

export const loadInteractions = (bookKey: string): BookInteractions => {
  try {
    const fs = window.electronAPI.fs;
    const file = interactionsFile(bookKey);
    if (!fs.existsSync(file)) return emptyInteractions();
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    return isInteractionsValid(data) ? data : emptyInteractions();
  } catch (e) {
    console.warn("AI interactions unreadable", e);
    return emptyInteractions();
  }
};

/** 按函数更新并保存；本书目录不存在（还没建索引）时不写 */
export const updateInteractions = (bookKey: string, update: (s: BookInteractions) => BookInteractions) => {
  try {
    const fs = window.electronAPI.fs;
    const file = interactionsFile(bookKey);
    if (!fs.existsSync(window.electronAPI.path.dirname(file))) return;
    fs.writeFileSync(file, JSON.stringify(update(loadInteractions(bookKey)), null, 1));
  } catch (e) {
    console.warn("AI interactions not saved", e);
  }
};

/**
 * 某文档所在章的互动种子：只在知识模式、设置开启、非工具书时提供。
 * chapterKey 是该章在档案中的第一个 docIndex（PDF 一章多页），用作记录的键。
 */
export const chapterSeedsFor = (index: BookIndex, docIndex: number) => {
  if (!isQuizEnabled() || getCompanionSource(index) !== "knowledge") return null;
  if (!genreAllowsInteractions(loadBookIdentity(index)?.genre)) return null;
  const chapter = profileChapterOf(loadBookProfile(index), docIndex);
  if (!chapter) return null;
  return { chapterKey: chapter.docIndex, quiz: chapter.quiz || [], predict: chapter.predict || null };
};
