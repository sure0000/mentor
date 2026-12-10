// AI 荐书 agent 宿主：在主进程里跑 pi-agent-core 的 agent 循环。
//
// 分工：
// - 主进程只负责「模型 + agent 循环 + 会话」，以及只有主进程能做的本地读取；
// - 书城检索、本地书库、笔记、想读清单在渲染端（已有抓取策略与数据库封装），
//   通过 tool-request / agent-tool-result 往返，避免把解析逻辑重复一份。
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const scan = require("./scan");
const history = require("./history");

const MAX_TOOL_CALLS_PER_TURN = 24;
const MAX_MESSAGES_KEPT = 60;
const TOOL_TIMEOUT_MS = 45_000;
// 工具参数与返回值回显给界面的长度上限，避免把整块数据塞进日志面板
const MAX_ECHO = 600;
const clip = (value, limit = MAX_ECHO) => {
  const text = typeof value === "string" ? value : JSON.stringify(value ?? "");
  return text.length > limit ? text.slice(0, limit) + "…" : text;
};

// providerId -> pi-ai 的 api 类型；其余一律按 OpenAI 兼容的 /chat/completions 处理
const API_BY_PROVIDER = {
  anthropic: "anthropic-messages",
  claude: "anthropic-messages",
  google: "google-generative-ai",
  gemini: "google-generative-ai",
  mistral: "mistral-conversations",
};

let piPromise = null;
const loadPi = () => {
  if (!piPromise) piPromise = import("@mariozechner/pi-agent-core");
  return piPromise;
};

/** @type {Map<string, {agent: any, key: string, grants: any, state: any}>} */
const sessions = new Map();
/** 渲染端工具请求：requestId -> {resolve, reject, timer} */
const pendingTools = new Map();

const buildModel = (backend) => {
  const api = API_BY_PROVIDER[backend.providerId] || "openai-completions";
  return {
    id: backend.modelId,
    name: backend.modelId,
    api,
    provider: backend.providerId || "custom",
    baseUrl: String(backend.endpoint || "").replace(/\/+$/, ""),
    // 允许解析供应商返回的 reasoning_content；是否真的会返回由端点决定
    reasoning: true,
    input: ["text"],
    cost: { input: 0, output: 0, cacheIn: 0, cacheOut: 0 },
    contextWindow: 128000,
    maxTokens: 8192,
    // 向 OpenAI 兼容端点声明兼容性：不发 developer 角色与 reasoning_effort，
    // 避免不支持这些参数的网关直接 400
    ...(api === "openai-completions"
      ? { compat: { supportsDeveloperRole: false, supportsReasoningEffort: false } }
      : {}),
  };
};

const SYSTEM_PROMPT = `你是 Mentor 书城里的选书顾问，帮用户找到他现在真正想读的书。

可以调用的工具（需要时自己判断，没有固定顺序）：
- search_books / get_book_detail：豆瓣、Goodreads 的书目检索与详情
- library_lookup / notes_lookup / want_to_read：用户的书库、笔记和想读清单
- scan_folder / read_browser_history / read_clipboard：本地目录、浏览记录、剪贴板，需要用户授权

用什么上下文由你决定：书库、笔记、本地目录都可能有用，也可能都不需要。只读你判断有帮助的部分，不要为了走流程而调用工具。

几条底线：
- 至少基于用户书架和本机信息（书库、笔记、本地书目录等）推测他可能想读什么，以及哪些书对他有帮助、能拓展他的眼界与深度，不要只做泛泛的热门推荐。
- 不要编造书名、作者、评分或链接；不确定就用 search_books 确认。
- 推荐理由要具体，落到用户的阅读记录、笔记或他提出的问题上，不写通用推荐语。
- 最终书单用 present_books 交付：intro 一两句话讲整体思路，每本书一条具体理由。
- 用用户提问的语言回答，语气像一位读过很多书的书店朋友：具体、克制、不说套话。`;

