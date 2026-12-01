// AI 伴读：说明文字（注脚、概括、档案、页边注）的语言设置。
// 从 readingMarksService 拆出，供书籍档案、按页伴读等服务共用而不形成循环依赖。
import { ConfigService } from "../../assets/lib/kookit-extra-browser.min";
import { languageInstruction } from "./indexText";

/** 注脚与概括的语言：zh（默认）= 一律中文；book = 跟随书籍语言。原文 quote 始终保持原文语言 */
export type MarksLanguage = "zh" | "book";
export const MARKS_LANG_KEY = "aiReadingMarksLang";

export const getMarksLanguage = (): MarksLanguage =>
  ConfigService.getReaderConfig(MARKS_LANG_KEY) === "book" ? "book" : "zh";

export const setMarksLanguage = (lang: MarksLanguage) => {
  ConfigService.setReaderConfig(MARKS_LANG_KEY, lang);
};

/** 书籍档案（v3 K-A）的说明语言：同样遵守「注脚语言」设置；术语保持本书正文的语言，便于在原文中定位 */
export const profileLanguageLine = (bookLang: "zh" | "en") =>
  getMarksLanguage() === "zh"
    ? "除 term 与 keyTerms 用本书正文的语言外，其余字段一律使用简体中文。"
    : languageInstruction(bookLang) + "term 与 keyTerms 用本书正文的语言。";

export const marksLanguageLine = (bookLang: "zh" | "en") =>
  (getMarksLanguage() === "zh" ? "overview 与 footnote 一律使用简体中文。" : languageInstruction(bookLang)) +
  "quote 必须保持原文语言，逐字复制，不得翻译。";

/** 按页伴读（v3 K-B）的说明语言：role 与 footnote 遵守「注脚语言」设置，quote 保持原文 */
export const pageBriefLanguageLine = (bookLang: "zh" | "en") =>
  (getMarksLanguage() === "zh" ? "role 与 footnote 一律使用简体中文。" : languageInstruction(bookLang)) +
  "quote 必须保持原文语言，逐字复制，不得翻译。";

/** 论证树（v3 I-B）的说明语言：节点概括遵守「注脚语言」设置，quote 保持原文 */
export const argumentTreeLanguageLine = (bookLang: "zh" | "en") =>
  (getMarksLanguage() === "zh" ? "thesis 与 text 一律使用简体中文。" : languageInstruction(bookLang)) +
  "quote 必须保持原文语言，逐字复制，不得翻译。";

/** 观点交锋（v3 I-C）的说明语言：遵守「注脚语言」设置 */
export const debateLanguageLine = (bookLang: "zh" | "en") =>
  getMarksLanguage() === "zh" ? "who 与 point 一律使用简体中文。" : languageInstruction(bookLang);
