// AI 伴读 v2 阶段 D：回顾卡（F10）与个人读书笔记（F11）的纯逻辑。无 DOM / 无 IPC，便于单测。
// 设计见 docs/ai-reading/deep-reading-design.md §3.4。
import type { BookGuide } from "./bookGuide";
import type { ChapterPoints } from "./chapterPoints";
import type { ChapterMarks } from "./readingMarks";
import type { ReadingGoals } from "./readingGoals";
import type { ChapterReflection, GoalStatus } from "./chapterReflection";
import type { PeerSummary } from "./peerSummary";

// ---------- F10 回顾卡 ----------

/** 上次读这本书的记录（打开 / 翻页时更新） */
export interface ReadingVisit {
  bookKey: string;
  /** 上次阅读的时间（ms） */
  lastAt: number;
  /** 上次读到的章节（docIndex）与标题 */
  docIndex: number;
  chapterTitle: string;
}

/** 距离上次阅读超过这么久才显示回顾卡 */
export const RECAP_AFTER_MS = 3 * 24 * 3600 * 1000;

export interface ResumeCard {
  daysAway: number;
  chapterTitle: string;
  docIndex: number;
  /** 上次所在章节要回答的问题（本章要点或导读一句话） */
  chapterQuestion: string;
  /** 上次章节读者自己写的复述 */
  lastRecap: string;
  /** 截至上次位置出现过的核心概念（最多 5 个） */
  concepts: { term: string; explanation: string }[];
  /** 还没有被回答的引导问题 */
  openQuestions: string[];
}

const MAX_CONCEPTS = 5;

/**
 * 组装回顾卡。距离上次阅读不足 RECAP_AFTER_MS、或没有任何可回顾内容时返回 null。
 * 只读已有缓存，不调用 AI。
 */
export const buildResumeCard = (params: {
  visit: ReadingVisit | null;
  now: number;
  guide: BookGuide | null;
  points: ChapterPoints | null;
  reflection: ChapterReflection | null;
  goalStatus: GoalStatus[];
}): ResumeCard | null => {
  const { visit, now, guide } = params;
  if (!visit || now - visit.lastAt < RECAP_AFTER_MS) return null;
  const entry = guide?.chapters.find((c) => c.docIndex === visit.docIndex);
  const chapterQuestion = params.points?.question || entry?.summary || "";
  const concepts = (guide?.concepts || [])
    .filter((c) => c.firstDocIndex >= 0 && c.firstDocIndex <= visit.docIndex)
    .slice(0, MAX_CONCEPTS)
    .map((c) => ({ term: c.term, explanation: c.explanation }));
  const openQuestions = params.goalStatus
    .filter((g) => g.level !== "answered")
    .map((g) => g.question.text);
  const lastRecap = params.reflection?.summary || "";
  if (
    !chapterQuestion &&
    !concepts.length &&
    !openQuestions.length &&
    !lastRecap
  )
    return null;
  return {
    daysAway: Math.floor((now - visit.lastAt) / (24 * 3600 * 1000)),
    chapterTitle: visit.chapterTitle || entry?.title || "",
    docIndex: visit.docIndex,
    chapterQuestion,
    lastRecap,
    concepts,
    openQuestions,
  };
};

// ---------- F11 个人读书笔记（Markdown） ----------

export interface NotesChapter {
  docIndex: number;
  title: string;
  points: ChapterPoints | null;
  marks: ChapterMarks | null;
  reflection: ChapterReflection | null;
  /** 读者本章的划线与笔记 */
  highlights: { text: string; note: string }[];
}

const LEVEL_TEXT = {
  answered: "已回答",
  partial: "部分回答",
  none: "未涉及",
} as const;

const quote = (text: string) =>
  text
    .split(/\n+/)
    .map((l) => "> " + l.trim())
    .join("\n");

/** 只包含读者真正读过或做过的章节：有划线、有复述、或有伴读 */
const hasContent = (c: NotesChapter) =>
  c.highlights.length > 0 || !!c.reflection || !!c.marks || !!c.points;

/**
 * 生成个人读书笔记（Markdown）。纯本地拼装，不调用 AI：
 * 读者自己的内容（目标、复述、划线）在前，AI 伴读内容作为参考附后，并明确标注来源。
 */
export const buildReadingNotesMarkdown = (params: {
  bookTitle: string;
  author: string;
  exportedAt: Date;
  guide: BookGuide | null;
  goals: ReadingGoals | null;
  goalStatus: GoalStatus[];
  chapters: NotesChapter[];
  peers: PeerSummary | null;
}): string => {
  const { guide, goals } = params;
  const out: string[] = [];
  out.push(`# 《${params.bookTitle}》读书笔记`);
  const meta = [
    params.author,
    `导出于 ${params.exportedAt.toISOString().slice(0, 10)}`,
  ].filter(Boolean);
  out.push("", meta.join(" · "));

  if (goals) {
    out.push("", "## 我的阅读目标");
    if (goals.userQuestion) out.push("", quote(goals.userQuestion));
    out.push("", "### 引导问题");
    params.goalStatus.forEach((g, i) => {
      out.push("", `${i + 1}. ${g.question.text}（${LEVEL_TEXT[g.level]}）`);
      g.answers.forEach((a) =>
        out.push(`   - 《${a.chapterTitle}》：${a.note}`)
      );
    });
  }

  if (guide?.mainline)
    out.push("", "## 全书主线（AI 导读）", "", guide.mainline);

  const chapters = params.chapters
    .filter(hasContent)
    .sort((a, b) => a.docIndex - b.docIndex);
  if (chapters.length) out.push("", "## 各章笔记");
  for (const c of chapters) {
    out.push("", `### ${c.title}`);
    if (c.reflection) {
      out.push("", "**我的复述**", "", quote(c.reflection.summary));
      const fb: string[] = [];
      c.reflection.missed.forEach((m) => fb.push(`- 遗漏：${m.text}`));
      c.reflection.misread.forEach((m) => fb.push(`- 值得再看：${m.text}`));
      if (fb.length) out.push("", "**复述反馈（AI）**", "", ...fb);
    }
    if (c.highlights.length) {
      out.push("", "**我的划线**", "");
      c.highlights.forEach((h) => {
        out.push(quote(h.text));
        if (h.note.trim()) out.push("", `  笔记：${h.note.trim()}`);
        out.push("");
      });
      out.pop();
    }
    const overview = c.marks?.overview || c.points?.question || "";
    const ideas = (c.marks?.annotations || []).filter(
      (a) => a.kind === "idea" && a.verified
    );
    const points = c.points?.points || [];
    if (overview || ideas.length || points.length) {
      out.push("", "**本章要点（AI 伴读）**", "");
      if (overview) out.push(`- 核心主张：${overview}`);
      points.forEach((p) => out.push(`- ${p.point}`));
      ideas.forEach((a) => out.push(`- 「${a.quote}」——${a.footnote}`));
    }
  }

  if (guide?.concepts.length) {
    out.push("", "## 核心概念（AI 导读）", "");
    guide.concepts.forEach((c) =>
      out.push(`- **${c.term}**：${c.explanation}`)
    );
  }

  if (params.peers?.overall) {
    out.push(
      "",
      "## 其他读者怎么看（豆瓣，AI 归纳）",
      "",
      params.peers.overall
    );
    params.peers.gains
      .slice(0, 3)
      .forEach((p) => out.push(`- 共识：${p.point}`));
    params.peers.controversies
      .slice(0, 3)
      .forEach((p) => out.push(`- 争议：${p.point}`));
  }

  return out.join("\n").replace(/\n{3,}/g, "\n\n") + "\n";
};