// 由渲染端执行的工具：这里只声明 schema，真正实现见 src/utils/agent/localTools.ts
const BRIDGE_SPECS = [
  {
    name: "search_books",
    label: "检索书城",
    description:
      "在豆瓣或 Goodreads 检索真实存在的书。返回书名、作者、评分、评分人数、封面、链接，以及是否已在想读清单。不确定书目是否存在时用它确认。",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "检索词。中文书用书名或作者，外文书用英文书名" },
        source: {
          type: "string",
          enum: ["douban", "goodreads"],
          description: "豆瓣用于中文书，Goodreads 用于外文书，默认 douban",
        },
        limit: { type: "number", description: "返回条数 1-10，默认 6" },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: "get_book_detail",
    label: "查看书目详情",
    description: "读取一本书的简介、出版社、出版年、ISBN 和评分。",
    parameters: {
      type: "object",
      properties: {
        url: { type: "string", description: "search_books 返回的书目链接" },
        source: { type: "string", enum: ["douban", "goodreads"] },
      },
      required: ["url"],
      additionalProperties: false,
    },
  },
  {
    name: "library_lookup",
    label: "查看我的书库",
    description:
      "查看用户本机书库。可按关键词过滤书名/作者，返回书名、作者、格式、阅读进度。不带关键词时返回最近在读和最常读的作者。",
    parameters: {
      type: "object",
      properties: {
        keyword: { type: "string", description: "书名或作者关键词，可省略" },
        limit: { type: "number", description: "返回条数 1-30，默认 12" },
      },
      required: [],
      additionalProperties: false,
    },
  },
  {
    name: "notes_lookup",
    label: "查看我的笔记",
    description: "查看用户的笔记和划线，可按关键词过滤。用来判断用户真正在意的问题。",
    parameters: {
      type: "object",
      properties: {
        keyword: { type: "string", description: "关键词，可省略" },
        limit: { type: "number", description: "返回条数 1-20，默认 8" },
      },
      required: [],
      additionalProperties: false,
    },
  },
  {
    name: "want_to_read",
    label: "想读清单",
    description: "查看想读清单，或把一本书加入/移出想读清单。",
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["list", "add", "remove"] },
        book: {
          type: "object",
          description: "action 为 add/remove 时必填，字段来自 search_books 的结果",
          properties: {
            title: { type: "string" },
            author: { type: "string" },
            url: { type: "string" },
            coverUrl: { type: "string" },
            rating: { type: "number" },
            source: { type: "string", enum: ["douban", "goodreads"] },
          },
          required: ["title"],
          additionalProperties: false,
        },
      },
      required: ["action"],
      additionalProperties: false,
    },
  },
];

