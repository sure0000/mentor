# AI 伴读 v2：深度阅读设计方案

> 版本 v0.1 ｜ 2026-11-28 ｜ 读者：实现型 Agent 与用户本人
> 前置文档：`AI伴读-需求.md`（v1 需求）、`docs/ai-reading/decisions.md`（已实现部分的决策记录）、`AGENTS.md`（架构与编码规范）

---

## 0. 一句话

**从「AI 告诉你重点」升级为「带着问题读、卡住时有人拆、读完能检验」，并参考真实读者在哪里收获、在哪里卡住。**

---

## 1. 背景

### 1.1 现状（v1 已实现）

| 能力 | 实现位置 |
| --- | --- |
| 全书索引（离屏 iframe 提取，JSON 缓存） | `src/utils/aiReading/bookIndex.ts`、`indexText.ts` |
| 全书导读：主线、每章一句话 + 核心/可略读、核心概念、阅读建议 | `bookGuide.ts` / `components/aiReading/bookOverview` |
| 本章要点：本章问题、要点、概念、与前文关系（带原文短引核对） | `chapterPoints.ts` |
| 章节标注：`idea`（核心观点）/ `term`（术语）+ 注脚，书页高亮 | `readingMarks.ts` / `readingMarksLayer` / `marksRenderer.ts` |
| 核心观点追问：辅助阅读 / 知识关联 / 拓展阅读 | `prompts.ts` 中 `companionAssist/Relate/Further` |
| 全书问答：关键词检索 + 当前章节，回答带出处、可跳转 | `bookQa.ts` / `retrieval.ts` / `bookQaService.ts` |
| 读完一章提示查看本章伴读 | `chapterEndPrompt` |

### 1.2 问题

v1 的能力都是 **AI 单向告诉读者重点**，读者处于被动接收状态。缺少三件事：

1. **读前没有目标**：不知道要从书里带走什么，无从「聚焦」。
2. **读中卡住时没有分层帮助**：只有预生成的注脚和自由提问；读者常说不清哪里不懂，且很多难点其实是「前文定义的概念忘了」。
3. **读后没有检验**：「以为懂了」和「真的懂了」之间没有反馈；章节要点只是再告诉一遍。

此外，AI 读过原文，但不知道这本书**被真实读者读成了什么样**：哪里普遍有收获、哪里普遍读不下去、哪里有争议。

### 1.3 约束（沿用 v1 需求的教训）

- 每个阶段都必须产出用户**能立刻在真书上用**的东西，试过再进下一阶段。
- AI 调用**按需、可缓存、可见花费**；不做「一口气全书生成后才能用」。
- AI 的论断**必须能回指原文**；定位不到的要标明。
- **不做**：刷题、打卡、学习进度统计、知识地图（v1 需求 §3.2）。本方案中的复述与检验均为可选、不打分。

---

## 2. 目标与非目标

### 2.1 目标

| # | 目标 | 衡量方式（用户试用时观察） |
| --- | --- | --- |
| G1 | 聚焦核心：读者知道每章该抓什么、哪些可以略过 | 读者是否按引导问题 / 精读模式调整阅读节奏 |
| G2 | 理解难点：卡住时能逐层拆解，并找回前文依赖 | 「没看懂」的使用次数与停在第几层 |
| G3 | 检验理解：读完能发现自己的遗漏和误解 | 章末复述的使用率、反馈被认为「有用」的比例 |
| G4 | 引入他人视角：真实读者的收获、难点、争议、摘录 | 读者视角卡片 / 读者摘录的查看率 |

### 2.2 非目标

- 不做社交功能（发布、评论、关注），只**读取**公开的他人反馈。
- 不做登录豆瓣 / 绕过访问限制；匿名拿不到的数据就不拿。
- 不做向量库（沿用 v1 关键词检索，不够再议）。
- 不改 `kookit*.min.*` 闭源引擎。

---

## 3. 整体设计：读前 → 读中 → 读后 → 复盘

```
读前                   读中                              读后                 复盘
┌───────────┐  ┌──────────────────────────────┐  ┌───────────────┐  ┌──────────────┐
│ 阅读目标   │  │ 精读模式（段落角色，淡化枝叶）│  │ 章末复述反馈   │  │ 回顾卡        │
│ 引导问题   │→ │ 难点标注 hard                 │→ │ 引导问题进度   │→ │ 个人读书笔记  │
│ 章节预读卡 │  │ 「没看懂」分层解释 + 前文回溯 │  │ 高亮对比       │  │              │
└───────────┘  └──────────────────────────────┘  └───────────────┘  └──────────────┘
        ▲                       ▲                        ▲
        └──────────── 他人视角：读者视角摘要 / 读者摘录 / 常见误读与争议 ────────────┘
```

