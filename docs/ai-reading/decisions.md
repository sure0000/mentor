# AI 伴读：决策记录

需求见仓库根目录 `AI伴读-需求.md`。本文记录每阶段的设计取舍与对上游文件的修改，便于 `git merge upstream`。

## P1 Claude Code 后端（2026-11-15）

### 决策

| # | 决策 | 理由 |
| --- | --- | --- |
| D1 | 流式用 `--include-partial-messages` 的 `stream_event / content_block_delta / text_delta`，不用 `assistant` 整条消息 | 实测 `assistant` 事件只在整段生成后出现，达不到「逐字出现」（FR-AI-02）。两者同时解析会重复，故只取 delta |
| D2 | 提示词经 **stdin** 传入，系统提示经 `--system-prompt` | 章节全文可能很长，命令行有长度上限；同时避免全文出现在 `ps` 里 |
| D3 | 子进程 `detached` 启动，取消时 `process.kill(-pid)` 结束整个进程组 | FR-AI-05 要求含子进程一起结束；实测取消后无残留 `claude -p` |
| D4 | 多轮对话由渲染进程拼成单个提示（按字数从近往远保留，默认 12000 字） | `--no-session-persistence` 下没有会话可续；顺带去掉了「只留 5 条」的限制（FR-QA-05 的简化版，完整版留到 P5） |
| D5 | 沿用现有 `aiAssistancePrompt` 模板（`{text}` = 选中文字或当前章节） | 与「自定义 AI」行为一致，P3/P5 再替换为全书上下文 |
| D6 | 后端以插件形式出现（key `claude-code-assistant-plugin`），只在 Electron 下注册 | 复用 popupAssist 已有的服务下拉框，切回其他服务行为不变（FR-AI-01） |
| D7 | 默认 5 分钟超时；单次花费上限 `--max-budget-usd` 预留参数，P1 未在 UI 暴露 | P4 全书分析时再接入预估与确认（FR-AI-06 后半） |

### 对上游文件的修改

| 文件 | 修改 |
| --- | --- |
| `main.js` | 引入 `claude-code-util`；新增 3 个 `ipcMain.handle`（`claude-code-check/chat/cancel`），位于 `dict-lookup` 之后的「AI 伴读」分区；`before-quit` 里 `cancelAll()` |
| `preload.js` | INVOKE 白名单 +3，EVENT 白名单 +1（`claude-code-delta`） |
| `src/store/useAppStore.ts` | `handleFetchPlugins` 中注册 Claude Code 插件（约 15 行） |
| `src/components/popups/popupAssist/component.tsx` | `handleDoAnswer` 分支到 `handleClaudeCodeAnswer`；停止按钮；耗时/花费显示；卸载时取消 |
| `src/components/popups/popupAssist/popupAssist.css` | `.popup-assist-usage` |
| `src/containers/settings/aiSetting/component.tsx` | 插入 `<ClaudeCodeSetting />`（1 行 + import） |
| `src/assets/locales/en.json`、`zh-CN.json` | 追加文案 |

### 新增文件

- `src/utils/main/claude-code-util.js`（主进程：定位、调用、解析、取消）+ 单测
- `src/utils/aiReading/claudeCode.ts`（渲染进程封装、错误文案、对话拼装）+ 单测
- `src/components/aiReading/claudeCodeSetting/`（设置项：路径、模型、检测）

### 已知事项

- `src/utils/main/dict-reader.test.ts` 有 1 个用例在基线 `28809dd5` 上即失败，与本改动无关。
- 本机 Node 26 下 Electron 安装需手动解压（见 README 外的会话记录），不影响代码。

## P2 全书文本提取与索引（2026-11-15）

### 方案验证

测试书：自建中文 EPUB（24 章，6.7 万字）、自建嵌套目录 EPUB（10 个文档，含封面/版权页/注释等非目录项）、Project Gutenberg《Alice》TXT（7 万字）、arXiv《Attention Is All You Need》PDF（15 页）、自建大 TXT（120 章，54 万字）。

| 方案 | 结论 | 依据 |
| --- | --- | --- |
| 1a 主页面里再建一个离屏 rendition | ❌ 不可行 | `renderTo` 永不返回（无报错）。容器 id 改成 `page-area` 才能渲染，说明引擎按 id 查找文档里的 `#page-area`，与阅读器的实例冲突，会干扰阅读 |
| 1b 放进 shadow root | ❌ | 同样卡住 |
| **1c 独立同源 iframe（`extractor.html`），在其中重新加载引擎** | ✅ **采用** | 独立 document 无冲突；EPUB / TXT / PDF 全部章节可取；对阅读器位置零影响（提取前后 `getPosition()` 完全一致）；localStorage 无写入 |
| 2 按格式自行解析 | 未实施 | 1c 已覆盖引擎支持的全部可文本化格式，不必另写解析器 |

### 实测数据（方案 1c）

| 书 | 文档数 / 目录项 | 字数 | 耗时 | 备注 |
| --- | --- | --- | --- | --- |
| 中文 EPUB | 24 / 24 | 67,583 | 0.18 s | 段落换行保留 |
| 嵌套目录 EPUB | 10 / 7 | 1,501 | 0.07 s | 封面、版权页、注释被识别为非目录项 |
| Alice TXT | 7 / 6 | 71,341 | 0.18 s | 与原文 71,037 字吻合（差值为换行规范化） |
| Attention PDF | 15 / 9（目录 22 项） | 39,334 | 0.96 s | PDF 以页为单位，无段落换行 |
| 大 TXT | 120 / 120 | 543,375 | 0.22 s | FR-IDX-05 的规模 |
| 第二次打开（缓存） | — | — | ≤ 5 ms | FR-IDX-03 |

### 决策

| # | 决策 | 理由 |
| --- | --- | --- |
| D8 | 用方案 1c：`extractor.html` + `src/utils/aiReading/extractor/entry.ts`，主页面通过 postMessage 传书籍字节（transfer，不复制） | 见上 |
| D9 | 按 `getChapterDoc()` 文档（而非 `flatChapter` 目录项）切分；跳转用 `goToPosition({chapterDocIndex})` | 实测 `goToChapterIndex(i)` 在 TXT/PDF 下是 1 基且末尾越界报错，EPUB 下 0 基；`goToPosition` 按文档下标在三种格式下一致。目录项是文档的子集（PDF 的目录项可能落在同一页） |
| D10 | 文本优先取渲染后 iframe 的 `innerText`，不足时退回 `chapterText()` | 引擎 `chapterText()` 在 EPUB 下丢失段落换行，后续检索/引文核对需要段落；PDF 下 DOM 为空，退回引擎文本 |
| D11 | 非目录文档的标题取正文首行（≤40 字）；`getPosition().chapterTitle` 只作兜底 | 引擎会让「注释」继承前一章的标题 |
| D12 | 缓存为 JSON：`<数据目录>/ai-reading/<bookKey>/index.json`，按 `bookKey + md5 + size + 版本号` 失效（FR-DATA-01 选 JSON 文件） | 易检查、易删除；不需要新增数据库表和 IPC |
| D13 | 打开「本书导读」时若无缓存则自动在后台提取 | 提取不调用 AI、不花钱，且普通书 < 1 秒 |
| D14 | 漫画（CBR/CBZ/CBT/CB7）、DJVU、扫描版 PDF 不提取，界面说明 | 无文本层 |
| D15 | 位置信息只到章节（文档）级；段落级定位留到 P3/P5 引文核对时用「章节 + 原文短引」实现 | 需求允许「至少到章节」 |

### 对上游文件的修改（P2 新增）

| 文件 | 修改 |
| --- | --- |
| `vite.config.mts` | `rollupOptions.input` 增加 `extractor.html` |
| `src/components/popups/popupAssist/component.tsx` | 第三个页签「本书导读」（仅 Electron）；三个页签在停靠模式下改为 `flex: 1` |
| `src/components/dialogs/deleteDialog/component.tsx` | 彻底删除书籍时调用 `clearBookAiCache`（FR-DATA-02） |
| `src/assets/locales/en.json`、`zh-CN.json` | 追加文案 |

### 新增文件（P2）

- `extractor.html`、`src/utils/aiReading/extractor/{entry,protocol}.ts`
- `src/utils/aiReading/indexText.ts`（纯逻辑 + 单测）、`bookIndex.ts`（构建/缓存/清除）、`readerAdapter.ts`（rendition 适配层）
- `src/components/aiReading/bookGuide/`

### 未覆盖 / 已知限制

- 只用了公开样书和自建书验证，**用户自己的真书尚未测试**。
- MOBI/AZW3/DOCX/FB2 等格式走同一条引擎路径，理论上可用，未逐一实测。
- 提取一次性在内存中完成；54 万字 TXT 仅 0.2 s，未做断点续提（FR-IDX-05 的「可中断」通过「取消」实现）。

## P3 本章要点（2026-11-15）

### 决策

| # | 决策 | 理由 |
| --- | --- | --- |
| D16 | Claude Code 走 `--json-schema` 结构化输出（`result.structured_output`）；自定义 OpenAI 兼容服务把 Schema 写进提示词、从回答中提取 JSON | 实测 `--tools ""` 下 `--json-schema` 仍可用；两个后端都能生成要点 |
| D17 | 每条要点 / 概念必须带「原文短引」；程序在**本章**原文中核对，规范化后（去空白与常见标点、NFKC、小写）做子串匹配；短于 4 字视为未定位 | FR-SUM-05：不采信模型自述。规范化避免把引号/空格差异误判为编造 |
| D18 | 未定位的引文以橙色 ⚠ 标注「未在原文中定位到」，并在底部统计条数；不自动删除 | 让用户自己判断，而不是悄悄丢弃 |
| D19 | 单章正文超过 30,000 字时截断并在界面注明 | 控制单次花费（实测 3k–11k 字的章节约 $0.0025） |
| D20 | 缓存：`ai-reading/<bookKey>/points/<docIndex>.json`，含章节文本指纹；文本变了自动失效。「重新生成本章」覆盖缓存 | FR-SUM-06 |
| D21 | 入口放在 P2 的「本书导读」页签：顶部「正在读：xx」一键进入本章要点；列表点章节进入要点，右侧小图标才是跳转 | FR-SUM-01（不新建页面）；FR-SUM-02（只点本章只调用一次） |
| D22 | 当前章节跟随阅读位置，通过 `readerAdapter.onReaderPositionChange`（`page-changed` / `rendered` 事件） | 所有 rendition 调用仍集中在适配层 |

### 实测

| 章节 | 字数 | 模型 | 耗时 | 花费 | 引文核对 |
| --- | --- | --- | --- | --- | --- |
| 测试书 第 7 章（中文） | 2,807 | haiku | 13.6 s | $0.0024 | 10/10 定位 |
| Alice CHAPTER I（英文） | 11,523 | haiku | 17.3 s | $0.0024 | 10/10 定位 |
| 人为构造的假引文 | — | — | — | — | 正确标为未定位；改了空格/标点的真引文仍判为定位 |

- 生成中途取消：返回 `cancelled`，无残留 `claude -p` 进程。
- 在真实阅读器里走了一遍界面：「正在读」随翻页更新 → 生成 → 显示要点/概念/引文/花费 → 返回列表后该章显示「✓ 要点」。

### 对上游文件的修改（P3 新增）

| 文件 | 修改 |
| --- | --- |
| `main.js` | `claude-code-chat` 新增可选 `schema` 参数（校验为对象） |
| `src/assets/locales/en.json`、`zh-CN.json` | 追加文案 |

### 新增文件（P3）

- `src/utils/aiReading/chapterPoints.ts`（提示词、Schema、引文核对，+ 单测）、`chapterPointsService.ts`（生成、缓存、双后端）
- `src/components/aiReading/chapterPoints/`
- `src/utils/main/claude-code-util.js` 增加 `--json-schema` 支持

## P4 全书导读（2026-11-15）

### 决策