// 书名归一化：模型转述书名时常带书名号、副标题或全半角差异
const normalizeTitle = (title) =>
  String(title || "")
    .toLowerCase()
    .replace(/[《》〈〉「」『』"'\s:：·•\-—_,，.。()（）\[\]]/g, "")
    .replace(/[（(].*?[）)]/g, "")
    .slice(0, 80);

const labelOf = (name) => {  const spec = BRIDGE_SPECS.find((item) => item.name === name);
  if (spec) return spec.label;
  if (name === "scan_folder") return "查看本地书目";
  if (name === "read_browser_history") return "查看浏览偏好";
  if (name === "read_clipboard") return "查看剪贴板";
  if (name === "present_books") return "交付书单";
  return name;
};

const summarize = (name, details) => {
  const data = details || {};
  if (name === "search_books") {
    const count = Array.isArray(data.books) ? data.books.length : 0;
    return count ? `找到 ${count} 个候选项` : "没有找到匹配的书";
  }
  if (name === "get_book_detail") return data.title ? `已读取《${data.title}》的简介` : "已读取详情";
  if (name === "library_lookup") return `书库 ${data.total ?? 0} 本，返回 ${data.books?.length ?? 0} 条`;
  if (name === "notes_lookup") return `笔记 ${data.total ?? 0} 条，返回 ${data.notes?.length ?? 0} 条`;
  if (name === "want_to_read") {
    if (data.action === "list") return `想读 ${data.books?.length ?? 0} 本`;
    return data.added ? "已加入想读" : "已更新想读清单";
  }
  if (name === "present_books") return `交付 ${data.items?.length ?? 0} 本书`;
  if (name === "scan_folder") return `${data.totalFiles ?? 0} 个文件`;
  if (name === "read_browser_history") return `${data.topDomains?.length ?? 0} 个域名`;
  if (name === "read_clipboard") return `${String(data.text || "").length} 字`;
  return "";
};

const makeTool = (state, spec) => ({
  name: spec.name,
  label: spec.label,
  description: spec.description,
  parameters: spec.parameters,
  // 书源抓取有站点限速，工具串行执行，轨迹顺序也更好读
  executionMode: "sequential",
  execute: async (toolCallId, params) => {
    state.toolCalls += 1;
    if (state.toolCalls > MAX_TOOL_CALLS_PER_TURN) {
      throw new Error("本轮工具调用已达上限，请直接用现有信息交付结果");
    }
    const args = params || {};
    const details = await runTool(state, spec.name, args);
    return {
      content: [{ type: "text", text: JSON.stringify(details) }],
      details,
    };
  },
});

const requestFromRenderer = (state, tool, args) =>
  new Promise((resolve, reject) => {
    const requestId = crypto.randomUUID();
    const timer = setTimeout(() => {
      pendingTools.delete(requestId);
      reject(new Error(`工具 ${tool} 超时`));
    }, TOOL_TIMEOUT_MS);
    pendingTools.set(requestId, {
      resolve: (payload) => {
        clearTimeout(timer);
        pendingTools.delete(requestId);
        if (payload && payload.ok) resolve(payload.data);
        else reject(new Error((payload && payload.error) || "工具执行失败"));
      },
      reject: (error) => {
        clearTimeout(timer);
        pendingTools.delete(requestId);
        reject(error);
      },
    });
    state.emit({ type: "tool-request", sessionId: state.sessionId, requestId, tool, args });
  });

// 已获用户确认的目录（按绝对路径）。一次授权在整个应用生命周期内有效，
// 换目录会重新询问；拒绝不缓存，下次仍会问。
const approvedFolders = new Set();

/** 本机常用目录视为用户已同意，不再弹窗；只有新增目录才需要确认 */
const isDefaultRoot = (root) => {
  if (typeof root !== "string" || !root) return false;
  const target = path.resolve(root);
  return Object.values(defaultRoots()).some((dir) => path.resolve(dir) === target);
};

/** 原生确认框：只展示目录名，不展示完整路径 */
const askFolderApproval = async (root) => {
  const { dialog, BrowserWindow } = require("electron");
  if (!dialog) return false;
  const options = {
    type: "question",
    buttons: ["允许读取", "拒绝"],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
    message: `允许 AI 查看「${path.basename(root) || "所选目录"}」里的书目吗？`,
    detail: "只会统计电子书格式和少量书名，不读取文件内容，也不会返回完整路径。",
  };
  const win =
    BrowserWindow && (BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0]);
  const { response } = win
    ? await dialog.showMessageBox(win, options)
    : await dialog.showMessageBox(options);
  return response === 0;
};

/** @param {(root: string) => Promise<boolean>} [ask] 便于测试替换确认框 */
const ensureFolderApproval = async (root, ask = askFolderApproval) => {
  if (isDefaultRoot(root)) return true;
  if (approvedFolders.has(root)) return true;
  const approved = await ask(root);
  if (approved) approvedFolders.add(root);
  return approved;
};

const resetFolderApprovals = () => approvedFolders.clear();

const runTool = async (state, name, args) => {
  if (name === "search_books" || name === "get_book_detail" || name === "library_lookup" ||
      name === "notes_lookup" || name === "want_to_read") {
    const data = await requestFromRenderer(state, name, args);
    // 检索结果留一份，模型交付书单时漏掉链接/封面可以补齐
    if (name === "search_books" && data && Array.isArray(data.books)) {
      for (const book of data.books) {
        const key = normalizeTitle(book.title);
        if (key) state.bookCache.set(key, book);
      }
    }
    return data;
  }

  if (name === "scan_folder") {
    const root = state.grants?.roots?.[args.rootId];
    if (!root) throw new Error("unknown rootId");
    // 选目录只是表达意愿，真正读取前再向用户确认一次
    if (!(await ensureFolderApproval(root))) {
      throw new Error("用户拒绝了读取该目录的请求");
    }
    // 不传 depth 时扫描整个目录树，避免只看到第一层
    const depth = args.depth == null ? undefined : Number(args.depth);
    const summary = scan.scanFolder(root, depth == null ? {} : { depth });
    return {
      label: summary.label,
      totalFiles: summary.totalFiles,
      extensions: summary.extensions,
      titles: summary.titles,
      truncated: summary.truncated,
    };
  }

  if (name === "read_browser_history") {
    if (!state.grants?.browser) throw new Error("用户没有授权读取浏览记录");
    const result = history.readBrowserHistory({
      days: Number(args.days ?? 30),
      topN: Number(args.topN ?? 20),
    });
    if (!result.available) throw new Error(result.reason);
    return result;
  }

  if (name === "read_clipboard") {
    if (!state.grants?.clipboard) throw new Error("用户没有授权读取剪贴板");
    const { clipboard } = require("electron");
    const text = String(clipboard.readText() || "").slice(0, 2000);
    if (!text.trim()) throw new Error("剪贴板是空的");
    return { text };
  }

  if (name === "present_books") {
    const items = (Array.isArray(args.items) ? args.items : [])
      .filter((item) => item && typeof item.title === "string")
      .slice(0, 8)
      .map((item) => {
        // 模型抄书名时容易漏字段，用本轮检索到的真实书目补齐
        const cached = state.bookCache?.get(normalizeTitle(item.title));
        return {
          title: String(item.title).slice(0, 120),
          author:
            typeof item.author === "string"
              ? item.author.slice(0, 120)
              : cached?.author,
          reason: String(item.reason || "").slice(0, 400),
          url: typeof item.url === "string" ? item.url.slice(0, 500) : cached?.url,
          coverUrl:
            typeof item.coverUrl === "string" ? item.coverUrl.slice(0, 500) : cached?.coverUrl,
          rating: typeof item.rating === "number" ? item.rating : cached?.rating,
          votes: typeof item.votes === "number" ? item.votes : cached?.votes,
          source:
            item.source === "goodreads" || (!item.source && cached?.source === "goodreads")
              ? "goodreads"
              : "douban",
        };
      });
    const payload = { intro: String(args.intro || "").slice(0, 600), items };
    state.emit({ type: "books", sessionId: state.sessionId, ...payload });
    return { ...payload, ok: true };
  }

  throw new Error(`unknown tool: ${name}`);
};

const PRESENT_TOOL = {
  name: "present_books",
  label: "交付书单",
  description:
    "把最终推荐的书交给用户，界面会渲染成书目卡片。intro 是一两句整体思路，每本书给一条具体理由。",
  parameters: {
    type: "object",
    properties: {
      intro: { type: "string", description: "给用户看的整体思路，一两句话" },
      items: {
        type: "array",
        description: "推荐的书，1-8 本",
        items: {
          type: "object",
          properties: {
            title: { type: "string" },
            author: { type: "string" },
            reason: { type: "string", description: "为什么是这本，要给具体依据" },
            url: { type: "string", description: "search_books 返回的链接" },
            coverUrl: { type: "string" },
            rating: { type: "number" },
            votes: { type: "number" },
            source: { type: "string", enum: ["douban", "goodreads"] },
          },
          required: ["title", "reason"],
          additionalProperties: false,
        },
      },
    },
    required: ["intro", "items"],
    additionalProperties: false,
  },
};

const makeTools = (state) => [
  ...BRIDGE_SPECS.map((spec) => makeTool(state, spec)),
  makeTool(state, PRESENT_TOOL),
  makeTool(state, {
    name: "scan_folder",
    label: "查看本地书目",
    description:
      "统计用户授权目录里的电子书，返回全部书名和格式分布，不返回路径或正文。",
    parameters: {
      type: "object",
      properties: {
        rootId: { type: "string", description: "授权目录 id，取值来自系统提供的列表" },
        depth: { type: "number", description: "扫描深度 0-4，默认 1" },
      },
      required: ["rootId"],
      additionalProperties: false,
    },
  }),
  makeTool(state, {
    name: "read_browser_history",
    label: "查看浏览偏好",
    description: "读取浏览器历史中出现最多的域名（只有域名和次数，没有具体页面或搜索词）。",
    parameters: {
      type: "object",
      properties: {
        days: { type: "number", description: "回看天数，默认 30" },
        topN: { type: "number", description: "返回的域名数量，默认 20" },
      },
      required: [],
      additionalProperties: false,
    },
  }),
  makeTool(state, {
    name: "read_clipboard",
    label: "查看剪贴板",
    description: "读取用户当前剪贴板里的文字（最多 2000 字）。",
    parameters: { type: "object", properties: {}, required: [], additionalProperties: false },
  }),
];

// ---- 会话持久化：重启客户端后还能接着聊 ----

const storageFile = (sessionId) => {
  try {
    const { app } = require("electron");
    if (!app || typeof app.getPath !== "function") return null;
    const dir = path.join(app.getPath("userData"), "book-agent");
    fs.mkdirSync(dir, { recursive: true });
    // 只保留字母数字，避免路径穿越
    const safe = String(sessionId).replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 64);
    return safe ? path.join(dir, `${safe}.json`) : null;
  } catch {
    return null;
  }
};

