// AI 伴读 v2 阶段 E1：读者视角——豆瓣短评与书评的抓取与解析（渲染进程）。
// 只读取匿名可见的公开页面：短评前 100 条、书评前 40 篇（再往后豆瓣要求登录，遇 403 即停）。
// 解析函数纯逻辑，便于用真实页面片段单测；请求统一走 fetchWithPolicy（限速 1.2 s/次 + 熔断）。
import { DOUBAN_BOOK_HOST } from "./douban";
import { fetchWithPolicy } from "./http";

export interface PeerComment {
  id: string;
  text: string;
  /** 1–5 星；未评分为 0 */
  stars: number;
  /** 「有用」数 */
  votes: number;
}

export interface PeerReview {
  id: string;
  title: string;
  /** 列表页的摘要；抓取全文成功后为全文 */
  text: string;
  stars: number;
  votes: number;
}

/** 匿名可见的上限（2026-11-28 实测：短评 start≥100、书评 start≥40 返回 403） */
export const MAX_COMMENTS = 100;
export const MAX_REVIEWS = 40;
const COMMENTS_PAGE = 20;
const REVIEWS_PAGE = 20;
/** 取全文的书评篇数（按「有用」排序的前若干篇，其余用摘要） */
export const FULL_REVIEWS = 8;
/** 单篇书评全文的保留长度 */
const REVIEW_MAX_CHARS = 3000;

const clean = (text: string | null | undefined) =>
  (text || "").replace(/\s+/g, " ").trim();

const parseHtml = (html: string) =>
  new DOMParser().parseFromString(html, "text/html");

/** 「allstar40」→ 4 */
const parseStars = (className: string | null | undefined) => {
  const m = (className || "").match(/allstar(\d)0/);
  return m ? parseInt(m[1]) : 0;
};

const parseCount = (text: string | null | undefined) => {
  const m = clean(text).match(/\d+/);
  return m ? parseInt(m[0]) : 0;
};

export const parseDoubanComments = (html: string): PeerComment[] =>
  Array.from(parseHtml(html).querySelectorAll("li.comment-item"))
    .map((li) => ({
      id: li.getAttribute("data-cid") || "",
      text: clean(
        li.querySelector(".comment-content .short, .comment-content")
          ?.textContent
      ),
      stars: parseStars(li.querySelector(".user-stars")?.className),
      votes: parseCount(li.querySelector(".vote-count")?.textContent),
    }))
    .filter((c) => c.id && c.text);

export const parseDoubanReviews = (html: string): PeerReview[] =>
  Array.from(parseHtml(html).querySelectorAll(".review-item"))
    .map((el) => ({
      id: el.getAttribute("id") || "",
      title: clean(el.querySelector(".main-bd h2")?.textContent),
      text: clean(el.querySelector(".short-content")?.textContent)
        .replace(/\(\s*展开\s*\)$/, "")
        .trim(),
      stars: parseStars(el.querySelector(".main-title-rating")?.className),
      votes: parseCount(el.querySelector(".action-btn.up")?.textContent),
    }))
    .filter((r) => /^\d+$/.test(r.id) && (r.title || r.text));

/** `/j/review/{id}/full` 返回 { body: HTML }，取正文文本 */
export const parseReviewFull = (json: unknown): string => {
  const body =
    (json && typeof json === "object"
      ? (json as { body?: unknown }).body
      : "") || "";
  if (typeof body !== "string") return "";
  const doc = parseHtml(body);
  const content = doc.querySelector(".review-content") || doc.body;
  content.querySelectorAll("script, style").forEach((el) => el.remove());
  return clean(content.textContent).slice(0, REVIEW_MAX_CHARS);
};

export class PeerAccessLimitedError extends Error {
  constructor() {
    super("peer-access-limited");
  }
}

const fetchPage = async (url: string, signal?: AbortSignal) => {
  const response = await fetchWithPolicy(
    url,
    { headers: { Accept: "text/html,application/xhtml+xml" } },
    { signal }
  );
  return response;
};

export interface PeerFetchProgress {
  phase: "comments" | "reviews" | "fulltext";
  done: number;
  total: number;
}

/**
 * 抓取一本书的短评与书评。第一页就被拒绝（403）时抛 PeerAccessLimitedError；
 * 后续页被拒绝视为到达匿名上限，正常返回已取到的部分。
 */
export const fetchDoubanPeers = async (
  subjectId: string,
  options: {
    signal?: AbortSignal;
    onProgress?: (p: PeerFetchProgress) => void;
  } = {}
): Promise<{ comments: PeerComment[]; reviews: PeerReview[] }> => {
  if (!/^\d+$/.test(subjectId)) throw new Error("invalid-subject");
  const base = `${DOUBAN_BOOK_HOST}/subject/${subjectId}`;
  const { signal, onProgress } = options;

  const comments: PeerComment[] = [];
  for (let start = 0; start < MAX_COMMENTS; start += COMMENTS_PAGE) {
    onProgress?.({ phase: "comments", done: start, total: MAX_COMMENTS });
    const res = await fetchPage(
      `${base}/comments/?start=${start}&limit=${COMMENTS_PAGE}&status=P&sort=score`,
      signal
    );
    if (!res.ok) {
      if (start === 0 && (res.status === 403 || res.status === 418))
        throw new PeerAccessLimitedError();
      if (start === 0) throw new Error(`HTTP ${res.status}`);
      break;
    }
    const page = parseDoubanComments(await res.text());
    comments.push(...page);
    // 豆瓣分页偶尔少一两条（被折叠的评论），只有空页才表示到底
    if (page.length === 0) break;
  }

  const reviews: PeerReview[] = [];
  for (let start = 0; start < MAX_REVIEWS; start += REVIEWS_PAGE) {
    onProgress?.({ phase: "reviews", done: start, total: MAX_REVIEWS });
    const res = await fetchPage(`${base}/reviews?start=${start}`, signal);
    if (!res.ok) break;
    const page = parseDoubanReviews(await res.text());
    reviews.push(...page);
    if (page.length === 0) break;
  }

  // 「有用」最多的几篇取全文；失败时保留摘要
  const top = [...reviews]
    .sort((a, b) => b.votes - a.votes)
    .slice(0, FULL_REVIEWS);
  for (let i = 0; i < top.length; i++) {
    onProgress?.({ phase: "fulltext", done: i, total: top.length });
    try {
      const res = await fetchWithPolicy(
        `${DOUBAN_BOOK_HOST}/j/review/${top[i].id}/full`,
        {},
        { signal, retries: 0 }
      );
      if (!res.ok) break;
      const full = parseReviewFull(await res.json());
      if (full) top[i].text = full;
    } catch (e) {
      if (signal?.aborted) throw e;
      break;
    }
  }
  return { comments, reviews };
};
