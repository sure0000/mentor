// AI 伴读 v3 I-B：本章论证树的纯逻辑（无 DOM / 无 IPC，便于单测）。
// 主张 → 理由 → 证据，节点可点击跳到原文。两个来源：
// - 原文模式：由章节标注的段落角色（roles）在本地组装，不调用 AI；
// - 知识模式：凭模型对本书的了解一次短调用生成，每个节点附原文短引，由程序在本章原文中核对，核对不到的节点不可点。
// 设计见 docs/ai-reading/proactive-companion-design.md §6 I3。
import { hashText, normalizeForMatch, verifyQuote } from "./chapterPoints";
import type { ParaRole } from "./readingMarks";
import type { ProfileChapter } from "./bookProfile";

export const ARGUMENT_TREE_VERSION = 1;

export type ArgNodeKind = "claim" | "reason" | "evidence";
export const ARG_NODE_KINDS: ArgNodeKind[] = ["claim", "reason", "evidence"];

export interface ArgNode {
  kind: ArgNodeKind;
  /** 节点文字：知识模式是模型的概括；原文模式是该段开头 */
  text: string;
  /** 原文短引（可跳转）；核对不到为空 */
  quote: string;
  children: ArgNode[];
}

export interface ArgumentTree {
  version: number;
  docIndex: number;
  source: "knowledge" | "text";
  /** 本章总主张，一句话；原文模式取章节标注的 overview */
  thesis: string;
  nodes: ArgNode[];
  /** 生成时本章文字的指纹，索引重建后失效 */
  textHash: string;
  createdAt: number;
}

/** 各层的数量上限：一屏能看完，不做全书知识地图 */
const MAX_CLAIMS = 6;
const MAX_CHILDREN = 4;
const NODE_TEXT_CHARS = 80;

const clip = (s: string, n = NODE_TEXT_CHARS) => {
  const t = (s || "").replace(/\s+/g, " ").trim();
  return t.length > n ? t.slice(0, n) + "…" : t;
};

export const chapterTextHash = (text: string) => hashText(normalizeForMatch(text || ""));

// ---------- 原文模式：由段落角色组装 ----------

/**
 * 按段落顺序组装：每个主张段开一个节点；之后的理由段挂在当前主张下；
 * 证据段挂在最近的理由下（没有理由时直接挂在主张下）；铺垫段忽略。
 * 第一个主张之前的理由 / 证据没有归属，丢弃。
 */
export const treeFromRoles = (params: {
  docIndex: number;
  overview: string;
  roles: (ParaRole | "")[] | undefined;
  paragraphs: string[];
  chapterText: string;
}): ArgumentTree | null => {
  const roles = params.roles || [];
  const nodes: ArgNode[] = [];
  let reason: ArgNode | null = null;
  roles.forEach((role, i) => {
    const p = params.paragraphs[i];
    if (!p || !role || role === "setup") return;
    const node: ArgNode = { kind: role, text: clip(p), quote: clip(p, 40).replace(/…$/, ""), children: [] };
    const claim = nodes[nodes.length - 1];
    if (role === "claim") {
      if (nodes.length < MAX_CLAIMS) nodes.push(node);
      reason = null;
    } else if (!claim) {
      return;
    } else if (role === "reason") {
      if (claim.children.length < MAX_CHILDREN) {
        claim.children.push(node);
        reason = node;
      }
    } else {
      const parent = reason && claim.children.includes(reason) ? reason : claim;
      if (parent.children.length < MAX_CHILDREN) parent.children.push(node);
    }
  });
  if (nodes.length === 0) return null;
  return {
    version: ARGUMENT_TREE_VERSION,
    docIndex: params.docIndex,
    source: "text",
    thesis: params.overview,
    nodes,
    textHash: chapterTextHash(params.chapterText),
    createdAt: Date.now(),
  };
};

// ---------- 知识模式：一次短调用 ----------

const NODE_SCHEMA = (kind: ArgNodeKind, children?: object) => ({
  type: "object",
  additionalProperties: false,
  required: children ? ["text", "quote", "children"] : ["text", "quote"],
  properties: {
    text: {
      type: "string",
      description:
        kind === "claim"
          ? "一个分论点 / 主张，一句话"
          : kind === "reason"
            ? "支撑上级主张的理由或推理，一句话"
            : "支撑上级理由的证据、例子或案例，一句话",
    },
    quote: {
      type: "string",
      description: "本章原文中对应这一点的一句短引（10–40 字，逐字，保持原文语言）；记不准就留空，不要编造",
    },
    ...(children ? { children } : {}),
  },
});

