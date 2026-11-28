// AI 伴读 v2 阶段 B：「没看懂」分层解释（F5）的纯逻辑。无 DOM / 无 IPC，便于单测。
// 读者选中一段话后逐层展开，懂了随时停：换个说法 → 举个例子 → 拆成推理步骤 → 回到前文找依据。
// 每层是同一会话的下一轮，复用全书问答的上下文（当前章 + 全书检索）与出处核对。
import type { ChatTurn, QaSource } from "./bookQa";
import { DEFAULT_PROMPTS } from "./prompts";

export type ExplainLayer = "rephrase" | "example" | "steps" | "context";
export const EXPLAIN_LAYERS: ExplainLayer[] = [
  "rephrase",
  "example",
  "steps",
  "context",
];

/** 各层的具体要求（固定在代码里，与可编辑的 explainLayers 基础提示词拼接） */
const LAYER_TASKS: Record<ExplainLayer, string> = {
  rephrase:
    "第 1 层「换个说法」：用最通俗的话把选中的内容重新说一遍，不用术语或先解释术语；2–4 句话。不要举例，不要展开推理。",
  example:
    "第 2 层「举个例子」：给出一个具体、贴近日常的例子，说明选中的内容在例子里是怎么体现的。书中有现成的例子时优先用书中的。",
  steps:
    "第 3 层「拆成推理步骤」：把作者得出这个说法的推理拆成编号步骤（通常 3–6 步），每步一句话；指出原文中省略、跳过或默认的那一步。",
  context:
    "第 4 层「回到前文」：找出理解这段话所依赖的前文定义、概念或论证，说明它们分别在哪里、讲了什么、与这段话的关系。必须引用原文并在出处块中列出；全书检索片段里找不到依据时直接说明。",
};

/**
 * E3：本章读者反映的难点与常见误读，附在每层提问后作为线索——
 * 读者卡住的地方常常也是别人卡住的地方；常见误读要在解释中主动澄清。
 */
export const explainPeerLine = (
  difficulties: string[],
  misreadings: string[]
) =>
  [
    difficulties.length
      ? "豆瓣读者反映本章难懂的地方：" + difficulties.join("；")
      : "",
    misreadings.length
      ? "读者常见的误读（如与选中内容相关，请主动澄清书中实际的意思）：" +
        misreadings.join("；")
      : "",
  ]
    .filter(Boolean)
    .join("\n");

/** 某一层的提问（作为全书问答的 question） */
export const explainQuestion = (
  layer: ExplainLayer,
  base: string = DEFAULT_PROMPTS.explainLayers,
  peerLine = ""
) =>
  [
    base.trim(),
    "",
    LAYER_TASKS[layer],
    "前面几层已经讲过的内容不要重复。",
    ...(peerLine ? [peerLine] : []),
  ].join("\n");

export interface ExplainResult {
  layer: ExplainLayer;
  content: string;
  sources: QaSource[];
  usage: string;
}

/**
 * 把已完成的层整理成对话历史，让下一层知道前面讲过什么（避免重复）。
 * 只保留每层的标题与正文，不带出处。
 */
export const explainHistory = (
  done: ExplainResult[],
  layerTitle: (layer: ExplainLayer) => string
): ChatTurn[] =>
  done.flatMap((r) => [
    { role: "user" as const, content: layerTitle(r.layer) },
    { role: "assistant" as const, content: r.content },
  ]);

/** 下一层；已全部完成时为 null */
export const nextLayer = (done: ExplainResult[]): ExplainLayer | null =>
  EXPLAIN_LAYERS[done.length] ?? null;