| # | 决策 | 理由 |
| --- | --- | --- |
| D23 | **先章后书**：逐章复用/生成 P3 的章节要点，再用一次调用把所有章节要点汇总为导读；汇总只看要点，不再发送全文 | FR-SUM-02；汇总调用很便宜（实测 $0.003–0.005） |
| D24 | 断点续跑不另存任务状态：每章要点生成即落盘，「继续」= 重新开始任务并跳过已有缓存的章节 | 暂停、关闭面板、退出应用后都能续上，且不会重复花钱（FR-SUM-07） |
| D25 | 任务状态放在模块级（`bookGuideService`），关闭面板不中断；同一时间只跑一本书 | 后台执行；控制花费 |
| D26 | 开始前用确认框给出：章节数（已完成几章）、调用次数、发送字数、花费区间。区间按「小模型～大模型」粗估 | FR-SUM-07 / FR-AI-06。实测 Alice 7 章：预估 $0.03–0.65，实际 haiku $0.020 |
| D27 | 正文 < 200 字的文档（封面、版权页、空白页）不参与全书分析；没有可分析章节时直接提示，不调用 AI | 避免对空内容花钱（实测空书会产生一次无意义的汇总） |
| D28 | 模型输出的章节 id 只接受索引中存在的；漏掉的章节用该章要点的「问题」补齐；概念的首次出现章节无效时显示「—」 | 不采信模型自述的结构；保证章节地图完整、可跳转 |
| D29 | 「核心 / 可略读」与阅读建议要求给依据，没有依据就留空；`reason` 只在有 `advice` 时保留 | FR-SUM-04「有依据才给」 |
| D30 | 按正文粗判书的语言（汉字占比），在提示词末尾明确作答语言 | 实测只写「用原书语言」时模型会中英混杂 |
| D31 | 任一章节要点被重新生成后，导读标注「部分章节要点已更新」并提供「更新导读」（只需 1 次汇总调用） | 导读与要点保持一致 |
| D32 | 读完一章提示（FR-SUM-08）：只在向后翻到紧邻的下一章时触发；默认关闭，在「设置 > AI」开启；点提示打开该章要点 | 跳转、回翻不打扰 |

### 实测（Alice TXT，7 章，haiku）

- 确认框：7 章 / 8 次调用 / 71k 字 / 预估 $0.03–0.65。
- 第 1 章完成后暂停 → 状态「已暂停 1/7」，无残留 `claude -p` 进程；预估变为「已完成 1 章，7 次调用」。
- 继续 → 逐章 2/7 … 7/7 → 汇总 → 完成，共 $0.020；关闭面板期间任务继续，列表顶部显示「生成中 n/7」。
- 只重新生成导读：复用 7 章缓存，1 次调用，$0.0047。
- 章节地图、概念「首次出现」都可点击跳转（实测跳到 docIndex 2、5）。
- 读完一章提示：关闭时不提示；开启后从第 2 章翻到第 3 章出现「已读完 CHAPTER II. · 看看本章要点？」，点击后打开第 2 章要点。

### 对上游文件的修改（P4 新增）

| 文件 | 修改 |
| --- | --- |
| `src/pages/reader/component.tsx` | 挂载 `<ChapterEndPrompt />`（1 行 + import） |
| `src/components/popups/popupAssist/component.tsx` | 外部请求打开导读时切到导读页签（订阅 `guideNav`） |
| `src/assets/locales/en.json`、`zh-CN.json` | 追加文案 |

### 新增文件（P4）

- `src/utils/aiReading/bookGuide.ts`（预估、提示词、Schema、结果整理，+ 单测）、`bookGuideService.ts`（后台任务、暂停/继续、缓存）、`guideNav.ts`
- `src/components/aiReading/bookOverview/`、`chapterEndPrompt/`
- `chapterPointsService.ts` 抽出 `runStructured`（两个后端的结构化调用）；章节要点与导读都按书的语言作答

## P5 全书问答（2026-11-15）

### 决策

| # | 决策 | 理由 |
| --- | --- | --- |
| D33 | 在现有 popupAssist 的「AI 问书」页签上增强，不另起界面；选了 Claude Code 或自定义 AI 时走全书问答，官方 AI 与「AI 助手」页签行为不变 | 需求 §5.4「不另起一套」；对上游改动集中在一个分支函数 `handleBookQaAnswer` |
| D34 | 上下文 = 选中文字 + 当前章（≤12k 字）+ 全书检索片段（≤6k 字、≤8 段、每章 ≤3 段）。实测单次约 $0.002（haiku） | FR-QA-01；需求 §7 单次 ~$0.05 以内 |
| D35 | 检索不引入向量库：章节按段切（约 600 字，PDF 整页按句切）→ 检索词（英文去停用词；中文去疑问/虚词后取 2–4 字滑窗；引号内容为强检索词）→ 稀有度加权打分，多词同时命中加成，章节要点命中再加权 | 需求 §3.2 不做向量库；实测 5 个跨章问题均检索到正确章节 |
| D36 | 回答仍是流式纯文本。约定标记：书外补充包在 `[[补充]]…[[/补充]]`，末尾 `<sources>` 块每行「片段号 \| 原文短引」；流式显示时隐藏出处块 | FR-QA-02/03 且保持逐字出现（FR-AI-02） |
| D37 | 出处由程序核对：先在被引用的片段里找，找不到再在全部上下文里找（模型常把编号写错）；都找不到标「⚠ 未在原文中定位到」，不可点击；没有出处时显示「未给出出处，请谨慎参考」 | 与 FR-SUM-05 一致，不采信模型自述 |
| D38 | 点出处用引擎的全书搜索定位短引所在段落（`jumpToQuote`，取同一章的命中），搜不到退回章节开头并提示 | 实测可跳到段落，可见区域含短引原文；比 P2 的「只到章节」更精确 |
| D39 | 片段编号只对当次提问有效：展示与写入历史前去掉正文里的 `[P1]` 标记，系统提示明确不要据旧编号「更正」旧回答 | 实测模型曾因上一轮的编号与本轮不同而错误「更正」自己 |
| D40 | 作答语言跟随提问语言（中文问中文答），短引保持原文语言 | 实测英文书用中文提问时的用户预期 |
| D41 | 历史按字数截断（最近 8k 字全文），更早的只保留用户问题列表作为摘要 | FR-QA-05 |
| D42 | 防剧透开关放在问书页签输入框上方（`isAiSpoilerSafe`），开启后只检索当前文档之前的章节，并告知模型不要透露后文 | FR-QA-04；实测在第 2 章问第 6 章的柴郡猫，开启时拒绝透露，关闭时引用第 6 章作答 |
| D43 | 没有全书索引时退化为「当前章节」，并在回答下方注明；界面提示「打开一次本书导读即可启用全书问答」 | 提取不花钱，但不在用户没打开导读时偷偷运行 |
| D44 | 出处随消息保存在原有的 `aiAskHistory` 中（`AiChatMessage.sources` 可选字段） | FR-QA-06；旧消息无该字段，按原样渲染 |

### 实测（Alice TXT，haiku，从第 6 章提问）

| 问题 | 结果 | 花费 |
| --- | --- | --- |
| 在哪里喝了会变大小的东西、标签是什么 | 第 1 章「DRINK ME」与第 4 章无标签的瓶子，3 条出处均核对通过；点出处跳到第 1 章，可见区域含该句 | $0.0024 |
| 如何遇见毛毛虫、给了什么 | 书中部分如实说明片段未提及，蘑菇的情节放在「AI 补充」里 | $0.0022 |
| Caucus-race 是什么、谁提议 | 渡渡鸟提议，出处 2/2 通过；规则细节归入「AI 补充」 | $0.0021 |
| 作者在哪几处写到 Dinah（中文问） | 中文作答，列出第 1–4 章 8 处，6 条出处全部通过 | $0.0029 |
| 出版年份、作者职业（书中没有） | 明确说原文未提及，全部内容放在「AI 补充」，无出处并提示谨慎参考 | $0.0019 |

### 对上游文件的修改（P5 新增）

| 文件 | 修改 |
| --- | --- |
| `src/components/popups/popupAssist/component.tsx` | `handleDoAnswer` 分支到 `handleBookQaAnswer`；消息带 `sources` 时用 `QaAnswer` 渲染；流式时隐藏出处块；防剧透开关与索引提示 |
| `src/components/popups/popupAssist/popupAssist.css` | `.popup-assist-qa-options` |
| `src/assets/locales/en.json`、`zh-CN.json` | 追加文案 |

### 新增文件（P5）

- `src/utils/aiReading/retrieval.ts`（切段、检索词、打分）、`bookQa.ts`（提示词、出处解析与核对、正文分段）+ 单测、`bookQaService.ts`
- `src/components/aiReading/qaAnswer/`
- `readerAdapter.ts` 新增 `jumpToQuote`

### 已知限制

- 检索基于字面命中：问题用词与原文差异很大（同义改写、跨语言提问）时可能检索不到，此时回答会说明「给出的片段没有提到」。英文书用中文提问时，主要依赖当前章节和章节要点。
- 自定义 OpenAI 兼容服务拿不到花费，只显示耗时。

## 去除 Pro / Koodo 官方服务（2026-11-16）

用户要求：二开版本不依赖 Koodo 官方服务器，Pro 相关能力按新需求重新实现或删除。用户选择：
AI 类统一走用户选的 AI 后端；云同步只保留 iCloud；官方 TTS 改接自定义接口。

### 决策

| # | 决策 | 理由 |
| --- | --- | --- |
| D45 | 新增统一 AI 网关 `aiGateway.ts`：按用途（translate / dict / assistance）解析后端，优先「模型分配」里指定的自定义模型，其次 Claude Code（选为 AI 服务时），再次任意已保存的自定义模型，桌面端最后兜底 Claude Code | 一处决定「用哪个 AI」，替代散落各处的 `isAuthed` 判断 |
| D46 | `request/reader.ts` 保留原函数名与 `{ code, data }` 返回结构，内部改走网关 | 调用方（翻译、词典、整页翻译、多角色朗读、书名识别）几乎不用改，降低回归面 |
| D47 | 原 `official-ai-*` 插件 key 保留，显示名改为「AI 词典 / AI 翻译 / 自定义 TTS」 | 兼容用户已保存的 `dictService` / `transService` / `voiceEngine` 选择 |
| D48 | 官方 AI 助手插件删除 | AI 助手已有 Claude Code 与自定义 AI，两者覆盖其能力 |
| D49 | 元数据检索改用 Open Library 公共接口（免 Key） | 元数据是事实查询，AI 会编造 ISBN / 出版社；Open Library 有封面与评分 |
| D50 | 单词释义（Word definition）从界面移除 | 结果由闭源引擎 `handleWordDefinitionResult` 渲染，数据结构不可见（AGENTS.md 禁止读取引擎），无法可靠重实现 |
| D51 | 自定义 TTS 走 OpenAI 兼容 `/audio/speech`，配置存 `customTtsConfig`；音色列表由用户填写；未配置时不注册该插件 | OpenAI、openai-edge-tts、kokoro-fastapi 等都兼容；不再有官方额度 |
| D52 | 官方云 OCR 删除；旧配置 `official-ai-ocr` 读取时回落到本地默认引擎（扫描版 Paddle，其余系统 OCR） | 本地引擎已覆盖 |
| D53 | 云同步只保留 iCloud。数据源配置以明文 JSON 存 `TokenService`（主进程 safeStorage 加密落盘），不再经服务器加解密 | 其余网盘依赖 Koodo 服务器 OAuth 中转与令牌加密 |
| D54 | iCloud 目录改为 `iCloud Drive/Koodo Reader`（自动创建）；若存在官方 iOS 容器目录则沿用 | 不再依赖官方 iOS App 先创建容器 |
| D55 | 启动时 `removeUnsupportedSyncSources()` 一次性清理已删除的数据源与 Koodo Sync 开关；旧服务器加密的 iCloud 令牌解析失败时返回 410，需重新绑定 | 避免旧配置导致同步报错 |
| D56 | 删除账号体系：登录页、账号设置、Pro 订阅弹窗、更新弹窗、客服聊天窗、通知、问题反馈上报、Koodo Sync | 全部依赖 Koodo 服务器 |
| D57 | 关闭在线更新检查与 Windows 自动下载安装包 | 会把二开版本升级回上游版本 |
| D58 | 字体 / 背景 / 词典 / OCR 模型的下载镜像只按地区选择，不再与登录绑定 | 原逻辑只给登录用户用国内镜像 |
| D59 | 有 iCloud 数据源时启动即自动同步（原先需登录 Pro 才会触发） | |

### 对上游文件的修改

