// AI 伴读 v3 P：主动伴读的触发规则与频率控制（纯逻辑，无 DOM / 无 IPC，便于单测）。
// 设计见 docs/ai-reading/proactive-companion-design.md §5.2 / §5.4。
import { normalizeForMatch } from "./chapterPoints";
import type { BookGenre } from "./bookProfile";
import type { GuideConcept } from "./bookGuide";
import type { PageBrief } from "./pageBrief";
import type { SignalLevel } from "./readingSignals";

/** off = 关闭；quiet = 只有页边注、预读卡、章末卡；normal = 加气泡；active = 降低停留阈值、快翻也提示 */
export type ProactiveLevel = "off" | "quiet" | "normal" | "active";
export const PROACTIVE_LEVELS: ProactiveLevel[] = ["off", "quiet", "normal", "active"];

/** 没设置过时：叙事类默认安静（避免打扰沉浸与剧透），其余默认适中 */
export const resolveLevel = (setting: string | null | undefined, genre: BookGenre | null): ProactiveLevel => {
  if (PROACTIVE_LEVELS.includes(setting as ProactiveLevel)) return setting as ProactiveLevel;
  return genre === "narrative" ? "quiet" : "normal";
};

export const downgradeLevel = (level: ProactiveLevel): ProactiveLevel =>
  level === "active" ? "normal" : level === "normal" ? "quiet" : level;

export type ProactiveSignal = "dwell" | "fastForward" | "backFlip";

/** 各档启用的信号：安静档不出气泡；快翻提示只在积极档 */
export const enabledSignals = (level: ProactiveLevel): ProactiveSignal[] =>
  level === "active"
    ? ["dwell", "fastForward", "backFlip"]
    : level === "normal"
      ? ["dwell", "backFlip"]
      : [];

export const signalLevelOf = (level: ProactiveLevel): SignalLevel => (level === "active" ? "active" : "normal");

// ---- 频率控制 ----

export const MAX_BUBBLES_PER_CHAPTER = 3;
export const MIN_BUBBLE_GAP_MS = 3 * 60_000;
/** 连续这么多个气泡被关闭（或自动收起后没找回），本次打开期间降一档 */
export const DISMISS_STREAK_TO_DOWNGRADE = 3;

export interface FrequencyState {
  /** 每章（按章的第一个 docIndex）已出现的气泡数 */
  perChapter: Record<number, number>;
  lastShownAt: number;
  dismissStreak: number;
}

export const initialFrequency = (): FrequencyState => ({ perChapter: {}, lastShownAt: 0, dismissStreak: 0 });

export const canShowBubble = (state: FrequencyState, chapterKey: number, now: number) =>
  (state.perChapter[chapterKey] || 0) < MAX_BUBBLES_PER_CHAPTER &&
  (state.lastShownAt === 0 || now - state.lastShownAt >= MIN_BUBBLE_GAP_MS);

export const recordShown = (state: FrequencyState, chapterKey: number, now: number): FrequencyState => ({
  ...state,
  perChapter: { ...state.perChapter, [chapterKey]: (state.perChapter[chapterKey] || 0) + 1 },
  lastShownAt: now,
});

/** 记录读者对气泡的反应；返回新状态与是否应当降档（降档后计数清零） */
export const recordOutcome = (
  state: FrequencyState,
  outcome: "engaged" | "dismissed"
): { state: FrequencyState; downgrade: boolean } => {
  if (outcome === "engaged") return { state: { ...state, dismissStreak: 0 }, downgrade: false };
  const streak = state.dismissStreak + 1;
  if (streak >= DISMISS_STREAK_TO_DOWNGRADE) return { state: { ...state, dismissStreak: 0 }, downgrade: true };
  return { state: { ...state, dismissStreak: streak }, downgrade: false };
};

// ---- 每日预算 ----

/** 通用接口拿不到花费，按页伴读一次按此估算（设计 §8：每次 < $0.005） */
export const ESTIMATED_PAGE_BRIEF_USD = 0.005;
export const DEFAULT_DAILY_BUDGET_USD = 0.2;

export interface SpendRecord {
  day: string;
  usd: number;
}

/** 本地日期（YYYY-MM-DD），预算按自然日重置 */
export const dayKey = (now: number) => {
  const d = new Date(now);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

export const spentOn = (record: SpendRecord | null, day: string) => (record?.day === day ? record.usd : 0);

export const addSpend = (record: SpendRecord | null, day: string, usd: number): SpendRecord => ({
  day,
  usd: spentOn(record, day) + Math.max(0, usd),
});

export const parseBudget = (value: string | null | undefined) => {
  const n = parseFloat(value || "");
  return Number.isFinite(n) && n >= 0 ? n : DEFAULT_DAILY_BUDGET_USD;
};

// ---- 气泡内容 ----

export type BubbleKind = "dwell" | "skim" | "slowDown" | "callback";

/**
 * 「拆开看看」要解释的文字：本页难点 > 核心观点 > 本页最长的一段（截到 400 字）。
 * 交给「没看懂」分层解释。
 */
export const explainTargetOf = (brief: Pick<PageBrief, "marks">, paragraphs: string[]) => {
  const pick = (kind: string) => brief.marks.find((m) => m.kind === kind && m.quote);
  const mark = pick("hard") || pick("idea");
  if (mark) return mark.quote;
  const longest = [...paragraphs].sort((a, b) => b.length - a.length)[0] || "";
  return longest.slice(0, 400);
};

/** 快翻时的提示：可略读的页提示略读；有核心观点的页提示放慢；都不是则不打扰 */
export const fastForwardKind = (brief: Pick<PageBrief, "skimmable" | "marks">): BubbleKind | null =>
  brief.skimmable ? "skim" : brief.marks.some((m) => m.kind === "idea") ? "slowDown" : null;

const MAX_CALLBACK_CONCEPTS = 2;

/**
 * 回翻时读者可能在找的前文概念：出现在回翻前那一页上、且首次出现在更早章节的导读概念。
 * 读者已经翻回到概念所在章节时不再提示（已经找到了）。
 */
export const conceptsOnPage = <T extends Pick<GuideConcept, "term" | "firstDocIndex">>(
  concepts: T[],
  pageText: string,
  chapterStart: number,
  currentChapterStart: number
): T[] => {
  const text = normalizeForMatch(pageText);
  if (!text) return [];
  return concepts
    .filter((c) => c.firstDocIndex >= 0 && c.firstDocIndex < chapterStart)
    .filter((c) => c.firstDocIndex !== currentChapterStart)
    .filter((c) => {
      const term = normalizeForMatch(c.term);
      // 英文短词（use、law）在任何页上都可能出现，没有区分度
      const minChars = /^[a-z0-9]+$/.test(term) ? 4 : 2;
      return term.length >= minChars && text.includes(term);
    })
    .slice(0, MAX_CALLBACK_CONCEPTS);
};