### 3.1 读前：明确目标，聚焦核心

#### F1 阅读目标与引导问题

- 开读时（或在伴读面板中）选择阅读目的：**快速了解 / 深入掌握 / 解决具体问题**，可附一句自己的问题。
- AI 基于已有全书导读（`guide.json`）+ 用户目标，生成 3–5 个**引导问题**，每个问题关联若干章节（`docIndex`）。
- 导读中的 `core / skim` 按目标重新评估：例如「快速了解」时把案例章节标为可略读。
- 无全书导读时，先提示生成导读（复用现有花费预估确认框）。

#### F2 章节预读卡

进入新章节时在书页角落轻提示（可关闭）：

- 本章要回答的问题：复用 `chapterPoints.question`。
- 读本章需要先懂的前文概念：复用 `guide.concepts[].firstDocIndex`，点击跳回首次出现处。
- 与当前引导问题的关联：「本章与问题 2 相关」。

**几乎不新增 AI 调用**，只用已有缓存。

### 3.2 读中：分清主干与枝叶，拆解难点

#### F3 段落角色与精读模式

- 为每段标注角色：`claim`（主张）/ `reason`（理由）/ `evidence`（证据、例子）/ `setup`（铺垫、过渡）。
- 开启「精读模式」后，`evidence` / `setup` 段落淡化显示，主干一目了然；悬停恢复。
- **不新增调用**：扩展 `readingMarks` 的 Schema，在同一次调用中返回 `roles: { para, role }[]`。

#### F4 难点标注 `hard`

- 在 `term / idea` 之外新增第三类 `AnnotationKind = "hard"`：推理密集、反直觉、或依赖前文定义的段落。
- 每个难点附一份预生成的「拆解」（footnote），以及它依赖的前文概念列表。
- 他人反馈中的「常见难点」（见 §3.5）作为提示词输入，提高标注准确度。

#### F5 「没看懂」分层解释

选中文字 → 「没看懂」，逐层展开，读者懂了随时停：

| 层 | 内容 | 实现 |
| --- | --- | --- |
| 1 | 换个说法 | 流式回答 |
| 2 | 举一个例子 | 流式回答 |
| 3 | 拆成推理步骤 | 流式回答 |
| 4 | 回溯前文：相关概念在书中的定义处 | `retrieval` 检索 + 原文短引核对，可跳转 |
| 5（可选） | 其他读者怎么理解 / 常见误读 | 来自 §3.5 的缓存，无额外调用 |

- 每层是同一会话的下一轮，复用 `bookQaService` 的流式与出处核对（`<sources>` 块）。
- 书外补充继续使用 `[[补充]]` 标记区分。

#### F6 概念演变

点击术语时，除注脚外显示「该概念在各章的用法」：从各章 `chapterPoints.concepts` 与 `marks` 中汇总同名术语，无额外调用；需要深入时再发起一次问答。

### 3.3 读后：复述与检验

#### F7 章末复述（费曼法）

- 在 `chapterEndPrompt` 之后可选弹出：「用一两句话说说本章讲了什么」。
- AI 将复述与本章核心论点（`marks.overview` + `idea` 标注）对比，指出**遗漏、误解、说对的部分**，附原文出处。
- 可选对照「其他读者的收获」（§3.5）。
- **不打分、不打卡**，可在设置中关闭。

#### F8 引导问题进度

每章读完（或生成本章伴读后），判断本章对各引导问题的回答程度：`none / partial / answered`，附一句说明与出处。可合并进 F7 的调用；用户未做复述时，作为 `readingMarks` 生成的附带输出。

#### F9 高亮对比

对比用户自己的高亮（`notes.db`，经 `database-command` IPC 读取）与 AI 的 `idea` 标注、读者热门摘录：

- 「本章还有一个核心观点你没有标：……」
- 「你标的这句也有 N 位读者摘录过」

纯本地计算，无 AI 调用。

### 3.4 复盘

#### F10 回顾卡

间隔 ≥ 3 天重新打开一本书时显示：上次读到的位置与章节问题、至今的核心概念、未解答的引导问题、上次复述的要点。纯本地拼装。

#### F11 个人读书笔记

读完（或任意时刻）一键生成：引导问题与答案、各章复述与反馈、用户高亮、关键概念，均带出处，可导出 Markdown。一次 AI 调用（汇总），可预估花费。

### 3.5 他人视角

#### F12 读者视角摘要（E1）