| 范围 | 文件 |
| --- | --- |
| 重写 | `src/utils/request/reader.ts`、`src/utils/request/thirdparty.ts` |
| 删除 | `src/utils/request/user.ts`、`src/pages/login/`、`src/containers/settings/accountSetting/`、`src/components/dialogs/{supportDialog,updateDialog,importDialog}/`、`chat-preload.js` |
| 去掉官方分支 | `popupAssist`、`popupDict`、`popupTrans`、`textToSpeech`、`studyLangDialog`、`convertDialog`、`editDialog`、`metadataDialog`、`importLocal`、`pageWidget`、`viewer`、`pages/reader`、`pages/manager`、`header`、`sidebar`、`settingDialog`、`syncSetting`、`readingSetting`、`aboutSetting`、`router` |
| 同步链路 | `utils/common.ts`（`getICloudDrivePath`、`prepareThirdConfig`、`isTokenExpired`，删除 `resetKoodoSync` / `handleAutoCloudSync`）、`utils/file/{common,configUtil,bookUtil,coverUtil}.ts`、`constants/driveList.tsx`、`constants/settingList.tsx` |
| 状态 | `useAppStore.ts`：删除 `isAuthed`、`userInfo`、`isShowSupport`、`isShowNew`、`loginOptionList` 及对应 action；插件注册改为 AI 词典 / AI 翻译 / 自定义 TTS |
| 主进程 | `main.js` 删除 `new-chat`、`chat-message`、`check-cloud-url`、`update-win-app`、`cancel-download-app`；`preload.js` 白名单同步删除；`package.json` 打包清单去掉 `chat-preload.js` |

### 新增文件

- `src/utils/aiReading/aiGateway.ts`、`customTts.ts` + 单测 `aiGateway.test.ts`、`backendAndSync.test.ts`
- `src/components/aiReading/customTtsSetting/`

### 已知限制

- 单词释义暂不可用（D50）。
- 网页版无云同步（iCloud 只在 macOS 桌面端）。
- 旧版本用 Koodo 服务器加密的 iCloud 绑定需要在设置里删除后重新添加。

## 伴读：阅读分级与重点划线（2026-11-16）

用户需求：点击后生成本书的重点划线，标注哪些内容略读 / 浅读 / 精读；精读部分可再选「知识关联 / 拓展阅读 / 辅助阅读」；支持按章节或全书渲染。

### 决策

| # | 决策 | 理由 |
| --- | --- | --- |
| D60 | 章节先切成带编号的段落（按换行，超长段按句切到约 400 字，总量受 `MAX_CHAPTER_CHARS` 限制），模型只回答「段落区间 → 级别」与「重点原句 + 段落号」 | 分级靠编号落到原文，不依赖模型复述原文；输出短、便宜 |
| D61 | 程序整理区间：排序、裁剪越界、去重叠，漏掉的段落补为「浅读」（`auto`）；重点原句沿用 D17 的规范化核对，编号写错时在全章重找，找不到标 ⚠ 且不在书页划线 | 不采信模型自述的结构（同 D28 / D37） |
| D62 | 书页渲染用 CSS Custom Highlight API（`::highlight`）：略读 = 文字变灰，精读 = 浅黄底，重点句 = 红色下划线；浅读不加样式 | 不改书籍 DOM，不影响引擎分页、已有高亮笔记、选区与 TTS；Electron 35 支持 |
| D63 | 段落在页面上的定位：规范化页面文本建立「字符 → 文本节点」映射，按顺序整段匹配，失败时用段首/段尾各 24 字定位 | 页面文本与提取文本有空白/标点差异 |
| D64 | 渲染范围设置 `aiReadingMarksScope`：全书（默认，所有已生成的章节都标）/ 仅本章（面板打开的章节，未打开时为正在读的章）/ 关闭 | 需求「按章节或全书来渲染」 |
| D65 | 全书伴读 = 逐章任务，与全书导读同样的预估确认、暂停/继续、每章落盘；没有汇总调用 | 复用 D24–D26 |
| D66 | 精读的进一步功能复用全书问答：把该精读区间作为「选中文字」交给 `prepareQa`（当前章 + 全书检索），回答带出处核对；结果存在该章 marks 的 `extras`，重新生成分级时保留区间未变的结果 | 知识关联需要跨章检索；出处可跳转；不重复花钱 |
| D67 | 入口：AI 面板新增「伴读」页签；在书页点击精读段落弹出三项功能，点选后打开面板并运行 | 不新建页面；不用另记位置 |
| D68 | 缓存 `ai-reading/<bookKey>/marks/<docIndex>.json`，按章节文本指纹失效；删书 / 「清除本书 AI 缓存」已覆盖该目录 | 同 D20 |

### 对上游文件的修改

| 文件 | 修改 |
| --- | --- |
| `src/components/popups/popupAssist/component.tsx` | 第四个页签「伴读」；`isPanelMode` 让导读与伴读都隐藏问答输入区；订阅书页点击请求切换页签 |
| `src/pages/reader/component.tsx` | 挂载 `<ReadingMarksLayer />`（1 行 + import） |
| `src/utils/aiReading/bookGuide.ts` | `estimateGuideCost` 增加可选参数 `withSummary` |
| `src/assets/locales/en.json`、`zh-CN.json` | 追加文案 |

### 新增文件

- `src/utils/aiReading/readingMarks.ts`（切段、提示词、Schema、区间整理、原句核对、定位）+ 单测 `readingMarks.test.ts`
- `src/utils/aiReading/readingMarksService.ts`（生成、缓存、全书任务、精读功能、渲染范围与面板导航）
- `src/utils/aiReading/marksRenderer.ts`（书页 Highlight 渲染、点击命中）
- `src/components/aiReading/{readingCompanion,chapterCompanion,readingMarksLayer}/`

### 已知限制

- 尚未在真书上实测（界面与渲染需用户在 `yarn dev` 中验证）。
- 原生 PDF 以页为单位渲染，段落切分按句，定位精度低于 EPUB/TXT。
- 若引擎在渲染后替换文本节点（如重新渲染笔记），已画的区间可能失效，翻页或切换范围后会重画。

## 去除官网 Logo 与跳转链接（2026-11-16）

| # | 决策 | 理由 |
| --- | --- | --- |
| D69 | 删除侧边栏 Koodo Logo（点击跳官网）；删除「关于」页的文档、FAQ、支持、快捷键、网页版、官网、反馈邮箱、翻译、GitHub 入口，以及已失效的「更新通道」选择 | 二开版本不再指向上游官网；在线更新已关闭（D57） |
| D70 | 删除设置里指向官网教程的链接：同步「如何填写」「如何跨设备同步」、第三方数据源弹窗「教程」、插件「文档 / 在线版本 / 教程」；插件「如何自定义插件」（GitHub）一并删除 | 同上 |
| D71 | 网页版浏览器扩展提示的「安装扩展」按钮改为「取消」；词典「了解更多」只在词典本身提供链接时可点（不再兜底到官网）；Discord 状态去掉「Get Koodo Reader」按钮；`index.html` 去掉官网 dns-prefetch | 同上 |
| D72 | `common.ts` 删除 `WEBSITE_URL` / `WEB_APP_URL` / `getWebsiteUrl` / `getWebAppUrl` / `getWebsiteLang` | 防止以后再引用 |

### 保留（有功能依赖或需要用户提供素材）

- `storage.koodoreader.com/.cn`：字体、背景图、词典、OCR 模型的下载源。删掉这些功能就不能下载资源，需自备镜像后替换。
- `src/components/footer`：只在网站 `web.koodoreader.cn` 上显示备案信息，桌面版不会渲染。
- 产品名「Koodo Reader」（窗口标题、托盘、`package.json` 的 `productName`、导出文件名 `KoodoReader-*`、`koodo-reader://` 协议）与应用图标（`assets/icons` 等）：改名会改变用户数据目录与协议注册；换图标需要新的图标素材。
- Discord Rich Presence 仍使用上游注册的 Discord App ID（图标 `koodo_reader_logo` 由该 App 提供）。
- 原项目为 AGPL-3.0：分发修改版需保留 LICENSE 与版权声明并提供源码；去掉界面上的 Logo 与链接不违反该许可。

## 品牌更名为 Mentor（2026-11-16）

| # | 决策 | 理由 |
| --- | --- | --- |
| D73 | 产品名 Mentor；`productName`/`appId`/协议/安装器/AppX 全部改名，去掉上游的 GitHub 发布配置 | 全新定位的独立项目 |
| D74 | 图标：一本摊开的书，书页轮廓构成字母 M，上方一颗引路星；深青底 + 米白 + 金色。由 `scripts/gen-brand.py` 生成全部尺寸（png / ico / icns / AppX / 侧边栏标记） | 呼应「导师 / 伴读」；脚本化便于调整配色后重新生成 |
| D75 | 侧边栏顶部为标记 + 文字「Mentor」（文字用 CSS，随主题变色） | 位图文字在深浅主题下都不清晰 |
| D76 | 用户数据目录随 `productName` 变为 `<appData>/Mentor`：主进程启动最早期把旧 `koodo-reader` 目录改名过来；若新目录只是没有书库的空壳则先挪到 `Mentor-empty-*` | 改名会丢书库，必须迁移 |
| D77 | 渲染进程保存了绝对路径 `storageLocation`；`getStorageLocation` 发现它是旧的默认路径时改写为新路径（用户自选目录不动） | 否则数据仍写回旧目录 |
| D78 | 深链接改为 `mentor://`，主进程同时接受旧的 `koodo-reader://`；iCloud 同步目录 `Koodo Reader` 首次使用时改名为 `Mentor` | 兼容已复制出去的链接与已同步的数据 |
| D79 | 文案中的 Koodo / Koodo Reader 统一替换为 Mentor（41 种语言，仅改译文值不改 key）；提到真实目录名 `KoodoReader/` 的文案保留目录名 | 云端数据源目录名由闭源引擎决定，不能改 |
| D80 | README 重写，删除其余语言版本；保留对 Koodo Reader 与 AGPL-3.0 的署名 | 许可证要求 |

### 保留

- 云端数据源里的 `KoodoReader` 目录名、数据库与配置键名：由闭源引擎 `kookit` 决定，改名会读不到已有的云端数据。
- `package.json` 的 `name` 改为 `mentor` 不影响数据目录（由 `app.setName("Mentor")` 与 `setPath("userData")` 决定）。

## v2 阶段 A：阅读目标、章节预读卡、概念演变（2026-11-28）

设计见 `docs/ai-reading/deep-reading-design.md` §3.1（F1 / F2 / F6）。

### 决策

| # | 决策 | 理由 |
| --- | --- | --- |
| A1 | 引导问题基于已有全书导读生成（一次 AI 调用），没有导读时不提供入口 | 导读已含主线、各章一句话与概念，足够支撑；不必再读原文，花费极低 |
| A2 | 阅读目标的章节建议只覆盖有明确依据的章节，其余回退到原导读建议（`effectiveAdvice`） | 不让模型为凑数改动原建议；界面标注「按你的目标」以区分来源 |
| A3 | 预读卡只读缓存（导读 / 本章要点 / 阅读目标），不调用 AI；无内容时不显示 | 不打扰没有生成伴读的书；零花费 |
| A4 | 预读卡默认开启，可在设置或卡片上「不再显示」关闭；同一次打开书期间每章只提示一次 | 默认开启以便试用验证；回翻不重复打扰 |
| A5 | 前置概念 = 导读核心概念中首次出现在本章之前、且本章原文提到的（规范化后匹配），最多 4 个 | 纯本地判断，可单测 |
| A6 | 概念演变汇总各章「本章要点」的概念解释，缺失时用术语注脚，每章一条 | 复用已有缓存，无额外调用 |
| A7 | 阅读目标缓存为 `ai-reading/<bookKey>/goals.json`，导读重新生成后提示更新（按 `guide.createdAt`） | 与现有缓存方式一致；「清除本书 AI 缓存」会一并删除 |

### 对上游文件的修改

| 文件 | 修改 |
| --- | --- |
| `src/pages/reader/component.tsx` | 挂载 `<ChapterPreview />`（1 行 + import） |
| `src/containers/settings/aiSetting/component.tsx` | 预读卡开关；提示词列表新增「阅读目标与引导问题」 |
| `src/assets/locales/en.json`、`zh-CN.json` | 追加 23 条文案 |

