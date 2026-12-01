// AI 伴读 v3 P：主动伴读的设置、每日预算与读者活动标记（渲染进程）。
// 主动触发的 AI 调用（按页伴读）计入每日预算；达到上限后只用缓存，不再新调用。
// 设计见 docs/ai-reading/proactive-companion-design.md §5.4、§7.4。
import { ConfigService } from "../../assets/lib/kookit-extra-browser.min";
import type { BookIndex } from "./indexText";
import type { PageBrief } from "./pageBrief";
import { PageInput, findPageBrief, generatePageBrief } from "./pageBriefService";
import {
  ESTIMATED_PAGE_BRIEF_USD,
  SpendRecord,
  addSpend,
  dayKey,
  parseBudget,
  spentOn,
} from "./proactiveRules";

/** 设置项：主动伴读档位（off / quiet / normal / active；未设置时按书籍类型决定） */
export const PROACTIVE_LEVEL_KEY = "aiProactiveLevel";
/** 设置项：主动触发的 AI 调用每日花费上限（美元） */
export const PROACTIVE_BUDGET_KEY = "aiProactiveDailyBudget";
const SPEND_KEY = "aiProactiveSpend";

const loadSpend = (): SpendRecord | null => {
  try {
    const data = JSON.parse(ConfigService.getReaderConfig(SPEND_KEY) || "null");
    return data && typeof data.day === "string" && typeof data.usd === "number" ? data : null;
  } catch (e) {
    return null;
  }
};

export const getProactiveBudget = () => parseBudget(ConfigService.getReaderConfig(PROACTIVE_BUDGET_KEY));

export const getTodaySpend = (now = Date.now()) => spentOn(loadSpend(), dayKey(now));

const isOverBudget = () => getTodaySpend() + ESTIMATED_PAGE_BRIEF_USD > getProactiveBudget() + 1e-9;

/**
 * 主动层取一页的伴读：有缓存直接用；否则在预算内生成一次（按估算计入今日花费），
 * 超出预算时返回 null。
 */
export const pageBriefWithinBudget = async (params: {
  bookTitle: string;
  index: BookIndex;
  page: PageInput;
}): Promise<PageBrief | null> => {
  const cached = findPageBrief(params.index.bookKey, params.page);
  if (cached) return cached;
  if (isOverBudget()) return null;
  ConfigService.setReaderConfig(
    SPEND_KEY,
    JSON.stringify(addSpend(loadSpend(), dayKey(Date.now()), ESTIMATED_PAGE_BRIEF_USD))
  );
  return generatePageBrief(params);
};

// ---- 读者活动（判断是否离开，停留计时用） ----
// 由阅读器现有的节流 mousemove handler 调用，不另挂监听器。

let lastActivityAt = Date.now();

export const markReaderActivity = () => {
  lastActivityAt = Date.now();
};

export const getLastActivityAt = () => lastActivityAt;