- 用户点击后抓取豆瓣短评（前 100 条）与长书评（前 40 篇，含全文）。
- AI 归纳为四类，每条附 1–2 条代表性原评论：
  - **共识收获**：读者普遍认为最有价值的观点 / 章节
  - **常见难点**：「读不下去」「看不懂」的地方
  - **主要争议**：论证薄弱、观点过时、翻译问题
  - **常见误读**
- 显示在导读页的「读者怎么看」卡片；难点和误读分别作为 F4、F5 的输入。

#### F13 读者摘录上书页（E2）

- 抓取豆瓣原文摘录 `/blockquotes` 与读书笔记 `/annotation`。
- 与本书原文比对（逐字 + 近似，见 §5），定位成功的在书页上轻量标注：「N 位读者摘录过」；未定位的只放在面板。
- 与用户高亮联动（F9）。

#### F14 融入理解环节（E3）

- 常见误读 → F5 第 5 层
- 主要争议 → 核心观点追问中新增「读者争议」
- 共识收获 → F7 复述对照

#### 他人视角的原则

1. **与书中内容严格区分**：单独样式与「读者观点」标识，不与原文、AI 解释混写。
2. **能对应到原文才上书页**；对不上的只在面板。
3. **先归纳，不堆原始评论**。
4. **可关闭，默认读后再看**；可设置「读完本章再显示他人观点」，小说类注意剧透。
5. **用户触发、只存本地、低频请求**：沿用 `http.ts` 的豆瓣限速（1.2 s/次）与熔断；遇 403 停止翻页，不登录、不绕过。
6. **版本确认**：自动匹配的豆瓣条目需用户确认或手动选择。

---

## 4. 他人反馈可行性验证（2026-11-28）

### 4.1 豆瓣接口（匿名，curl + 浏览器 UA，间隔 2–3 s）

测试书：《思考，快与慢》（subject 10785583）。

| 数据 | 路径 | 结果 | 匿名上限 |
| --- | --- | --- | --- |
| 原文摘录 | `/subject/{id}/blockquotes?sort=score&start=N` | ✅ 200，每页 20 条，带「引自章节 / 页码」与点赞数 | start=200 仍正常 |
| 读书笔记 | `/subject/{id}/annotation?sort=rank&start=N` | ✅ 200，每页 10 条 | start=100 仍正常（共 2131） |
| 短评 | `/subject/{id}/comments/?start=N&limit=20&status=P&sort=score` | ✅ 前 100 条 | start=100 起 403「请登录」 |
| 长书评列表 | `/subject/{id}/reviews?start=N` | ✅ 前 40 条 | start=40 起 403 |
| 书评全文 | `/j/review/{rid}/full` | ✅ 返回 JSON（`body` 为 HTML） | — |

403 出现时详情页仍为 200，判断为**未登录的固定翻页上限**，而非限流。

### 4.2 Goodreads

本机网络无法连接 `www.goodreads.com`（与 google.com 相同，10 s 超时），未验证。可作为英文书的补充来源，需在可访问网络下另行验证（热门引语页 `/work/quotes/{id}`）。

### 4.3 摘录与原文的定位率

测试书：书库中《Frankenstein》（Gutenberg EPUB）；豆瓣英文版条目 1771381 / 1668631 / 1417860，各取前 100 条摘录。比对脚本：`/tmp/fbscripts/match.py`（临时，未入库）。

| 分类 | 条数 |
| --- | --- |
| 中文（译本摘录或感想） | 68 |
| 英文，精确命中 | 15 |
| 英文，近似命中（≥60% 的 6 词窗口命中） | 14 |
| 英文，未找到 | 2 |
| 过短跳过 | 1 |

**发现：**

1. 三个条目返回的摘录**完全相同**：豆瓣按作品聚合，不区分版本 / 译本。
2. **同语言定位率 29/31 ≈ 94%**，分布在 13 个章节，不集中在开头。
3. **跨语言是主要障碍**：中文用户读英文原版时，大部分摘录是中文译文，无法逐字对上；需 AI 映射，成本高。中文书预计无此问题（未实测）。
4. **人气信号弱**：该书摘录多为 1–2 赞，最高 12；文案用「读者摘录过」而非「很多人画线」。
5. 页码（「引自第1784页」）对电子书无意义，章节字段常被乱填；定位只能靠原文比对。
6. 摘录与笔记中混有无关内容（评论翻译、个人感想），需原文比对或 AI 过滤。

### 4.4 待验证

- [ ] 中文书（如《思考，快与慢》中译本）的定位率与人气信号 —— 决定 E2 的优先级。
- [ ] Goodreads 在可访问网络下的可用性。
- [ ] 在 Electron 渲染进程中通过 `fetchWithPolicy` 请求，是否与 curl 表现一致（Cookie / UA 差异）。