### 新增 / 修改的伴读文件

- 新增 `src/utils/aiReading/readingGoals.ts`（纯逻辑）+ `readingGoals.test.ts`（12 个用例）
- 新增 `src/utils/aiReading/readingGoalsService.ts`（生成与缓存）
- 新增 `src/components/aiReading/readingGoalsCard/`、`chapterPreview/`
- 修改 `bookOverview`（目标卡片、按目标的章节建议、概念演变展开）、`prompts.ts`（`readingGoals`）、`guideNav.ts`（`CHAPTER_PREVIEW_KEY`）

## v2 阶段 B：难点标注、论证骨架与精读模式、「没看懂」分层解释（2026-11-28）

设计见 `docs/ai-reading/deep-reading-design.md` §3.2（F3 / F4 / F5）。

### 决策

| # | 决策 | 理由 |
| --- | --- | --- |
| B1 | 段落角色与难点并入现有 `readingMarks` 的同一次调用（Schema 增加 `roles` 与 `kind: "hard"`） | 每章调用次数不变；段落编号与标注共用同一份切分 |
| B2 | **不升级** `READING_MARKS_VERSION`（与设计稿「升到 3」不同）；`roles` 为可选字段，旧缓存继续有效，面板提示「重新生成本章」可获得新内容 | 升版会让所有已生成的章节失效、需重新花钱；新字段缺失时功能降级即可 |
| B3 | 模型返回的有效角色不足段落数一半时整体丢弃 `roles` | 避免错位的角色导致淡化错误的段落 |
| B4 | 精读模式用 CSS Highlight 改文字颜色（淡化 `evidence` / `setup`），默认关闭；分页 / 固定版式（PDF 等）不淡化 | 不改书籍 DOM；PDF 透明文字层改颜色会显形重影（与 v1 划线只画下划线同理） |
| B5 | 难点用紫色波浪下划线，与术语（蓝）、核心观点（橙）区分；每章最多 5 处 | 视觉上表示「这里可能卡住」，不与重点混淆 |
| B6 | 「没看懂」作为选中菜单新选项（默认启用，仅桌面端），也可从难点注脚卡片 / 面板进入；在书页右侧浮动卡片中逐层显示 | 不占用问书面板与其对话历史；懂了随时关闭 |
| B7 | 四层固定为：换个说法 → 举个例子 → 拆成推理步骤 → 回到前文；每层一次调用，读者点「还是不懂」才生成下一层 | 按需花费；前几层作为对话历史传入，避免重复 |
| B8 | 分层解释复用全书问答的上下文（选中文字 + 当前章 + 全书检索）与出处核对；第 4 层要求必须给出原文出处 | 与 v1「论断必须能回指原文」一致 |
| B9 | 分层解释结果不落盘 | 与选中文字强相关、复用率低；关掉即弃 |
| B10 | 层的具体要求固定在代码中，用户可编辑的只是基础说明（`explainLayers` 提示词） | 与现有约定一致：用户改提示词不破坏分层结构 |

### 对上游文件的修改

| 文件 | 修改 |
| --- | --- |
| `src/constants/popupList.tsx` | 新增选项 `explain`（没看懂） |
| `src/components/popups/popupOption/component.tsx`、`popupOption.css` | `handleExplain`；非 Electron 下隐藏；图标颜色 |
| `src/pages/reader/component.tsx` | 挂载 `<ExplainPanel />` |
| `src/containers/settings/aiSetting/component.tsx` | 提示词列表新增「没看懂（分层解释）」 |
| `src/assets/locales/en.json`、`zh-CN.json` | 追加 18 条文案 |

### 新增 / 修改的伴读文件

- 新增 `src/utils/aiReading/explainLayers.ts`（纯逻辑）+ `explainLayers.test.ts`、`explainService.ts`
- 新增 `src/components/aiReading/explainPanel/`
- 修改 `readingMarks.ts`（`hard`、`ParaRole`、`normalizeRoles`、`countRoles`、`claimParagraphs`）+ 测试 5 个用例
- 修改 `marksRenderer.ts`（难点样式、精读淡化，样式 id 升到 v4）、`readingMarksService.ts`（精读模式开关）、`prompts.ts`（`readingMarks` 增加角色与难点；新增 `explainLayers`）、`guideNav.ts`（`requestExplain`）
- 修改 `chapterCompanion`（论证骨架、难点条目、旧缓存提示）、`readingCompanion`（精读模式开关）、`readingMarksLayer`（难点卡片入口）、`labels.ts`

### 已知限制

- 已保存过「自定义弹出菜单」的用户，「没看懂」不会自动出现在菜单中（沿用现有菜单配置逻辑），需在自定义里勾选。
- 精读模式对 PDF、漫画、PPT 等固定版式不生效。

## v2 阶段 C：章末复述反馈、引导问题进度、划线对比（2026-11-28）

设计见 `docs/ai-reading/deep-reading-design.md` §3.3（F7 / F8 / F9）。

### 决策

| # | 决策 | 理由 |
| --- | --- | --- |
| C1 | 复述反馈与引导问题进度合并为一次调用（`chapterReflection`）；没有阅读目标时 `goals` 为空 | 读者主动触发，每章至多一次短调用；设计稿中「无复述时由 readingMarks 附带输出进度」暂不做，避免再改标注 Schema |
| C2 | 反馈分三类：说对了 / 遗漏了 / 值得再看一眼，加一句同伴口吻的总结；**不打分、不评级** | 需求文档明确不做刷题打卡；措辞避免考试感（「值得再看一眼」而非「错误」） |
| C3 | 反馈语言跟随读者复述的语言，而非书的语言 | 读英文书的中文读者通常用中文复述 |
| C4 | 反馈中的原文短引逐条核对，定位成功的可点击跳转，失败的标 ⚠ | 与 v1「论断必须能回指原文」一致 |
| C5 | 复述在本章伴读未生成时也可用（对照原文）；有伴读时把本章核心主张与核心观点一并交给模型 | 不强制先花钱生成伴读 |
| C6 | 引导问题进度从各章复述汇总（取各章最高等级），显示在全书导读的引导问题卡片上 | 只读缓存，无额外调用 |
| C7 | 划线对比纯本地计算：用 store 中已加载的 `reader.highlights` / `reader.notes`（`chapterIndex` 即 `chapterDocIndex`），与本章已定位的核心观点比对 | 不新增数据库访问；比对规则：互相包含或共享 ≥ 8 个规范化字符的连续片段 |
| C8 | 读完一章的提示（toast）增加「用自己的话复述」，点击后打开伴读面板并聚焦复述输入框 | 复用现有提示入口；仍由「设置 > AI」的同一开关控制 |
| C9 | 复述缓存为 `ai-reading/<bookKey>/reflections/<docIndex>.json`，章节文本变化后失效 | 与现有缓存方式一致；「清除本书 AI 缓存」会一并删除 |

### 对上游文件的修改

| 文件 | 修改 |
| --- | --- |
| `src/containers/settings/aiSetting/component.tsx` | 提示词列表新增「章末复述反馈」 |
| `src/assets/locales/en.json`、`zh-CN.json` | 追加 22 条文案 |

### 新增 / 修改的伴读文件

- 新增 `src/utils/aiReading/chapterReflection.ts`（纯逻辑）+ `chapterReflection.test.ts`（8 个用例）、`chapterReflectionService.ts`
- 新增 `src/components/aiReading/chapterReflection/`（划线对比 + 复述 + 反馈）
- 修改 `chapterCompanion`（挂载复述卡片）、`chapterEndPrompt`（复述入口）、`readingGoalsCard`（引导问题进度）、`labels.ts`（`LEVEL_LABEL_KEYS`）、`prompts.ts`（`chapterReflection`）、`guideNav.ts`（`requestChapterRecap`）

### 已知限制

- 划线对比依赖阅读器已加载的笔记列表（打开书时加载），在其他窗口新增的划线需重新打开书后才计入。
- PDF 的用户划线文本可能与提取文本存在差异（换行、连字符），对比可能漏判。

## v2 阶段 E1：读者视角摘要（2026-11-28）

设计见 `docs/ai-reading/deep-reading-design.md` §3.5（F12）与 §4（可行性验证）。

### 决策

| # | 决策 | 理由 |
| --- | --- | --- |
| E1-1 | 数据源只用豆瓣短评（前 100 条）与书评（前 40 篇，「有用」最多的 8 篇取全文）；读书笔记与原文摘录留给 E2 | 匿名可见的上限（§4.1 实测）；E1 关注整体评价，E2 关注具体段落 |
| E1-2 | 只在用户展开卡片并点击后请求；遇 403 停止翻页，第一页即被拒绝时提示稍后再试；不登录、不绕过 | 尊重站点限制；沿用 `http.ts` 的豆瓣限速（1.2 s/次）与熔断 |
| E1-3 | 豆瓣条目由用户从候选中确认（按书名、作者、评价人数排序） | 豆瓣按作品聚合但条目区分版本 / 译本，无法可靠自动判断 |
| E1-4 | 分页以「空页」判断结束，而不是「不足 20 条」 | 实测豆瓣短评第二页只有 19 条（有折叠评论），按「不足一页」判断会只取到 39 条 |
| E1-5 | 归纳为共识收获 / 常见难点 / 主要争议 / 常见误读 + 一句整体评价，一次 AI 调用；交给模型的评论不超过 2.4 万字（书评占 60%） | 控制花费；书评信息量大，优先放入 |
| E1-6 | 代表性评论必须能在原评论中逐字找到（规范化后），否则丢弃 | 防止模型编造「读者说」；与 v1 出处核对一致 |
| E1-7 | 有全书导读时把章节列表交给模型，评论可对应到章节（仅保留导读中存在的 id）；没有导读也能用 | 不强制先生成导读 |
| E1-8 | 卡片放在全书导读页底部，默认折叠，带「读者观点」标识与独立配色 | 与书中内容、AI 解释严格区分；不打扰不想看他人观点的读者 |
| E1-9 | 原始评论缓存一周（`peers/raw.json`），重新归纳不重复请求；条目与摘要分别存 `peers/source.json`、`peers/summary.json` | 减少对豆瓣的请求；「清除本书 AI 缓存」会一并删除 |

### 实测（《思考，快与慢》，subject 10785583，2026-11-28）

| 项 | 结果 |
| --- | --- |
| 短评 | 99 条（5 页） |
| 书评 | 37 篇（2 页），其中 7 篇取到全文 |
| 交给模型的字数 | 约 2.2 万（99 条短评 + 18 篇书评） |
| 用时（不含 AI） | 约 20 秒（限速所致） |

AI 归纳部分需在应用中配置 AI 服务后实测。

### 对上游文件的修改

| 文件 | 修改 |
| --- | --- |
| `src/containers/settings/aiSetting/component.tsx` | 提示词列表新增「读者怎么看」 |
| `src/assets/locales/en.json`、`zh-CN.json` | 追加 24 条文案 |

### 新增 / 修改的文件

- 新增 `src/utils/request/doubanPeers.ts`（短评 / 书评 / 全文的抓取与解析）+ `doubanPeers.test.ts`（真实页面片段，已去除用户信息，5 个用例）
- 新增 `src/utils/aiReading/peerSummary.ts`（候选排序、输入拼装、Schema、结果整理与核对）+ `peerSummary.test.ts`（7 个用例）、`peerSummaryService.ts`
- 新增 `src/components/aiReading/peerSummaryCard/`
- 修改 `bookOverview`（挂载卡片）、`prompts.ts`（`peerSummary`）

### 已知限制

- Goodreads 未接入（本机网络无法访问，见 §4.2）。
- 读者难点尚未接入难点标注（F4）与预读卡；`difficultiesForChapter` 已备好，留到 E3。

## v2 阶段 E2：读者摘录上书页（2026-11-28）

设计见 `docs/ai-reading/deep-reading-design.md` §3.5（F13）、§4.3、§5.4。

### 决策

