// AI 伴读 v3 P：阅读信号（纯逻辑，无 DOM / 无 IPC，便于单测）。
// 输入翻页事件序列与本页的有效停留时间，输出「停留过久 / 快速翻页 / 回翻」。
// 只在渲染进程内存中计算，不落盘、不上传。设计见 docs/ai-reading/proactive-companion-design.md §5.1。

/** 阅读位置：文档下标 + 引擎给出的页码（同一文档内递增） */
export interface PagePos {
  docIndex: number;
  page: number;
}

export interface PageTurn {
  at: number;
  pos: PagePos;
}

export const comparePos = (a: PagePos, b: PagePos) =>
  a.docIndex !== b.docIndex ? a.docIndex - b.docIndex : a.page - b.page;

// ---- 停留 ----

/** 这么久没有任何操作（鼠标、翻页）视为离开，暂停计时 */
export const IDLE_AFTER_MS = 3 * 60_000;
/** 两次计时之间最多计入的时长：休眠、卡顿后不一次性累加 */
const MAX_TICK_MS = 10_000;
/** 停留短于此的页不计入中位数（快速翻过的页） */
const MIN_DWELL_SAMPLE_MS = 3_000;
const DWELL_HISTORY_SIZE = 20;
/** 样本少于此数时还不了解读者的速度，用下限的 2 倍 */
const MIN_DWELL_SAMPLES = 5;

/** 累加本页的有效停留时间；空闲 / 失焦时不累加 */
export const accrueDwell = (activeMs: number, lastTick: number, now: number, isIdle: boolean) =>
  isIdle ? activeMs : activeMs + Math.max(0, Math.min(now - lastTick, MAX_TICK_MS));

export const pushDwell = (history: number[], ms: number) =>
  ms < MIN_DWELL_SAMPLE_MS ? history : [...history, ms].slice(-DWELL_HISTORY_SIZE);

export const median = (xs: number[]) => {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

export type SignalLevel = "normal" | "active";

const DWELL_RULES: Record<SignalLevel, { factor: number; minMs: number }> = {
  normal: { factor: 2.5, minMs: 45_000 },
  active: { factor: 1.8, minMs: 30_000 },
};

/** 停留过久的阈值：本书近 20 页停留中位数 × 系数，且不低于下限 */
export const dwellThreshold = (history: number[], level: SignalLevel) => {
  const rule = DWELL_RULES[level];
  if (history.length < MIN_DWELL_SAMPLES) return rule.minMs * 2;
  return Math.max(rule.minMs, median(history) * rule.factor);
};

// ---- 翻页 ----

const FAST_WINDOW_MS = 30_000;
const FAST_TURNS = 3;

/** 快速翻页：30 秒内连续向前翻 ≥ 3 页，其间没有往回翻 */
export const isFastForward = (turns: PageTurn[], now: number) => {
  let forward = 0;
  for (let i = turns.length - 1; i > 0; i--) {
    if (now - turns[i].at > FAST_WINDOW_MS) break;
    if (comparePos(turns[i].pos, turns[i - 1].pos) <= 0) return false;
    forward++;
  }
  return forward >= FAST_TURNS;
};

const BACK_WINDOW_MS = 5 * 60_000;
const BACK_PAGES = 2;

/**
 * 回翻：最近一次翻页回到了 5 分钟内到过的最远位置之前 ≥ 2 页，或跳回了之前的章节。
 * chapterOf 把文档映射到章（PDF 一页一个文档，同章内跨文档按文档数算页数）。
 * 返回回翻前到过的最远位置（读者是从那里回来找东西的）；不是回翻时为 null。
 */
export const detectBackFlip = (
  turns: PageTurn[],
  chapterOf: (docIndex: number) => number
): PagePos | null => {
  if (turns.length < 2) return null;
  const last = turns[turns.length - 1];
  let farthest: PagePos | null = null;
  for (let i = turns.length - 2; i >= 0; i--) {
    if (last.at - turns[i].at > BACK_WINDOW_MS) break;
    if (!farthest || comparePos(turns[i].pos, farthest) > 0) farthest = turns[i].pos;
  }
  if (!farthest || comparePos(last.pos, farthest) >= 0) return null;
  if (chapterOf(last.pos.docIndex) < chapterOf(farthest.docIndex)) return farthest;
  const pages =
    farthest.docIndex !== last.pos.docIndex
      ? farthest.docIndex - last.pos.docIndex
      : farthest.page - last.pos.page;
  return pages >= BACK_PAGES ? farthest : null;
};