---

## 5. 技术设计

### 5.1 数据存储

沿用 `<数据目录>/ai-reading/<bookKey>/` 下的 JSON 文件（决策 D12），**不新增数据库表与 IPC 通道**。

| 文件 | 内容 | 所属功能 |
| --- | --- | --- |
| `goals.json`（新） | 阅读目的、用户问题、引导问题及各章进度 | F1、F8 |
| `marks/<docIndex>.json`（扩展） | 新增 `hard` 标注、`roles` 段落角色、`goalProgress` | F3、F4、F8 |
| `reflections/<docIndex>.json`（新） | 用户复述、AI 反馈、时间 | F7 |
| `explain/<hash>.json`（新，可选） | 「没看懂」各层结果缓存，键为选中文字指纹 | F5 |
| `peers/source.json`（新） | 用户确认的豆瓣条目 id、抓取时间 | F12、F13 |
| `peers/raw.json`（新） | 原始短评、书评、摘录、笔记（去除用户头像等无关字段） | F12、F13 |
| `peers/summary.json`（新） | 四类归纳结果 | F12、F14 |
| `peers/quotes.json`（新） | 摘录定位结果：`{ docIndex, para, quote, likes, verified }` | F13 |

### 5.2 类型与 Schema 变更

```ts
// readingMarks.ts
export type AnnotationKind = "term" | "idea" | "hard";
export type ParaRole = "claim" | "reason" | "evidence" | "setup";

export interface ChapterMarks {
  // ...现有字段
  roles?: { para: number; role: ParaRole }[];
  goalProgress?: { goalId: string; level: "none" | "partial" | "answered"; note: string; quote: string }[];
}
// READING_MARKS_VERSION: 2 → 3（旧缓存仍可读，缺字段时功能降级，提示可重新生成）
```

```ts
// goals.ts（新，纯逻辑）
export type ReadingPurpose = "overview" | "master" | "solve";
export interface GuidingQuestion { id: string; text: string; docIndexes: number[] }
export interface ReadingGoals {
  version: number;
  purpose: ReadingPurpose;
  userQuestion: string;
  questions: GuidingQuestion[];
  guideHash: string; // 生成时的导读指纹，导读变化后提示更新
  createdAt: number;
}
```

```ts
// peers.ts（新，纯逻辑：解析、归纳提示词、定位）
export interface PeerQuote { text: string; likes: number; chapterHint: string; source: "blockquote" | "annotation" }
export interface PeerSummary {
  gains: PeerPoint[]; difficulties: PeerPoint[]; controversies: PeerPoint[]; misreadings: PeerPoint[];
}
export interface PeerPoint { point: string; examples: string[]; docIndexes: number[] }
```

### 5.3 新增提示词（加入 `PromptKey`，设置中可编辑）

| key | 用途 | 输出格式 |
| --- | --- | --- |
| `readingGoals` | 生成引导问题 | JSON Schema（代码固定追加） |
| `explainLayers` | 「没看懂」各层（层号由代码注入） | 流式文本 + `<sources>` |
| `chapterReflection` | 复述反馈 + 引导问题进度 | JSON Schema |
| `peerSummary` | 他人反馈四类归纳 | JSON Schema |
| `readingNotes` | 个人读书笔记汇总 | 流式 Markdown |

遵循现有约定：可编辑部分只描述「怎么读、怎么答」，输出格式由代码固定追加。

### 5.4 摘录定位算法（F13，纯逻辑，可单测）

1. 用 `normalizeForMatch`（现有）规范化摘录与章节文本；英文额外统一大小写与引号。
2. 过滤：长度过短、与书语言不同的摘录跳过（语言判断：CJK 字符占比）。
3. 逐字查找 → 命中则记录 `docIndex` 与段落（复用 `splitParagraphs`）。
4. 未命中 → 切为 6 词（中文 12 字）滑动窗口，≥60% 命中视为近似命中，取首个命中窗口定位。
5. 仍未命中 → `verified: false`，只在面板展示。
6. 跨语言映射（AI）为后续可选项，不在本期范围。

### 5.5 网络请求

- 新增 `src/utils/request/doubanPeers.ts`：`fetchBlockquotes / fetchAnnotations / fetchComments / fetchReviews / fetchReviewFull`，全部走 `fetchWithPolicy`。
- 分页遇 403 立即停止并记录上限，不重试；`http.ts` 已将 403/418 计入熔断。
- 数据放在 `ai-reading/<bookKey>/peers/`，不再使用 `readCache` 的 localStorage 缓存（数据量较大）。
- 豆瓣条目匹配：复用 `buildDoubanSearchUrl` + `parseDoubanSearch`，按书名 / 作者 / ISBN 排序候选，**由用户确认**。