| # | 决策 | 理由 |
| --- | --- | --- |
| E2-1 | 只用豆瓣「原文摘录」（按热度前 100 条），复用 E1 中用户确认的条目；读书笔记暂不用 | 摘录本身就是原文；笔记多为感想，定位噪音大 |
| E2-2 | **不调用 AI**：拆片段 → 逐字匹配 → 近似匹配；与书语言不同的摘录直接跳过（统计里显示条数） | 零花费；跨语言映射成本高（§4.3），留作后续可选项 |
| E2-3 | 摘录按换行与省略号（…… / ...）拆成片段分别定位，过短（< 12 个规范化字符）的丢弃 | 摘录者常把相隔很远的几句拼成一条，整条匹配必然失败 |
| E2-4 | 在**整章**规范化文本中查找，而不是逐段查找；命中后再换算回段落编号 | 回归测试发现 Gutenberg EPUB 在句中硬换行，逐段查找时定位从 29 条掉到 4 条 |
| E2-5 | 近似匹配用 6 字窗口、步长 3，命中 ≥ 60% 且集中在片段长度 1.5 倍的范围内；某章找到候选后仍继续搜索后面的章节，取命中最多的 | 12 字窗口遇到两三处错字 / 异体（「看做 / 看作」）就失效；集中度约束避免把散落的常见短语拼成命中 |
| E2-6 | 同一段落的多条摘录合并为一处，读者数与点赞累加；书页卡片显示「N 位豆瓣读者摘录过」 | 实测人气信号弱（中位数 3 赞），用「摘录过」而非「很多人划线」 |
| E2-7 | 书页渲染用独立的 CSS Highlight（青色虚线下划线），与伴读标注各自开关；渲染与点击复用 `readingMarksLayer` 的同一套文档遍历、点击捕获与翻页调度 | 视觉上区分「读者观点」；不为同一事件挂第二个监听器（AGENTS.md） |
| E2-8 | 伴读标注优先命中；同一处既有标注又有摘录时点击打开标注 | 标注信息量更大 |
| E2-9 | 定位结果按索引指纹失效（书籍文本变化需重新定位）；原始摘录缓存一周；更换豆瓣版本时旧结果作废 | 与现有缓存方式一致 |

### 实测

| 书 / 条目 | 结果 |
| --- | --- |
| 《Frankenstein》Gutenberg EPUB / 豆瓣 1771381（离线回归，100 条） | 69 条中文跳过；31 条英文中 27 条定位，合并为 33 处（25 处逐字），分布在 13 个文档；耗时约 1.2 s |
| 《思考，快与慢》中文版 / 豆瓣 10785583（在线抓取解析） | 100 条，98 条中文，拆为 193 个片段；点赞最高 54，中位数 3（书库中没有此书，未做定位） |

### 对上游文件的修改

| 文件 | 修改 |
| --- | --- |
| `src/assets/locales/en.json`、`zh-CN.json` | 追加 14 条文案 |

### 新增 / 修改的文件

- 修改 `src/utils/request/doubanPeers.ts`（`parseDoubanQuotes`、`fetchDoubanQuotes`）+ 测试 1 个用例（真实页面片段）
- 新增 `src/utils/aiReading/peerQuotes.ts`（拆片段、定位、合并）+ `peerQuotes.test.ts`（9 个用例）、`peerQuotesService.ts`、`peerQuotesRenderer.ts`
- 修改 `readingMarksLayer`（渲染读者摘录、点击卡片）、`peerSummaryCard`（获取 / 列表 / 书页开关）、`marksRenderer.ts`（导出 `rectHit`）

### 已知限制

- 中文书的定位率尚未在真书上验证（书库中没有有豆瓣中文条目的书）。
- 近似命中时，书页按规范化文本定位；页面文本与提取文本差异较大（如 PDF）时可能划不上线，但面板列表与跳转仍可用。
- 精确到句子级的跳转依赖引擎的全书搜索（`jumpToQuote`），找不到时退回到章节开头。

## v2 阶段 D：回顾卡、个人读书笔记导出（2026-11-28）

设计见 `docs/ai-reading/deep-reading-design.md` §3.4（F10 / F11）。

### 决策

| # | 决策 | 理由 |
| --- | --- | --- |
| D1 | 回顾卡在距上次阅读 ≥ 3 天时显示：上次章节与其问题、当时的复述、截至该章的核心概念（≤ 5）、未完全回答的引导问题；全部来自缓存，不调用 AI；没有可回顾内容时不显示 | 隔几天回来时最需要「接上」；零花费 |
| D2 | 阅读位置单独记在 `ai-reading/<bookKey>/visit.json`（章节 + 时间），只在已建过伴读目录的书上写入；翻页记录用 `throttle`（2 s），章节不变不写盘；关闭书时补记时间 | 不依赖引擎的 `recordLocation` 结构（只有百分比、无章节下标）；不为从未用过伴读的书建目录（AGENTS.md：高频事件节流） |
| D3 | 回顾卡与预读卡共用右下角位置与样式；读者翻到别的章时收起回顾卡 | 避免两张卡叠在一起 |
| D4 | **读书笔记不调用 AI**（与设计稿「一次汇总调用」不同）：纯本地拼装 Markdown | 内容都是现成的（目标、复述、划线、伴读要点）；再汇总一次会改写读者自己的话，且要花钱 |
| D5 | 笔记中读者自己的内容在前（目标、复述、划线与笔记），AI 内容在后并标注来源（「AI 伴读」「AI 导读」「豆瓣，AI 归纳」）；未核对到原文的核心观点不写入；没有任何内容的章节跳过 | 笔记属于读者；与 v1「不能定位的论断要标明」一致 |
| D6 | 划线与笔记用阅读器 store 中已加载的 `reader.highlights` / `reader.notes`，按 `chapterIndex`（即 `chapterDocIndex`）归章、按进度排序 | 不新增数据库访问 |
| D7 | 回顾卡默认开启，可在设置或卡片上「不再显示」关闭 | 与预读卡一致 |

### 对上游文件的修改

| 文件 | 修改 |
| --- | --- |
| `src/pages/reader/component.tsx` | 挂载 `<ResumeCard />` |
| `src/containers/settings/aiSetting/component.tsx` | 回顾卡开关 |
| `src/assets/locales/en.json`、`zh-CN.json` | 追加 13 条文案 |

### 新增 / 修改的文件

- 新增 `src/utils/aiReading/readingReview.ts`（纯逻辑）+ `readingReview.test.ts`（5 个用例）、`readingReviewService.ts`
- 新增 `src/components/aiReading/resumeCard/`
- 修改 `readingCompanion`（「我的读书笔记 · 导出为 Markdown」入口）

### 已知限制

- 本阶段之前读过的书没有 `visit.json`，第一次打开不会显示回顾卡；从本次开始记录。
- 回顾卡依赖全书索引缓存；从未打开过伴读面板的书不显示。

## v2 阶段 E3：读者视角融入理解环节（2026-11-28）

设计见 `docs/ai-reading/deep-reading-design.md` §3.5（F14）。全部复用 E1 的归纳结果（`peers/summary.json`），**不新增 AI 调用、不新增网络请求**；没有归纳过读者评论的书，行为与之前完全相同。

### 决策

| # | 决策 | 理由 |
| --- | --- | --- |
| E3-1 | 生成章节伴读时，把对应到本章的读者「难点 / 误读」作为线索追加到提示词（`peerHintForMarks`），并明确「标注仍以原文为准、不要引用评论」 | 让 `hard` 难点标注更贴近读者实际卡住的地方；不让评论内容混入注脚 |
| E3-2 | 「没看懂」每一层的提问附上本章读者难点与常见误读，要求模型在相关时主动澄清误读（设计稿中的「第 5 层」并入现有四层） | 不增加层数与调用次数；误读澄清放在解释过程中更自然 |
| E3-3 | 章节预读卡新增「其他读者觉得难」（最多 2 条，带「读者观点」标识）；只放难点，不放争议与误读 | 难点是读前有用的预警；争议 / 误读可能影响独立判断或剧透 |
| E3-4 | 章节伴读页底部新增「其他读者对本章的看法」，含四类中对应到本章的条目，**默认折叠** | 设计原则「默认读后再看」；读者主动展开 |
| E3-5 | 设计稿中「主要争议 → 核心观点追问中新增『读者争议』按钮」暂不做 | 争议大多是整本书层面的，很少能对应到单条核心观点；已在章节页的折叠区呈现 |
| E3-6 | 已生成的章节伴读不会自动带上读者线索，需「重新生成本章」 | 不自动花钱 |

### 新增 / 修改的文件

- 修改 `peerSummary.ts`（`peerPointsForChapter`、`peerHintForMarks`）、`readingMarks.ts`（`peerHint` 参数）、`readingMarksService.ts`、`explainLayers.ts`（`explainPeerLine`）、`explainService.ts`、`readingGoals.ts`（`peerDifficulties`）
- 新增 `src/components/aiReading/chapterPeers/`；修改 `chapterPreview`、`chapterCompanion`
- 测试：`peerSummary` / `explainLayers` / `readingMarks` / `readingGoals` 各补 1 个用例
- `en.json`、`zh-CN.json` 追加 2 条文案

## 伴读面板 UI 重组（2026-11-29）

原面板把索引信息、清缓存、导出笔记、全书导读、显示设置、全书生成进度、正在读、章节列表平铺在一页，功能用途不清、没有先后顺序。只改布局与入口，**不改数据、缓存和 AI 调用**。

| # | 决策 | 理由 |
| --- | --- | --- |
| UI-1 | 面板分「本章 / 全书」两个标签，默认「本章」，跟随阅读位置；可用下拉切换到其他章节，并可「回到正在读的章节」 | 读书时最常用的是当前章；全书功能是低频的准备 / 复盘动作 |
| UI-2 | 「本章」按 ①读前 ②读中 ③读后 组织：读前 = 推荐（核心/可略读）、本章问题或核心主张、前文概念、相关引导问题、读者难点、论证骨架；读中 = 生成按钮 / 标注与注脚；读后 = 划线对比、复述、读者对本章的看法 | 对应设计稿 §3 的阅读流程；每段配一句说明这一步做什么 |
| UI-3 | 读前区复用 `buildChapterPreview`（与书页预读卡同一份数据），只读缓存 | 不新增调用；面板里随时能看到预读卡内容 |
| UI-4 | 「全书」为功能卡列表：全书导读、阅读目标、读者怎么看、全书标注、读书笔记，每张卡写明用途、当前状态与主操作；下面是章节列表 | 让每个功能「是什么、做到哪了、下一步点哪」一眼可见 |
| UI-5 | 阅读目标、读者怎么看从全书导读页中拆出成独立子页；全书导读仍按目标调整核心 / 可略读 | 原来藏在导读页底部，难以发现 |
| UI-6 | 书页标注开关、范围、精读模式、注脚语言、索引信息、重新提取、清缓存收进右上角齿轮 | 设置类操作不应占据主内容 |

修改：`readingCompanion`、`chapterCompanion`（去掉 `onBack`）、`bookOverview`、`peerSummaryCard`（`defaultOpen`）；`en.json` / `zh-CN.json` 追加 25 条文案。

## 伴读交互修正（2026-11-29）

检查伴读面板的交互后修正的问题。不改数据格式、不新增 AI 调用。

| # | 问题 | 修正 |
| --- | --- | --- |
| FIX-1 | 提取全书文本时关闭再打开面板，新面板拿不到进行中的任务，一直显示「正在提取」 | `getBookIndex` 对同一本书复用进行中的提取（含读取书籍文件阶段），新面板接上进度与结果 |
| FIX-2 | 点「取消」后提取界面停在转圈；读取书籍文件阶段取消无效 | 取消后显示「已停止」与「重试」；读取文件阶段的取消在读取完成后生效；取消「重新提取」时回到原有索引 |
| FIX-3 | 「清除本书 AI 缓存」无确认；正在生成的章节 / 全书任务清除后又写回；书页上的标注与读者摘录不消失 | 先确认（说明不可撤销、重新生成要再花费）；清除前停掉本书的生成任务；清除后通知书页重绘 |
| FIX-4 | 「重新提取」点了没有反馈，设置区也不收起 | 收起设置，显示提取进度 |
| FIX-5 | 本章标签：跟随阅读位置时显示「跳转到本章」（已在本章，无意义）；看其他章时没有跳转入口 | 只在看其他章时显示「跳转到本章」与「回到正在读的章节」；读者翻到所选章节后自动恢复跟随 |
| FIX-6 | 核心观点的进一步功能正在生成时点另一个按钮：界面切到新按钮但请求被静默丢弃，只显示空结果 | 先停掉正在生成的请求再开始新的；旧请求的回调不再更新界面 |
| FIX-7 | 面板每次翻页重渲染时都同步读取全部章节的伴读缓存文件（本章标签也读） | 全书相关缓存只在「全书」标签读取；本章读前内容随换章 / 标注更新才重读 |
| FIX-8 | 预读卡、回顾卡、「没看懂」卡固定在右侧，被伴读面板（380px）挡住 | 面板打开时这些卡片让到面板左侧 |