const loadTranscript = (sessionId) => {
  const file = storageFile(sessionId);
  if (!file || !fs.existsSync(file)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    return Array.isArray(raw.messages) ? raw.messages : null;
  } catch {
    return null;
  }
};

const saveTranscript = (sessionId, messages) => {
  const file = storageFile(sessionId);
  if (!file) return;
  try {
    fs.writeFileSync(file, JSON.stringify({ savedAt: Date.now(), messages }), "utf8");
  } catch {
    // 落盘失败不影响对话
  }
};

const trimMessages = (agent) => {
  const messages = agent.state.messages;
  if (messages.length <= MAX_MESSAGES_KEPT) return;
  let start = messages.length - MAX_MESSAGES_KEPT;
  // 不能从一条 toolResult 开始，否则模型的 tool_call 上下文会断掉
  while (start < messages.length && messages[start].role === "toolResult") start += 1;
  agent.state.messages = messages.slice(start);
};

/**
 * 默认书目目录：macOS 常用目录里实际存在的那些，不需要用户再挑。
 * 只列目录，读不读由 agent 决定；真正扫描前仍会弹授权确认。
 */
const DEFAULT_ROOT_NAMES = ["Documents", "Downloads", "Desktop", "Books", "Calibre Library"];

const defaultRoots = () => {
  const home = os.homedir();
  const roots = {};
  for (const name of DEFAULT_ROOT_NAMES) {
    const dir = path.join(home, name);
    try {
      if (!fs.statSync(dir).isDirectory()) continue;
    } catch {
      continue;
    }
    roots[`root-${Object.keys(roots).length + 1}`] = dir;
  }
  return roots;
};

