// 采集本机阅读数据并聚合成画像。全部在本地完成，只有聚合结果会进入 prompt。
import { ConfigService } from "../../assets/lib/kookit-extra-browser.min";
import DatabaseService from "../storage/databaseService";
import { loadWantedBooks } from "../storage/wantToRead";
import { buildProfile } from "./profile";
import type { ProfileInput, UserProfile } from "./types";

const safeRecords = async (dbName: string) => {
  try {
    const records = await DatabaseService.getAllRecords(dbName);
    return Array.isArray(records) ? records : [];
  } catch (error) {
    console.warn("agent profile: read failed", dbName, error);
    return [];
  }
};

const readLocations = (): Record<string, { percentage?: string | number }> => {
  try {
    const raw = ConfigService.getAllObjectConfig("recordLocation");
    return raw && typeof raw === "object" ? raw : {};
  } catch {
    return {};
  }
};

export interface ProfileOptions {
  /** 是否读取应用内书库与笔记 */
  library: boolean;
  /** 用户自述兴趣，会一起进 prompt */
  interests: string[];
}

export const collectProfile = async (options: ProfileOptions): Promise<UserProfile> => {
  if (!options.library) {
    return buildProfile({
      books: [],
      notes: [],
      bookmarks: [],
      wanted: [],
      locations: {},
      interests: options.interests,
    });
  }

  const [books, notes, bookmarks] = await Promise.all([
    safeRecords("books"),
    safeRecords("notes"),
    safeRecords("bookmarks"),
  ]);

  const input: ProfileInput = {
    books,
    notes,
    bookmarks,
    wanted: loadWantedBooks(),
    locations: readLocations(),
    interests: options.interests,
  };
  return buildProfile(input);
};