## 提醒事项「mentor」列表的一轮修正（2026-11-29）

| # | 问题 | 处理 |
| --- | --- | --- |
| R-1 | 「读者怎么看」页面难看：四类观点挤在细色条里，章节链接是蓝色文字串 | 改为整体印象引言块 + 每类带色点标题与条数 + 每条观点一张浅底卡片（左侧色条）+ 章节以胶囊显示；独立页面去掉折叠箭头与虚线框。章节页的折叠区保持原样式 |
| R-2 | 伴读面板固定 380px | 左边缘可拖动（`mousemove` 节流，至少给书页留 360px，最小 320px），双击恢复默认，宽度存 `aiCompanionPanelWidth`；宽度写到根节点 `--companion-width`，预读卡等浮层随之让位 |
| R-3 | 本章下拉大量重复（PDF 按页切分，每页继承章标题，实测一本 849 页的 PDF 下拉有 849 项） | `chapterGroups.ts`：相邻且同名的文档合并为一章（不相邻的同名节，如每章末的「习题」，保持独立）；下拉按章列出，同章多页时显示「第 n/m 页」；翻到所选章的任一页即恢复跟随 |
| R-4 | 全书与本章分工不清：全书标签底部又有一份章节列表 | 全书标签只保留全书级功能（导读、目标、读者怎么看、全书标注、读书笔记），顶部一句话说明分工；章节切换只在本章标签的下拉里。全书导读的章节地图仍可「打开本章伴读」 |
| R-5 | 伴读只能在面板里用 | 正文入口：① 章节标题旁的「本章伴读」胶囊（只在建过索引、可分析的章节显示，已生成时显示核心观点数；设置 > AI 可关闭；固定版式没有标题元素，不显示）；② 划线菜单底部新增伴读行（辅助阅读 / 知识关联 / 拓展阅读），对任意选中文字在书页旁浮动显示结果（`SelectionCompanion`，与「没看懂」同一位置、互斥），不落盘 |
| R-6 | 划线菜单的自定义没什么用，全书搜索不必放在划线菜单 | 删除自定义入口、自定义对话框与 store 字段，菜单固定为 10 项 / 2 行；去掉「全书搜索」，快捷键 Ctrl+Shift+F 直接搜索选中文字。旧的 `popupOptionOrder` / `popupOptionEnabled` 配置不再读取 |

修改：`readingCompanion`、`companionPanel`、`peerSummaryCard`、`chapterPreview.css`、`explainPanel`、`readingMarksLayer`（抽出 `pageDocs.ts`）、`readingMarksService`（抽出 `runSelectionAction`）、`popupOption`、`popupMenu`、`popupList`、`mouseEvent.ts`、`aiSetting`、`pages/reader`、`useAppStore`；新增 `chapterGroups.ts`（+ 单测）、`pageDocs.ts`、`selectionCompanion/`、`headingHint/`；删除 `dialogs/popupOptionDialog/`。

## v3 阶段 K-A：书籍识别与知识导读（2026-11-30）

设计见 `docs/ai-reading/proactive-companion-design.md` §4（K1 / K2）。模型认识的书不再逐章读原文，直接凭模型对本书的了解生成导读与各章读前内容。

| # | 决策 | 理由 |
| --- | --- | --- |
| K-1 | 打开伴读面板、索引就绪后自动识别本书（一次短调用：书名、作者、出版社、目录、正文开头 500 字），结果存 `identity.json`；没配置 AI 时跳过 | 识别便宜且决定后续走哪条路径，不该让用户先做选择 |
| K-2 | 熟悉度不采信模型自述：要求模型凭记忆给出 3–5 章正文中必然出现的关键词（探针），程序在本地原文中规范化匹配。命中率 ≥ 60% 为 familiar，30–60% 为 partial，否则 unfamiliar；与标题重合的词、过短的英文词不计 | 模型常把同名书、续作混为「认识」；探针能直接测出它对**这一版**是否真的了解 |
| K-3 | 书籍档案一次调用（章节 > 40 时分批），输入只有章节 id、标题、字数和开头 200 字；输出导读 + 每章问题 / 核心观点 / 难点 / 关键术语 + 书外背景，存 `profile.json` | 替代「逐章要点 N 次 + 汇总 1 次」；章节开头用来把模型记忆对齐到本书的实际切分 |
| K-4 | 档案中的导读与 `BookGuide` 同构，写入 `guide.json` 并标 `source: "knowledge"`；`isGuideStale` 对知识导读恒为 false | 预读卡、导读页、阅读目标、回顾卡等现有组件不改即可使用 |
| K-5 | 档案按「章」生成（相邻同名文档合并，PDF 一章多页）；新增 `entryForDoc` / `guideEntryFor`，知识导读下把文档映射到 docIndex 不超过它的最后一个条目 | 不合并时 PDF 的每一页都会成为一个「章节」 |
| K-6 | 伴读来源由识别结果自动决定，「全书」标签新增「伴读来源」卡片：显示识别结果与探针命中率，可手动切换；切到原文模式时删除 `guide.json` 中的知识导读，切回时从 `profile.json` 恢复 | 自动判断可能错；切换不应丢失已生成的档案 |
| K-7 | 不熟悉的书点「生成导读」时不硬写档案，提示并退回原文路径；用户手动选了知识模式时按「了解可能不完整」的提示词生成 | 避免对冷门书编造内容，同时尊重用户选择 |
| K-8 | 来自模型知识的内容统一加「据模型了解」标识；书外背景沿用「书外补充」样式 | 设计 §1.5：读者要能分辨「书里写的」和「模型说的」 |
| K-9 | 档案的说明语言遵守现有「注脚语言」设置；术语保持本书正文的语言 | 与章节标注一致；术语用于后续在原文中定位 |
| K-10 | 识别进行中用户点「生成导读」时，识别完成后接着生成档案，不重复识别 | 打开面板时识别已在后台进行 |

### 实测（《The Origin of Species》Standard Ebooks EPUB，deepseek-v4-pro，2026-11-29）

| 项 | 结果 |
| --- | --- |
| 识别 | 识别为 The Origin of Species by Charles Darwin，genre = argument；探针 14 个词命中 13 个（93%），未命中的「slave-making ants」 |
| 档案 | 23 章全部对齐（前言、附录、版权页正确标为可略读）；20 个核心概念的首次出现章节合理；背景、思想渊源、批评、相关书目齐全 |
| 读前 | 翻到第三章时预读卡显示本章问题、前文概念（可跳转）、「容易卡住的地方 · 据模型了解」 |
| 耗时 | 档案单次调用约 9 分钟（`durationMs` 529,782），主要是 deepseek-v4-pro 长输出慢；接口拿不到花费（$?） |

### 对上游文件的修改

无（只改伴读相关文件）。

### 新增 / 修改的文件

- 新增 `src/utils/aiReading/bookProfile.ts`（+ 单测 18 例）、`bookProfileService.ts`、`components/aiReading/readingCompanion/profileJobText.ts`
- 修改 `bookGuide.ts`（`source` 字段、`entryForDoc` / `guideEntryFor`）、`bookGuideService.ts`（`saveBookGuide` 导出、`deleteBookGuide`、知识导读不过期）、`readingGoals.ts`（预读卡加档案问题与难点、按章映射）、`readingReview.ts`、`readingMarksService.ts`（`profileLanguageLine`）、`prompts.ts`（`bookIdentity` / `bookProfile` 两个可编辑提示词）
- 修改 `readingCompanion`（伴读来源卡片、自动识别、清缓存时停止档案任务）、`bookOverview`（知识模式生成、来源标识、书外背景）、`chapterPreview`、`chapterCompanion`（共用 `loadChapterPreview`）、`aiSetting`（提示词列表）
- `en.json`、`zh-CN.json` 追加 27 条文案

### 已知限制

- 档案单次输出较长，慢模型（实测 deepseek-v4-pro 约 9 分钟）等待久；后续可考虑流式显示进度或拆成「导读 + 各章条目」两次调用。
- 熟悉度阈值只用一本书校准过，需要中文原创、中译本、冷门书再测。
- 按页伴读（K3）、页边注、主动层与互动形式尚未实现。

## v3 阶段 K-B：按页伴读与页边注、问答接入档案（2026-11-30）

设计见 `docs/ai-reading/proactive-companion-design.md` §4（K3 / K5）。知识模式的书不必生成整章标注：读到哪一页，就解读哪一页。

| # | 决策 | 理由 |
| --- | --- | --- |
| KB-1 | 书页左下角「解读本页」入口，只在知识模式的书上显示；点一下才调用，不自动生成 | 设计中的主动触发属于后面的 P 阶段；这一阶段先确认按页解读本身有用 |
| KB-2 | 输入只有当前可见段落（`getVisibleParagraphs`：与可见区域相交的最内层块元素；固定版式取整页），加上书籍档案里本章的问题、观点、难点、全书主线和前文概念；上限 4000 字，可见文字少于 120 字的页不提供 | 一次短调用；双栏、跨章时以可见文字最多的章节为准 |
| KB-3 | 页边注在章节标注三类之外新增 `callback`（回指前文概念）：只能指向首次出现章节早于本章的档案概念，卡片可跳回该章 | 设计 §4 K3；「前文定义的概念忘了」是 v2 调研里最常见的卡点 |
| KB-4 | quote 必须在本页段落中核对，未定位的直接丢弃（不同于章节标注的「标为未定位」） | 页边注要画在书页上，定位不到就无处可画 |
| KB-5 | 缓存 `pages/<docIndex>.json`，按页文字指纹索引；书页按章汇总已生成页的注释并去重（同一段落在不同分页下会落在不同的页里）；每章最多 60 页 | 换字号、换版式后已有注释仍能画出 |
| KB-6 | 页边注只在知识模式、且本章没有原文标注时绘制；与伴读标注共用「书页标注」开关；切换伴读来源时立即重绘 | 原文标注更可靠，优先 |
| KB-7 | 知识模式下，全书问答、「没看懂」、核心观点追问的提示词多一个 `<book_background>` 块（主线、本章要点、前文概念），并明确它不是原文：据此作答的内容要按书外补充标出，不能当出处引用 | 让模型能联系前后文，又不破坏出处核对 |
| KB-8 | 「没看懂」第 4 层「回到前文」：从档案中找出选中文字依赖的前文概念（选中文字中出现的优先，其次本章关键术语），作为额外检索词，并在提问中点明首次出现的章节 | 检索直接命中概念的定义处；原文模式行为不变 |
| KB-9 | 说明语言设置拆到 `companionLanguage.ts`；`readingMarksService` 原样再导出 | 书籍档案、按页伴读都要用，避免循环依赖 |
| KB-10 | 新增可编辑提示词 `pageBrief`；设置 > AI 新增开关「在书页上显示『解读本页』入口」 | |

### 实测（《The Origin of Species》第三章第一屏，deepseek-v4-pro，2026-11-30）

| 项 | 结果 |
| --- | --- |
| 本页位置 | 「第三章开头的导入：从上一章的个体变异谈起，指出变异只是必要前提……把问题导向生存斗争，并再次定义自然选择」 |
| 页边注 | 5 条全部在原文中定位：核心观点 2、术语 1（co-adaptations）、难点 1（Spencer 的 Survival of the Fittest）、回指 1（incipient species → 第二章，卡片可跳转） |
| 耗时 | 约 50 秒 |
| 问答背景 | `prepareQa` 的提示词含 `<book_background>`；依赖概念：选中「incipient species …」时得到 incipient species@第二章；无依赖时为空 |
| 来源切换 | 改为逐章读原文：入口与页边注立即消失；改回后恢复 |

### 新增 / 修改的文件