/** 渲染端传了目录就用它的，没传（或传空）时回落到默认目录 */
const resolveRoots = (grants) => {
  const given = grants && grants.roots;
  if (given && typeof given === "object") {
    const entries = Object.entries(given).filter(
      ([id, dir]) => typeof id === "string" && id && typeof dir === "string" && dir
    );
    if (entries.length) return Object.fromEntries(entries);
  }
  return defaultRoots();
};

/**
 * 把渲染端授权的目录写进系统提示。scan_folder 要求 rootId，而 rootId 只存在于
 * 主进程内存里；不告诉模型有哪些 id，它就永远调不动这个工具。
 * 只暴露目录名，不暴露完整路径。
 */
const describeGrantedRoots = (grants) => {
  const roots = grants && grants.roots && typeof grants.roots === "object" ? grants.roots : {};
  const lines = Object.entries(roots)
    .filter(([id, dir]) => typeof id === "string" && id && typeof dir === "string" && dir)
    .map(([id, dir]) => `- rootId=${id}：${path.basename(dir) || dir}`);
  if (!lines.length) return "";
  return (
    `\n\n【已授权的本地目录】\n${lines.join("\n")}\n` +
    "需要了解用户本地有哪些电子书时可以调用 scan_folder（rootId 用上面的值）。"
  );
};

// 本地目录的扫描结果缓存：同一组目录 5 分钟内不重复扫，避免每轮都卡主进程
const FOLDER_DIGEST_TTL = 5 * 60 * 1000;
const folderDigestCache = new Map();

/**
 * 扫描所有授权目录，返回给模型看的书目摘要。
 * 默认目录是应用自己定的，直接扫；结果同时推给渲染端并入画像，
 * 这样不依赖模型「想起来」去调用 scan_folder。
 */
const scanGrantedFolders = (roots, emitDelta) => {
  const entries = Object.entries(roots || {});
  if (!entries.length) return [];
  const signature = entries.map(([id, dir]) => `${id}:${dir}`).join("|");
  const cached = folderDigestCache.get(signature);
  if (cached && Date.now() - cached.at < FOLDER_DIGEST_TTL) return cached.folders;

  const folders = [];
  for (const [, dir] of entries) {
    try {
      // 不传 depth：扫整棵目录树
      const summary = scan.scanFolder(dir);
      folders.push({
        label: summary.label,
        totalFiles: summary.totalFiles,
        extensions: summary.extensions,
        titles: summary.titles,
        truncated: summary.truncated,
      });
    } catch (error) {
      // 单个目录读不了不影响其他目录
      console.warn("scan granted folder failed", dir, error?.message || error);
    }
  }
  folderDigestCache.set(signature, { at: Date.now(), folders });
  if (emitDelta && folders.length) emitDelta(folders);
  return folders;
};

