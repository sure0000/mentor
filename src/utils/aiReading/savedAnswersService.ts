// AI 伴读：问 AI / 没看懂 / 问作者 生成内容的保存与读取（渲染进程）。
// 缓存：<数据目录>/ai-reading/<bookKey>/answers.json（清除本书 AI 缓存时随目录删除）。
// 每条记录带生成依据 anchor，书页上据此画淡淡的点线标记，点开可再读并重新生成。
import { getStorageLocation } from "../common";
import {
  SavedAnswer,
  SavedAnswerKind,
  SavedAnswersFile,
  SavedTurn,
  appendTurn,
  emptySavedAnswers,
  isSavedAnswersValid,
  removeSavedAnswer,
  replaceTurn,
  savedAnswerId,
} from "./savedAnswers";

const answersFile = (bookKey: string) =>
  window.electronAPI.path.join(
    getStorageLocation() || "",
    "ai-reading",
    bookKey,
    "answers.json"
  );

export const loadSavedAnswers = (bookKey: string): SavedAnswersFile => {
  try {
    const fs = window.electronAPI.fs;
    const file = answersFile(bookKey);
    if (!fs.existsSync(file)) return emptySavedAnswers();
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    return isSavedAnswersValid(data) ? data : emptySavedAnswers();
  } catch (e) {
    console.warn("AI saved answers unreadable", e);
    return emptySavedAnswers();
  }
};

const writeSavedAnswers = (bookKey: string, file: SavedAnswersFile) => {
  try {
    const fs = window.electronAPI.fs;
    const path = window.electronAPI.path;
    const dir = path.dirname(answersFile(bookKey));
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(answersFile(bookKey), JSON.stringify(file), "utf8");
    return true;
  } catch (e) {
    console.warn("AI saved answers unwritable", e);
    return false;
  }
};

// ---- 变更通知：书页标记与面板据此重绘 ----

type Listener = (bookKey: string, docIndex: number) => void;
const listeners = new Set<Listener>();

export const subscribeSavedAnswersChanged = (listener: Listener) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

const notify = (bookKey: string, docIndex: number) => {
  listeners.forEach((l) => l(bookKey, docIndex));
};

// ---- 读写 ----

/** 追加一轮生成结果（问 AI 的一次提问 / 没看懂的一层 / 问作者的一次追问） */
export const saveAnswerTurn = (params: {
  bookKey: string;
  kind: SavedAnswerKind;
  docIndex: number;
  anchor: string;
  turn: SavedTurn;
}): SavedAnswer | null => {
  if (!params.bookKey) return null;
  const before = loadSavedAnswers(params.bookKey);
  const next = appendTurn(before, params);
  if (!writeSavedAnswers(params.bookKey, next)) return null;
  notify(params.bookKey, params.docIndex);
  const id = savedAnswerId(params.kind, params.docIndex, params.anchor);
  return next.items.find((i) => i.id === id) || null;
};

/** 重新生成后写回某一轮 */
export const updateAnswerTurn = (params: {
  bookKey: string;
  id: string;
  docIndex: number;
  turnIndex: number;
  turn: SavedTurn;
}) => {
  const before = loadSavedAnswers(params.bookKey);
  const next = replaceTurn(before, params.id, params.turnIndex, params.turn);
  if (writeSavedAnswers(params.bookKey, next)) notify(params.bookKey, params.docIndex);
};

export const deleteSavedAnswer = (params: {
  bookKey: string;
  id: string;
  docIndex: number;
}) => {
  const before = loadSavedAnswers(params.bookKey);
  const next = removeSavedAnswer(before, params.id);
  if (writeSavedAnswers(params.bookKey, next)) notify(params.bookKey, params.docIndex);
};