- 新增 `src/utils/aiReading/pageBrief.ts`（+ 单测 9 例）、`pageBriefService.ts`、`pageMarksRenderer.ts`、`companionLanguage.ts`；`components/aiReading/pageBrief/`
- 修改 `pageDocs.ts`（`getVisibleParagraphs`）、`bookProfile.ts`（`buildProfileBackground`、`dependentConcepts`，+ 单测 4 例）、`bookQa.ts`（`background`，+ 单测 1 例）、`bookQaService.ts`（知识模式背景、`extraQuery`）、`explainService.ts`（第 4 层依赖概念）、`readingMarksService.ts`（语言设置拆出）、`prompts.ts`
- 修改 `readingMarksLayer`（页边注渲染与卡片、回指样式）、`readingCompanion`（切换来源时通知书页、清缓存时停止按页任务）、`pages/reader`（挂载入口）、`aiSetting`（开关与提示词）
- `en.json`、`zh-CN.json` 追加 10 条文案

### 已知限制

- 慢模型下单页约 50 秒，读者通常已经翻页；生成完成后回到该页才能看到结果（入口按页文字匹配）。可考虑预生成下一页，或换用更快的模型。
- 只在一本英文 EPUB 的流式排版上实测；分页排版、PDF、中文书尚未验证 `getVisibleParagraphs` 的可见区域判断。
- 主动触发（停留、快翻等）留到 P 阶段。

## v3 阶段 P：书页主动层（2026-11-30）

设计见 `docs/ai-reading/proactive-companion-design.md` §5。伴读从「点了才有」变成「读者需要时主动出现」，但只用一个可关闭的小气泡，且受档位、上限、自适应降档与每日预算约束。

| # | 决策 | 理由 |
| --- | --- | --- |
| P-1 | 信号只实现三种：停留过久、快速翻页、回翻。「进入新章」「读完一章」沿用现有预读卡、章末提示；「反复选中」未做 | 新章 / 章末已有组件；反复选中需要改 `mouseEvent.ts` 的选中处理，收益未验证，留到试用后 |
| P-2 | 停留阈值 = 本书近 20 页有效停留中位数 × 2.5（积极档 1.8），且不低于 45 s（积极档 30 s）；样本不足 5 页时用下限 × 2。窗口失焦、页面隐藏或 3 分钟无操作时暂停计时；单次计时最多计入 10 s | 用个人速度而非固定值；离开、休眠不算卡住 |
| P-3 | 「有操作」的判断并入阅读器现有的节流 `mousemove` handler（外层窗口与 iframe 两处）和翻页回调，不新挂监听器 | AGENTS.md：高频事件复用现有节流 handler |
| P-4 | 停留过久：先出通用气泡，再在预算内取本页伴读（有缓存直接用），回来后把气泡改成「这一页在讲 {role}」；「拆开看看」交给「没看懂」分层解释，解释对象取本页难点 > 核心观点 > 最长段 | 气泡不用等 AI；解释直接定位到本页最可能卡住的句子 |
| P-5 | 快速翻页（只在积极档）：30 s 内连续向前 ≥ 3 页；取翻到的页的伴读，可略读则提示略读，有核心观点则提示放慢，否则不打扰；同一串快翻只提示一次 | 设计 §5.2；快翻提示最容易打扰，默认档不开 |
| P-6 | 回翻：回到 5 分钟内到过的最远位置之前 ≥ 2 页，或跳回更早的章；在回翻前那一页的文字里找导读概念（首次出现在更早章节、且不是读者当前所在章），提示「在找 X 吗？它首次出现在第 N 章」+ 跳转。不调用 AI | 档案概念 + 本地匹配即可；英文概念短于 4 个字母不匹配（use、law 无区分度） |
| P-7 | 档位 `aiProactiveLevel`：未设置时按识别出的类型决定（叙事类 quiet，其余 normal）；quiet 不出气泡 | 设计 §5.4 与开放问题 4：默认适中，小说默认安静 |
| P-8 | 每章 ≤ 3 个气泡、间隔 ≥ 3 分钟；连续 3 个气泡被关闭或自动收起后没找回，本次打开期间降一档并提示一次；换章时上一章的气泡收掉 | 设计 §5.4 |
| P-9 | 每日预算 `aiProactiveDailyBudget`（默认 $0.2）：通用接口拿不到花费，每次主动触发的按页伴读按 $0.005 估算计入；超出后只用缓存。今日花费显示在设置页 | 设计 §5.4；花费无法精确取得，用设计中的单次上限估算偏保守 |
| P-10 | 只在知识模式、配置了 AI 的书上触发停留与快翻；回翻只依赖导读概念，原文模式有导读时也生效 | 停留 / 快翻需要按页伴读（K3） |

### 对上游文件的修改

- `pages/reader`：挂载 `ProactiveBubble`；现有节流 `mousemove` handler 中调用 `markReaderActivity()`（各一行）

### 新增 / 修改的文件

- 新增 `src/utils/aiReading/readingSignals.ts`（+ 单测 9 例）、`proactiveRules.ts`（+ 单测 10 例）、`proactiveService.ts`；`components/aiReading/proactiveBubble/`
- 修改 `aiSetting`（主动伴读档位、每日预算与今日花费）
- `en.json`、`zh-CN.json` 追加 19 条文案

### 已知限制

- 尚未在真书上试用（阅读 1 小时的气泡次数、展开率、停留误判），阈值都是设计初值。
- 页码来自引擎 `getProgress().currentPage`；滚动模式下页码不变时，回翻只能按章判断。
- 「反复选中」信号与 I-A（章末小测、预测对照）尚未实现。

## v3 阶段 I-A：章末小测与预测对照（2026-11-30）

设计见 `docs/ai-reading/proactive-companion-design.md` §6 I1 / I2。

| # | 决策 | 理由 |
| --- | --- | --- |
| IA-1 | 小测与预测题随书籍档案一次生成：每章条目新增 `quiz`（0–3 题，单选 / 判断）与 `predict`（问题 + 2–3 个选项 + 作者的回答），展示时零调用。档案版本号不变：旧档案没有这两个字段时照常使用，只是不出题；重新生成导读后才有 | 不让已生成的档案失效（档案单次调用可能要几分钟） |
| IA-2 | 程序整理：选项去重（按答案文字重新定位下标）、答案下标无效或选项少于 2 个的题丢弃；小测短引必须在本章原文中核对，核对不到就不带 | 原文短引可跳转，必须真实存在 |
| IA-3 | 提示词明确「考核心与易误解处，不考细节记忆」并给反例；叙事类只考已读情节、预测问情节走向；工具书不出题（提示词要求留空，前端也过滤） | 设计 §6 I2、§6.0 |
| IA-4 | 预测放在进章预读卡里，替代原来的「本章要回答」一行（避免重复）；默认点选项，可「写我自己的」 | 设计 §10 开放问题 6：选项门槛低 |
| IA-5 | 读完一章（向后翻进紧邻的下一章，PDF 一章多页时须离开本章）弹出章末卡片：「你的预测 vs 作者的回答」（只在做过预测时）+ 小测 + 复述入口。每章只弹一次（记在 `interactions.json` 的 `endSeen`）；不打分、不记对错，反馈只说「和作者的看法一致 / 不同」+ 解释 | 设计 §6 I2：不制造考试感 |
| IA-6 | 章末卡片与下一章预读卡在同一位置：章末卡片打开时预读卡等它关闭再出现；章末提示 toast（FR-SUM-08）此时不再出现（卡片里已有复述入口）。为此章末卡片在阅读器中先于两者挂载，先收到翻页事件 | 避免两张卡叠在一起、同一时刻两个入口 |
| IA-7 | 只在知识模式提供；设置 > AI 新增开关 `aiQuizEnabled`（默认开） | 原文模式的小测需要扩展 `readingMarks` Schema，留到试用后 |

### 对上游文件的修改

- `pages/reader`：挂载 `ChapterEndCard`，并调整 AI 组件的挂载顺序

### 新增 / 修改的文件

- 新增 `src/utils/aiReading/interactions.ts`（+ 单测 8 例）、`interactionsService.ts`；`components/aiReading/chapterQuiz/`、`chapterEndCard/`
- 修改 `bookProfile.ts`（Schema、整理、叙事 / 工具书提示、花费估算，+ 单测 1 例）、`prompts.ts`（出题要求）、`guideNav.ts`（章末卡片打开状态）、`chapterPreview`（预测）、`chapterEndPrompt`（让位）、`aiSetting`（开关）
- `en.json`、`zh-CN.json` 追加 12 条文案

### 已知限制

- 未在真书上验证题目质量（是否考到核心而非细节）与预测对照是否有意思；需要先重新生成一本书的档案。
- 档案输出变长（估算每章多约 0.2k 字），慢模型下生成时间会进一步增加。
- 原文模式没有小测与预测。

## v3 阶段 I-B：本章论证树（2026-12-01）

设计见 `docs/ai-reading/proactive-companion-design.md` §6 I3。先做论证树；人物关系图 / 时间线留到试用后。

| # | 决策 | 理由 |
| --- | --- | --- |
| IB-1 | 论证树 = 总主张 → 分论点（≤ 6）→ 理由（每个 ≤ 4）→ 证据 / 例子（每条 ≤ 4），放在伴读面板「本章」标签的读前区，替代原「论证骨架」下的主张段列表（角色计数保留） | 原列表只列主张段开头，看不出理由与证据怎么挂在主张下 |
| IB-2 | 原文模式：由章节标注的段落角色在本地组装，不调用 AI、不缓存。主张段开新节点，理由挂在当前主张下，证据挂在最近的理由下（没有理由时挂主张），铺垫忽略，第一个主张之前的理由 / 证据丢弃 | 已有 `roles` 数据，组装即可；原文段落可直接跳转 |
| IB-3 | 知识模式：点「画出论证树」才生成（一次短调用）。输入只有全书主线、档案中本章的问题与核心观点、本章开头 300 字；每个节点附原文短引，程序在本章原文中核对，核对不到的清空——节点保留但不可点 | 设计 §6 I3：没有定位的节点不可点；论证树不是每章都需要，不随档案批量生成 |
| IB-4 | 两者都有时用原文模式的结果 | 原文标注读过原文，更可靠（与 KB-6 一致） |
| IB-5 | 缓存 `structure/<docIndex>.json`，带本章文字指纹，索引重建后失效；清除本书 AI 缓存时一并停止进行中的生成 | 与按页伴读一致 |
| IB-6 | 渲染用嵌套列表 + CSS 竖线 / 横线，分论点可折叠；不引入图形库 | 设计 §6 I3 |
| IB-7 | 新增可编辑提示词 `argumentTree`；叙事类把情节推进当主张、人物动机当理由、关键情节当证据，且不透露本章之后的内容 | 叙事类的人物关系图未做前，先让论证树对小说也有用 |

### 对上游文件的修改

无（只改伴读相关文件）。

### 新增 / 修改的文件

- 新增 `src/utils/aiReading/argumentTree.ts`（+ 单测 5 例）、`argumentTreeService.ts`；`components/aiReading/argumentTree/`
- 修改 `chapterCompanion`（接入论证树、去掉主张段列表）、`readingCompanion`（清缓存时停止论证树生成）、`readingCompanion.css`（删去 `.ai-rc-claim`）、`companionLanguage.ts`、`prompts.ts`、`aiSetting`（提示词列表）
- `en.json`、`zh-CN.json` 追加 5 条文案

### 已知限制

- 未在真书上验证：知识模式的短引定位率、原文模式组装出的层级是否合理（段落角色只有线性顺序，「证据挂最近理由」是近似）。
- 人物关系图 / 时间线（叙事类）、浮动卡片里的结构图未做。

## v3 阶段 I-C：问作者与观点交锋（2026-12-01）

设计见 `docs/ai-reading/proactive-companion-design.md` §6 I4 / I5。

