// 「想读」书单的云同步：书单是本应用自有的数据，不在同步引擎的配置列表里，
// 单独存为云端 config/mentor-want-to-read.json，每次同步时与本地按书合并后写回两边。
import ConfigUtil from "../file/configUtil";
import {
  loadWantedSyncState,
  mergeWantedSyncState,
  parseWantedSyncState,
  saveWantedSyncState,
} from "./wantToRead";

const CLOUD_TYPE = "mentor-want-to-read";

export const syncWantedBooks = async () => {
  const cloudText = (await ConfigUtil.downloadConfig(CLOUD_TYPE)) || "{}";
  const cloud = parseWantedSyncState(cloudText);
  const merged = mergeWantedSyncState(loadWantedSyncState(), cloud);
  saveWantedSyncState(merged);
  const mergedText = JSON.stringify(merged);
  // 云端已是合并结果时不再上传
  if (JSON.stringify(cloud) !== mergedText) {
    await ConfigUtil.uploadConfigText(CLOUD_TYPE, mergedText);
  }
  return merged.books;
};