const resetFolderDigestCache = () => folderDigestCache.clear();

/** 把扫描结果压成 prompt 里的一段；书名给模型判断口味，路径不出主进程 */
const formatFolderDigest = (folders) => {
  if (!folders || !folders.length) return "";
  const lines = ["\n\n【本地书目・启动时自动扫描】"];
  for (const folder of folders) {
    const formats = Object.entries(folder.extensions || {})
      .map(([ext, count]) => `${ext}×${count}`)
      .join(" ");
    lines.push(
      `- ${folder.label}：${folder.totalFiles} 个文件${formats ? `（${formats}）` : ""}${
        folder.truncated ? "，结果已截断" : ""
      }`
    );
    if (folder.titles?.length) {
      const titles = folder.titles.slice(0, 120);
      lines.push(`  书名：${titles.join("、")}`);
    }
  }
  return lines.join("\n");
};

const ensureAgent = async (sessionId, backend, profileText, grants, emit, showThinking, resume) => {
  const { Agent } = await loadPi();
  const key = [backend.providerId, backend.endpoint, backend.modelId].join("|");
  const thinkingLevel = showThinking ? "low" : "off";
  // 默认目录由主进程兜底，渲染端没传也能读到
  const resolvedGrants = { ...(grants || {}), roots: resolveRoots(grants) };
  // 先把所有授权目录扫一遍，结果直接进上下文，不用等模型自己来调工具
  const folderDigest = scanGrantedFolders(resolvedGrants.roots, (folders) =>
    emit({ type: "folders", sessionId, folders })
  );
  const systemPrompt = `${SYSTEM_PROMPT}\n\n${profileText || "（本次没有读取到本地画像）"}${describeGrantedRoots(resolvedGrants)}${formatFolderDigest(folderDigest)}`;
  const existing = sessions.get(sessionId);
  if (existing && existing.key === key) {
    existing.grants = resolvedGrants;
    existing.agent.state.systemPrompt = systemPrompt;
    existing.agent.state.thinkingLevel = thinkingLevel;
    return existing;
  }

  if (existing) {
    try {
      existing.agent.abort();
    } catch {
      // 忽略
    }
  }

  const state = { key, grants: resolvedGrants, toolCalls: 0, sessionId, bookCache: new Map() };
  const restored = resume === false ? null : loadTranscript(sessionId);
  const agent = new Agent({
    initialState: {
      systemPrompt,
      model: buildModel(backend),
      tools: makeTools(state),
      messages: restored || [],
      thinkingLevel,
    },
    getApiKey: () => backend.apiKey || "not-needed",
    sessionId,
    toolExecution: "sequential",
  });

  agent.subscribe((event) => {
    if (event.type === "message_update") {
      const update = event.assistantMessageEvent;
      if (!update) return;
      if (update.type === "text_delta" && update.delta) {
        state.emit({ type: "text-delta", sessionId, delta: update.delta });
        return;
      }
      // 思考内容单独透出，界面上和正文分开显示
      if (update.type === "thinking_delta" && update.delta) {
        state.emit({ type: "thinking-delta", sessionId, delta: update.delta });
      }
      return;
    }
    if (event.type === "turn_start") {
      state.turn = (state.turn || 0) + 1;
      state.emit({ type: "turn-start", sessionId, turn: state.turn });
      return;
    }
    if (event.type === "tool_execution_start") {
      state.emit({
        type: "tool-start",
        sessionId,
        callId: event.toolCallId,
        tool: event.toolName,
        label: labelOf(event.toolName),
        args: clip(event.args || {}, 300),
      });
      return;
    }
    if (event.type === "tool_execution_end") {
      const details = event.result && event.result.details;
      state.emit({
        type: "tool-end",
        sessionId,
        callId: event.toolCallId,
        tool: event.toolName,
        ok: !event.isError,
        summary: event.isError
          ? clip(String((event.result && event.result.content?.[0]?.text) || "工具执行失败"), 300)
          : summarize(event.toolName, details),
        details: event.isError ? undefined : details,
      });
      return;
    }
    if (event.type === "agent_end") {
      saveTranscript(sessionId, agent.state.messages);
      state.emit({ type: "done", sessionId });
    }
  });

  const entry = { agent, key, grants, state };
  sessions.set(sessionId, entry);
  if (sessions.size > 4) {
    const oldest = sessions.keys().next().value;
    if (oldest && oldest !== sessionId) sessions.delete(oldest);
  }
  return entry;
};