| # | 决策 | 理由 |
| --- | --- | --- |
| IC-1 | 入口放在核心观点旁：伴读面板本章标注的核心观点追问行、书页标注的核心观点注脚卡片、知识模式页边注的核心观点卡片，各加「问作者」「观点交锋」 | 设计 §6 I4 / I5：都围绕一条具体主张，而不是泛泛问全书 |
| IC-2 | 结果在书页右侧浮动卡片显示（与「没看懂」、划选伴读同一位置，互斥），两种模式可在卡片里切换 | 不必打开面板；与现有浮卡交互一致 |
| IC-3 | 问作者复用全书问答：同样的检索、知识模式背景与 `<sources>` 出处核对，只是系统提示换成可编辑的 `askAuthor`（`prepareQa` 新增可选 `systemPrompt`，格式规则不变）。每条回答下标注「这是模型模拟的作者观点」；作者时代之后的知识只能作为书外补充；书中没有回应的要承认 | 设计 §6 I4：复用流式与出处核对；不让模型替作者编造论证 |
| IC-4 | 问作者支持连续追问（卡片打开期间保留问答记录），不落盘 | 与读者的具体问题强相关，和划选伴读一致 |
| IC-5 | 观点交锋：一次短调用列出 1–3 条反驳（谁 + 要点），知识模式下把档案中的「主要批评」作为参考；要求只列真实存在的思想家 / 学派，没有就返回空。同一人去重。每张卡片下「作者会怎么回应？」为一次流式调用（同 IC-3） | 设计 §6 I5 |
| IC-6 | 交锋与作者回应存 `debates.json`，按主张文字指纹索引；重新生成交锋后，旧的回应若对应的反驳已变则不写回 | 交锋与具体问题无关，值得缓存；避免回应挂错卡片 |
| IC-7 | 按书籍类型：问作者不用于教材、交锋不用于叙事类、工具书都不显示；原文模式没有识别结果时都显示。叙事类的问作者可以问角色，限于角色截至当前章所知 | 设计 §6.0 表格 |
| IC-8 | 交锋卡片标明「来自学界与思想史，不是读者评论」，配色与读者视角（豆瓣）区分 | 设计 §6 I5：与 E3「读者争议」区分来源 |

### 对上游文件的修改

- `pages/reader`：挂载 `AuthorCard`

### 新增 / 修改的文件

- 新增 `src/utils/aiReading/authorDebate.ts`（+ 单测 5 例）、`authorDebateService.ts`；`components/aiReading/authorCard/`（含 `AuthorActions` 入口）
- 修改 `bookQaService.ts`（`systemPrompt`）、`prompts.ts`（`askAuthor`、`debate`）、`companionLanguage.ts`、`guideNav.ts`（`requestAuthor`）、`explainPanel` / `selectionCompanion`（互斥）、`chapterCompanion`、`readingMarksLayer`（入口）、`aiSetting`（提示词列表）
- `en.json`、`zh-CN.json` 追加 11 条文案

### 已知限制

- 未在真书上验证回答是否贴合作者立场、交锋是否有信息量、反驳中的人名是否真实（只能靠提示词约束，无法程序核对）。
- 「交锋」的花费没有计入主动层每日预算（都是读者主动点击触发）。

## 伴读面板精简与正文并排（2026-12-01）

用户反馈：面板打开后不知道该看哪里，没有重点；面板浮在正文上，遮住了正文。只改布局与入口，**不改数据、缓存和 AI 调用**。

| # | 决策 | 理由 |
| --- | --- | --- |
| UI2-1 | 伴读面板与正文并排：面板宽度写入 `reader.companionInset`，`getRightPanelInset` 取停靠面板与伴读宽度的较大值，正文、纸张栏、顶栏标题、侧边工具栏、背景都按它让位；正文重排沿用 AI 侧边栏停靠的快照 + 重排流程 | 复用已有的右侧让位与重排，不另写一套；面板去掉浮层阴影，改为分隔线 |
| UI2-2 | 拖动面板宽度时不重排，松开后按最终宽度重排一次 | 每次重排都要重新渲染书页 |
| UI2-3 | 「本章」去掉 ①读前 ②读中 ③读后 三段编号和每段说明；顺序改为：本章重点卡（核心主张 / 本章回答的问题 + 核心 / 可略读）→ 生成按钮或标注列表 → 三个默认折叠的区块（读前准备、论证结构、读后） | 首屏只留一件最重要的事和读书时最常用的标注；其余按需展开。折叠区标题带条数，换章时折叠状态重置 |
| UI2-4 | 去掉「论证骨架」的段落角色计数（论证树已经展示结构）和生成按钮上方的字数 / 段落数 | 信息量低，分散注意力 |
| UI2-5 | 「全书」首屏只留全书导读（主入口，突出显示）、阅读目标、读者怎么看；伴读来源、全书标注、导出读书笔记收进「更多」折叠区，全书标注运行中时折叠标题旁显示进度 | 后三项是低频操作；去掉页首的说明文字 |
| UI2-6 | 面板内容按**面板宽度**而不是窗口宽度自适应：`companion-panel-body` 设为容器（`container: companion`），全书导读在面板 ≥ 560px 时章节地图改为多列卡片、主线限制行宽；窄面板保持单列 | 面板可拖宽，原样式只是把文字拉成很长的行，拖动后看起来「没反应」 |

修改：`bookOverview`（含 CSS）、`companionPanel.css`、`useAppStore`（`companionInset`）、`utils/common.ts`（`getRightPanelInset`）、`viewer`、`pages/reader`、`readerTopToolbar`、`pageWidget`、`companionPanel`、`chapterCompanion`、`readingCompanion`（含 CSS）；`en.json` / `zh-CN.json` 新增 3 条、删除 8 条不再使用的文案。

### 已知限制

- 未在 Electron 里实际打开验证：面板打开 / 关闭 / 拖宽时正文的重排效果，以及双页模式、PDF 等固定版式下的让位。

## 阅读器入口主次调整（2026-12-01）

用户反馈：朗读用得少，伴读入口不够显眼。只调整入口位置，不改功能。

| # | 决策 | 理由 |
| --- | --- | --- |
| EN-1 | 右侧工具栏顺序改为：伴读 → 目录 → 笔记 → 设置 → 问 AI → 更多；伴读按钮用品牌色底，面板打开时实心高亮 | 伴读是核心功能，放在最上面并与普通工具区分 |
| EN-2 | 朗读、白天 / 黑夜切换从工具栏移入「更多」（与翻译、阅读模式、页面宽度、全屏并列） | 朗读需求不大；昼夜切换在设置里也有 |
| EN-3 | 划线菜单：伴读行（辅助阅读 / 知识关联 / 拓展阅读）从底部移到顶部，标题与按钮用品牌色；词典、网上搜索、朗读文字、从此朗读标为次要，默认收进「更多」，点开后显示，可「收起」 | 划线后最先看到伴读；主区只留记笔记、高亮、翻译、复制、问 AI、没看懂 |

修改：`readerTopToolbar`（含 CSS）、`constants/popupList.tsx`（`secondary`）、`popupOption`（含 CSS）。未新增文案（复用「更多」「收起」「朗读」）。

## 伴读图标改用 Mentor 标志（2026-12-01）

| # | 决策 | 理由 |
| --- | --- | --- |
| ICON-1 | `.icon-companion` 不再使用 Lucide 的 `file-text-sparkles`，改为 Mentor 标志的单色版：翻开的书 + 上方四角星芒（取自 `mentor-mark-*.png` 的构图） | 让伴读在工具栏、书页按钮、划线菜单、气泡里都以产品自己的标志出现 |
| ICON-2 | 图标仍走 mask + `currentColor`，尺寸与描边（1.75）与其余图标一致；星芒为实心，书本描边缩放到 1.75 视觉粗细 | 单色可随主题与高亮状态变色，不用为深浅色各准备图片 |
| ICON-3 | 生成脚本新增 `CUSTOM_ICONS`：品牌图标直接内联 SVG，不依赖 Lucide 目录；`companion` 映射到它，重新生成时不会被覆盖 | `icons.css` 是自动生成的，改动必须能从脚本复现 |
| ICON-4 | 伴读面板标题前加同一标志（20px，品牌色） | 面板第一眼就能看出是 Mentor 的伴读 |

修改：`assets/styles/icons.css`、`scripts/generate-icons.mjs`、`companionPanel`（含 CSS）。文案无变化。

## 划线菜单：伴读组与「没看懂」合并（2026-12-01）

| # | 决策 | 理由 |
| --- | --- | --- |
| SEL-1 | 划线菜单顶部的伴读功能改为与其它选项同样的「图标 + 文字」格子：没看懂 / 知识关联 / 拓展阅读，单独一行，下方一条分隔线；不再用彩色文字胶囊 | 风格统一；靠位置与分隔线表示它们是一组，而不是靠特殊样式 |
| SEL-2 | 去掉「辅助阅读」：它的提示词（通俗说明 + 关键术语 + 论证步骤 + 例子）与「没看懂」前三层（换个说法 / 举个例子 / 拆推理步骤）实质重复，且「没看懂」可以逐层展开、随时停，第 4 层还会回原文找出处 | 同一份内容不需要两个入口；保留功能更完整的那个 |
| SEL-3 | 「知识关联」「拓展阅读」保留：前者覆盖前后文关系与学科知识（超出「没看懂」第 4 层只查前文的范围），后者是推荐书目，两者都不重复 | 合并的是重复项，不是把功能砍掉 |
| SEL-4 | 伴读面板里核心观点的「辅助阅读」保留（面板里没有「没看懂」，不构成重复） | 面板是一次性给出结果的场景，逐层展开的浮动卡片不适合放这里 |
| SEL-5 | 「拓展阅读」图标用 book-search，「知识关联」用 share | 书库图标在 20px 下像条形码；share（三点相连）更像关联 |

修改：`popupOption`（含 CSS）。无新增文案。

## 问 AI / 没看懂 / 问作者：保存、标记与重新生成（2026-12-01）

| # | 决策 | 理由 |
| --- | --- | --- |
| SA-1 | 三类生成内容统一存 `<数据目录>/ai-reading/<bookKey>/answers.json`，一条记录 = 生成依据（anchor 原文短引）+ 若干轮问答；「没看懂」每层、「问作者」每次追问、「问 AI」每次带划词的提问各记一轮 | 同一条记录便于一起读取和重新生成；沿用 ai-reading 目录，清除本书 AI 缓存时一并清掉 |
| SA-2 | 记录 id = kind + docIndex + 规范化锚点（NFKC、小写、去空白与标点）的哈希；同一段文字重复提问追加轮次，不新建 | 位置或措辞里的空白、大小写、全半角差异不影响命中 |
| SA-3 | 书页标记用 CSS Custom Highlight API 画 1px 低透明度点线（`rgba(110,130,160,.45)`），不改 DOM、不换字色、不加底色，优先级低于章节标注；随「在书页上显示」开关一起关闭 | 只提示「这里有存下来的回答」，尽量不干扰阅读；与现有标注同一套机制 |
| SA-4 | 点击标记弹出「已保存的回答」卡片：显示生成依据原文、各轮内容与出处，每轮可「重新生成」，整条可删除 | 不必重新打开三个面板就能再看；重新生成只替换该轮 |
| SA-5 | 重新生成与首次生成走同一路径：没看懂按层重跑（前面已完成的层作为对话历史），问作者复用 `askAuthor`，问 AI 复用 `prepareQa` + 全书检索与出处核对 | 结果一致，不会因为重生成而降低质量 |
| SA-6 | 「没看懂」再次打开同一段文字时直接读取已保存的各层，不再调用模型；面板里给「重新生成」（删掉旧记录后从第 1 层重跑）。「问作者」同样恢复已保存的问答，并在每条回答下补「重新生成」 | 满足「下次打开直接读取」，同时保留重新生成 |
| SA-7 | 问 AI 仍保留原有按书的对话记录（`aiAskHistory`）；只有带划选文字的回答才额外写一条带锚点的记录，整章 / 整书提问不锚定段落 | 避免给整章画一个覆盖全文的标记 |
| SA-8 | 锚点不足 4 个有效字、或在本页定位不到时不画标记；内容仍保存在 answers.json | 短词（如「是的」）在任何文本里都能命中，画了没有意义 |

修改：新增 `savedAnswers`（+ 单测 7 例）、`savedAnswersService`、`savedAnswersRenderer`、`savedAnswersRegen`、`components/aiReading/savedAnswerCard`；修改 `readingMarksLayer`、`explainPanel`、`authorCard`、`popupAssist`；`en.json` / `zh-CN.json` 新增 1 条。

### 已知限制

- 未触发真实模型调用做端到端验证（避免产生费用）：标记显示、点击打开卡片、「没看懂」读取已保存内容已在 Electron 中用预置数据验证；重新生成按钮存在，但未实际跑通一次。
- answers.json 仍只在本机，不随云同步 / 备份；换设备仍读不到（与其余 AI 缓存一致）。
