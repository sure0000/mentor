import { ConfigService, KookitConfig } from "../../assets/lib/kookit-extra-browser.min";
import { appearanceSettingList, readerSettingList, readingSettingList } from "../../constants/settingList";
import { DEFAULT_PROMPTS } from "../aiReading/prompts";

// readerConfig also contains device state, paths and service credentials. Only
// include settings that make sense on another device.
const styleKeys = new Set<string>(KookitConfig.StyleKeys);
const preferenceKeys = new Set([
  ...styleKeys,
  ...[...appearanceSettingList, ...readerSettingList, ...readingSettingList].map(item => item.propName),
  ...Object.keys(DEFAULT_PROMPTS).map(key => key + "Prompt"),
  "lang", "appSkin", "themeColor", "systemFont", "shortcutConfig",
  "animation", "bookLayout", "codeHighlight", "customBookCSS", "isCustomBookCSS",
  "pdfFitPage", "isFitPage", "isSettingLocked", "isNavLocked", "isSettingPanelMoreOpen",
  "isDockedRight", "isExpandContent", "isReadingRuler", "readingRulerLineHeight",
  "readingRulerBackgroundOpacity", "isSpeedReading", "speedReadingSpeed",
  "autoScrollRate", "isParagraphMode", "revertDirection", "pdfTranslationView",
  "pdfTransShowSource", "fullTranslationTarget", "fullTranslationUnit",
  "annotationBrushColor", "annotationBrushWidth", "annotationEraserWidth",
  "annotationHighlighterColor", "annotationHighlighterOpacity", "annotationHighlighterWidth",
  "annotationLineStyle", "annotationQuickErase", "annotationShapeColor",
  "annotationShapeType", "annotationShapeWidth", "annotationStyle",
  "annotationTextColor", "annotationTextFont", "annotationTextSize",
  "viewMode", "cardScale", "bookSortCode", "noteSortCode", "navSortCode",
  "voiceEngine", "voiceIndex", "voiceLocale", "voiceName", "voiceSpeed",
  "multiRoleChildEngine", "multiRoleChildVoice", "multiRoleFemaleEngine", "multiRoleFemaleVoice",
  "multiRoleMaleEngine", "multiRoleMaleVoice", "multiRoleNarratorEngine", "multiRoleNarratorVoice",
  "multiRoleVoiceType", "transSource", "transTarget", "transService", "dictService", "dictTarget",
  "aiAssistanceModel", "aiDictModel", "aiTranslateModel", "aiReadingMarksLang",
  "aiReadingMarksScope", "aiReadingFocusMode", "aiPeerQuotesOnPage", "isAiSpoilerSafe",
  "isAiChapterEndPrompt", "isAiChapterPreview", "isAiHeadingHint", "isAiPageBrief",
  "isAiResumeCard", "aiQuizEnabled", "aiProactiveLevel", "aiProactiveDailyBudget",
]);
preferenceKeys.delete("isAllowScript");
styleKeys.delete("isAllowScript");

type Fields = Record<string, string>;
type Config = Record<string, string>;
type SyncRecords = Record<string, { operation: string; time: number }>;
const readerPrefix = "config.readerConfig.browser.";
const bookPrefix = "config.objectConfig.seperateStyleConfig.";
const enabledRecord = "config.listConfig.general.seperateStyleBooks";

function pickFields(value: unknown, keys: Set<string>): Fields {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).filter(
    ([key, field]) => keys.has(key) && typeof field === "string"
  ));
}

function portablePreferences(config: Config) {
  const reader: Fields = pickFields(JSON.parse(config.readerConfig || "{}"), preferenceKeys);
  const books = Object.fromEntries(Object.entries(
    JSON.parse(config.seperateStyleConfig || "{}") || {}
  ).map(([key, style]) => [key, pickFields(style, styleKeys)]));
  const list: unknown = JSON.parse(config.seperateStyleBooks || "[]");
  const enabled: string[] = Array.isArray(list) ? list.filter(key => typeof key === "string") : [];
  return { reader, books, enabled };
}

export function getLocalPreferences(): Config {
  return Object.fromEntries(["readerConfig", "seperateStyleConfig", "seperateStyleBooks"]
    .map(key => [key, ConfigService.getItem(key)]).filter(([, value]) => value != null));
}

export function cloudPreferenceConfig(config: Config): Config {
  const { reader, books, enabled } = portablePreferences(config);
  return {
    readerConfig: JSON.stringify(reader),
    seperateStyleConfig: JSON.stringify(books),
    seperateStyleBooks: JSON.stringify(enabled),
  };
}

// Older versions uploaded edit timestamps without the values. Ignore such
// orphaned stamps, and seed settings from pre-sync profiles at lowest priority.
export function preferenceSyncRecords(
  config: Config,
  records: SyncRecords,
  remoteRecords?: SyncRecords
): SyncRecords {
  const { reader, books, enabled } = portablePreferences(config);
  const result = { ...records };
  for (const key of Object.keys(result)) {
    if (key.startsWith("config.readerConfig.") &&
        !(key.startsWith(readerPrefix) && Object.hasOwn(reader, key.slice(readerPrefix.length)))) {
      delete result[key];
    } else if (key.startsWith(bookPrefix) && !Object.hasOwn(books, key.slice(bookPrefix.length))
        && result[key].operation !== "delete") {
      delete result[key];
    } else if (key === enabledRecord && !config.seperateStyleBooks) {
      delete result[key];
    }
  }
  const seed = (key: string) => {
    if (remoteRecords?.[key] && (!result[key] || result[key].time === 1)) {
      // An untouched default must yield even to an unstamped legacy cloud value.
      delete result[key];
    } else {
      result[key] ??= { operation: "update", time: 1 };
    }
  };
  for (const key of Object.keys(reader)) seed(readerPrefix + key);
  for (const key of Object.keys(books)) seed(bookPrefix + key);
  if (enabled.length) seed(enabledRecord);
  return result;
}