### 5.6 UI 落点

| 功能 | 位置 |
| --- | --- |
| F1 阅读目标 | `bookOverview` 顶部新增「我的阅读目标」区块 |
| F2 预读卡 | 新组件 `components/aiReading/chapterPreview`，挂在 `pages/reader` |
| F3 精读模式 | `readerTopToolbar` 开关；`marksRenderer` 增加段落淡化（CSS Highlight / class） |
| F4 难点 | `readingMarksLayer` 新增第三种样式；`chapterCompanion` 列表新增分类 |
| F5 没看懂 | `popupAssist` / 选中菜单新增入口；新组件 `components/aiReading/explainLayers` |
| F7 复述 | 扩展 `chapterEndPrompt`；新组件 `components/aiReading/chapterReflection` |
| F12 读者视角 | `bookOverview` 新增「读者怎么看」卡片 |
| F13 读者摘录 | `readingMarksLayer` 新增 `peer` 样式；`companionPanel` 新增「读者摘录」页签 |

所有用户可见文本走 `useTranslation()`，新 key 加入 `en.json` 与 `zh-CN.json`。高频事件（滚动、位置变化）使用 `src/utils/common.ts` 的 `throttle`。

---

## 6. 分阶段计划

每阶段结束都要在真书上试用，确认有价值再进入下一阶段。

| 阶段 | 内容 | AI 成本 | 主要改动 | 验收（真书试用） |
| --- | --- | --- | --- | --- |
| **A** | F1 阅读目标 + 引导问题、F2 预读卡、F6 概念演变 | 极低（每本书 1 次） | `goals.ts` / `goalsService.ts`、`chapterPreview`、`bookOverview` | 读 2–3 章，引导问题是否帮助聚焦 |
| **B** | F3 段落角色 + 精读模式、F4 难点、F5 没看懂 | 每章调用次数不变；F5 按需 | `readingMarks` v3、`marksRenderer`、`explainLayers` | 卡住时分层解释是否有效、停在第几层 |
| **C** | F7 复述反馈、F8 引导问题进度、F9 高亮对比 | 每章 1 次短调用（用户触发） | `reflections`、扩展 `chapterEndPrompt` | 反馈是否指出真实遗漏 |
| **E1** | F12 读者视角摘要 | 每本书 1 次归纳 | `doubanPeers.ts`、`peers.ts`、读者卡片 | 归纳是否有信息量 |
| **E2** | F13 读者摘录上书页 | 无（纯比对） | 摘录定位、`peer` 样式 | 定位率、是否干扰阅读 |
| **D** | F10 回顾卡、F11 读书笔记、F14 融入 | 低 | 回顾卡组件、笔记导出 | 隔几天回来是否能快速接上 |

**推荐顺序：A → B → C → E1 → E2 → D。** E2 的优先级取决于 §4.4 中文书定位率测试的结果，若中文书定位率高、人气信号强，可提前到 B 之后。

---

## 7. 风险与对策

| 风险 | 对策 |
| --- | --- |
| 豆瓣页面结构变化 / 收紧匿名访问 | 解析失败时显示「暂时无法获取」，不影响其他功能；保留用户粘贴导入作为兜底 |
| 豆瓣条目与用户手中版本不一致 | 用户确认条目；定位率过低（如 < 30%）时提示可能版本不符 |
| 他人观点干扰独立思考 / 剧透 | 默认读后显示，可完全关闭 |
| 段落角色、难点标注不准 | 只做辅助（淡化而非隐藏），可一键关闭；提示词中要求「宁缺毋滥」 |
| 复述反馈像考试，造成压力 | 不打分，不记录统计；语气以「补充视角」为主 |
| `readingMarks` 升版导致旧缓存失效、重新花钱 | 旧版本缓存继续可读，新字段缺失时功能降级，由用户决定是否重新生成 |
| 花费不可控 | 所有批量操作沿用花费预估 + 确认；F5 / F7 为单次小调用并显示花费 |

---

## 8. 开放问题

1. 引导问题是否允许用户手动编辑 / 增删？（倾向：允许）
2. 精读模式的淡化程度与交互（悬停恢复 vs 点击展开）需实际试用后决定。
3. 跨语言摘录映射是否值得做：取决于用户实际读英文书的比例。
4. 是否支持导入微信读书等平台的个人划线作为他人视角 / 个人数据的补充。