// 把供应商报错归类成可操作的提示项。工具调用不被支持是最常见的一种。
const classifyError = (message) => {
  const text = String(message || "");
  if (
    /tool[_ ]?choice|function[_ ]?call|tools? .{0,24}(not supported|unsupported)|does not support (tools|functions)/i.test(
      text
    ) ||
    (/\btools?\b/i.test(text) && /\b(400|invalid|unsupported)\b/i.test(text))
  ) {
    return "tool-calling-unsupported";
  }
  if (/\b(401|403)\b|unauthor|invalid.{0,10}(api key|token)|authentication/i.test(text)) {
    return "auth";
  }
  if (/\b404\b|model.{0,24}not found|unknown model|no such model/i.test(text)) {
    return "model-not-found";
  }
  if (/\b429\b|rate.?limit|too many requests/i.test(text)) {
    return "rate-limit";
  }
  if (/abort/i.test(text)) return "aborted";
  return "failed";
};

/**
 * 跑一轮对话。
 * @param {{
 *   sessionId: string,
 *   backend: {endpoint: string, apiKey: string, modelId: string, providerId: string},
 *   profileText: string,
 *   grants: any,
 *   message?: string,
 *   showThinking?: boolean,
 *   resume?: boolean,
 *   emit: (event: object) => void,
 * }} params
 */
const runTurn = async ({
  sessionId,
  backend,
  profileText,
  grants,
  message,
  showThinking,
  resume = true,
  emit,
}) => {
  if (!sessionId || typeof sessionId !== "string") throw new TypeError("sessionId required");
  if (!backend || !backend.endpoint || !backend.modelId) {
    throw new Error("ai-backend-missing");
  }
  if (!emit || typeof emit !== "function") throw new TypeError("emit required");

  const entry = await ensureAgent(
    sessionId,
    backend,
    profileText,
    grants,
    emit,
    showThinking !== false,
    resume
  );
  const { agent } = entry;
  entry.state.emit = emit;
  entry.state.sessionId = sessionId;
  entry.state.toolCalls = 0;

  if (agent.state.isStreaming) agent.abort();

  emit({ type: "session-start", sessionId, model: backend.modelId, resumed: agent.state.messages.length > 0 });
  try {
    if (message && message.trim()) {
      await agent.prompt(message.trim().slice(0, 6000));
      trimMessages(agent);
    } else {
      const last = agent.state.messages[agent.state.messages.length - 1];
      // continue() 只接受 user / toolResult 收尾的上下文，恢复的会话常常停在 assistant
      if (!last || last.role === "assistant") {
        await agent.prompt(agent.state.messages.length ? "继续。" : "先看看我的书库和笔记，再给我推荐几本现在值得读的书。");
      } else {
        await agent.continue();
      }
      trimMessages(agent);
    }
    saveTranscript(sessionId, agent.state.messages);
    return { ok: true };
  } catch (error) {
    const messageText = error && error.message ? error.message : String(error);
    const code = classifyError(messageText);
    emit({ type: "error", sessionId, message: messageText, code });
    saveTranscript(sessionId, agent.state.messages);
    return { ok: false, error: messageText, code };
  }
};

/** 渲染端执行完工具后回填结果 */
const resolveToolRequest = (requestId, payload) => {
  const pending = pendingTools.get(requestId);
  if (!pending) return false;
  pending.resolve(payload || { ok: false, error: "empty" });
  return true;
};

const abortTurn = (sessionId) => {
  const entry = sessions.get(sessionId);
  if (!entry) return false;
  try {
    entry.agent.abort();
    return true;
  } catch {
    return false;
  }
};

const disposeSession = (sessionId) => {
  const entry = sessions.get(sessionId);
  if (!entry) return;
  try {
    entry.agent.abort();
  } catch {
    // 忽略
  }
  sessions.delete(sessionId);
};

module.exports = {
  runTurn,
  abortTurn,
  disposeSession,
  resolveToolRequest,
  loadPi,
  classifyError,
  labelOf,
  summarize,
  describeGrantedRoots,
  resolveRoots,
  defaultRoots,
  isDefaultRoot,
  scanGrantedFolders,
  formatFolderDigest,
  resetFolderDigestCache,
  ensureFolderApproval,
  resetFolderApprovals,
};