export const ARGUMENT_TREE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["thesis", "claims"],
  properties: {
    thesis: { type: "string", description: "本章的总主张，一句话" },
    claims: {
      type: "array",
      maxItems: MAX_CLAIMS,
      description: "按本章展开的顺序列出 2–6 个分论点",
      items: NODE_SCHEMA("claim", {
        type: "array",
        maxItems: MAX_CHILDREN,
        description: "该分论点的理由，0–4 条",
        items: NODE_SCHEMA("reason", {
          type: "array",
          maxItems: MAX_CHILDREN,
          description: "该理由的证据或例子，0–4 条",
          items: NODE_SCHEMA("evidence"),
        }),
      }),
    },
  },
} as const;

/** 本章开头发给模型的字数：把模型记忆对齐到本书这一章 */
const CHAPTER_HEAD_CHARS = 300;

export const buildArgumentTreePrompt = (params: {
  bookTitle: string;
  chapterTitle: string;
  mainline: string;
  chapter: ProfileChapter | null;
  chapterHead: string;
  languageLine: string;
}) => {
  const c = params.chapter;
  return [
    `书名：《${params.bookTitle}》`,
    params.mainline ? `全书主线：${params.mainline}` : "",
    `本章：${params.chapterTitle}`,
    c?.question ? `本章要回答：${c.question}` : "",
    c?.ideas.length ? `本章核心观点：${c.ideas.join("；")}` : "",
    "本章开头（用于确认是哪一章）：",
    "<head>",
    clip(params.chapterHead, CHAPTER_HEAD_CHARS),
    "</head>",
    "",
    "请凭你对这本书的了解，画出本章的论证结构：thesis（总主张）→ claims（分论点）→ children（理由）→ children（证据 / 例子）。",
    params.languageLine,
  ]
    .filter(Boolean)
    .join("\n");
};

const s = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const list = (v: unknown) => (Array.isArray(v) ? v : []);

/**
 * 整理模型输出：去掉空节点，按层截断数量；短引在本章原文中核对，核对不到的清空（节点保留但不可跳转）。
 */
export const toArgumentTree = (
  raw: unknown,
  ctx: { docIndex: number; chapterText: string }
): ArgumentTree => {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const source = normalizeForMatch(ctx.chapterText);
  const KINDS: ArgNodeKind[] = ["claim", "reason", "evidence"];
  const build = (items: unknown, depth: number): ArgNode[] =>
    list(items)
      .map((item) => (item && typeof item === "object" ? item : {}) as Record<string, unknown>)
      .map((o) => {
        const quote = s(o.quote);
        return {
          kind: KINDS[depth],
          text: clip(s(o.text)),
          quote: quote && verifyQuote(quote, source) ? quote : "",
          children: depth < KINDS.length - 1 ? build(o.children, depth + 1) : [],
        };
      })
      .filter((n) => n.text)
      .slice(0, depth === 0 ? MAX_CLAIMS : MAX_CHILDREN);
  const nodes = build(r.claims, 0);
  if (nodes.length === 0) throw new Error("empty-tree");
  return {
    version: ARGUMENT_TREE_VERSION,
    docIndex: ctx.docIndex,
    source: "knowledge",
    thesis: clip(s(r.thesis), 160),
    nodes,
    textHash: chapterTextHash(ctx.chapterText),
    createdAt: Date.now(),
  };
};

export const isArgumentTreeValid = (v: unknown, docIndex: number, chapterText: string): v is ArgumentTree => {
  const o = (v && typeof v === "object" ? v : {}) as Partial<ArgumentTree>;
  return (
    o.version === ARGUMENT_TREE_VERSION &&
    o.docIndex === docIndex &&
    Array.isArray(o.nodes) &&
    o.textHash === chapterTextHash(chapterText)
  );
};

/** 各层节点数与已定位数（界面提示用） */
export const countNodes = (nodes: ArgNode[]) => {
  let total = 0;
  let located = 0;
  const walk = (ns: ArgNode[]) =>
    ns.forEach((n) => {
      total++;
      if (n.quote) located++;
      walk(n.children);
    });
  walk(nodes);
  return { total, located };
};
