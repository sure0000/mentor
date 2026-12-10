// 用户画像的本地持久化：每轮对话重建后保存，扫描目录后即时并入。
// 画像只留在本机，和对话记录一样放在 localStorage；没有 localStorage 时
// （单测、node 环境）退化成内存存储，行为一致。
import { topTerms } from "./profile";
import type { FolderSummary, UserProfile } from "./types";

const STORAGE_KEY = "mentor-agent-profile";
const memory = new Map<string, string>();

// 渲染端用 localStorage；单测跑在 node 里没有 window，直接用内存
const localStore = (): Storage | null => {
  try {
    if (typeof window === "undefined") return null;
    return window.localStorage;
  } catch {
    // 隐私模式等场景读不到，用内存兜底
    return null;
  }
};

const readRaw = (): string | null => {
  return localStore()?.getItem(STORAGE_KEY) ?? memory.get(STORAGE_KEY) ?? null;
};

const writeRaw = (value: string) => {
  memory.set(STORAGE_KEY, value);
  try {
    localStore()?.setItem(STORAGE_KEY, value);
  } catch {
    // 写不进去不影响本轮对话
  }
};

const isProfile = (value: unknown): value is UserProfile => {
  if (!value || typeof value !== "object") return false;
  const profile = value as UserProfile;
  return (
    profile.version === 1 &&
    typeof profile.generatedAt === "number" &&
    !!profile.library &&
    !!profile.notes
  );
};

export const loadProfile = (): UserProfile | null => {
  const raw = readRaw();
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return isProfile(parsed) ? parsed : null;
  } catch {
    return null;
  }
};

export const saveProfile = (profile: UserProfile): void => {
  if (!isProfile(profile)) return;
  writeRaw(JSON.stringify(profile));
};

export const clearProfile = (): void => {
  memory.delete(STORAGE_KEY);
  try {
    localStore()?.removeItem(STORAGE_KEY);
  } catch {
    // 忽略
  }
};

/** 扫描工具的返回值 -> 画像里的目录摘要；只保留书名主题词，不落路径 */
export const folderFromScan = (details: unknown): FolderSummary | null => {
  if (!details || typeof details !== "object") return null;
  const data = details as Record<string, unknown>;
  const label = typeof data.label === "string" ? data.label.trim() : "";
  if (!label) return null;
  const titles = Array.isArray(data.titles)
    ? data.titles.filter((title): title is string => typeof title === "string")
    : [];
  const extensions =
    data.extensions && typeof data.extensions === "object"
      ? (data.extensions as Record<string, number>)
      : {};
  return {
    label,
    totalFiles: typeof data.totalFiles === "number" ? data.totalFiles : titles.length,
    extensions,
    topTerms: topTerms(titles).slice(0, 20).map((term) => term.term),
    truncated: data.truncated === true,
  };
};

/** 把一次目录扫描并进画像；没有旧画像时返回 null */
export const mergeFolderScan = (details: unknown): UserProfile | null => {
  const folder = folderFromScan(details);
  const profile = loadProfile();
  if (!folder || !profile) return null;
  const folders = (profile.folders || []).filter((item) => item.label !== folder.label);
  const next: UserProfile = {
    ...profile,
    folders: [...folders, folder],
    generatedAt: Date.now(),
  };
  saveProfile(next);
  return next;
};

/** 用户移除目录时同步删掉画像里的条目 */
export const removeFolderProfile = (label: string): UserProfile | null => {
  const profile = loadProfile();
  if (!profile || !label || !profile.folders?.length) return profile;
  const folders = profile.folders.filter((item) => item.label !== label);
  const next: UserProfile = { ...profile, folders, generatedAt: Date.now() };
  saveProfile(next);
  return next;
};
