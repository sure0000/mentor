// 本地阅读画像聚合：全部是纯函数，不经模型、不发网络。
// 输出是唯一允许进入 prompt 的用户数据；笔记与文件原文不会离开本机。
import type {
  ProfileInput,
  ProfileBookInput,
  Term,
  UserProfile,
} from "./types";

// 英文虚词与书城噪声词
const LATIN_STOP = new Set([
  "the", "and", "for", "that", "this", "with", "from", "have", "has", "had",
  "not", "but", "you", "your", "are", "was", "were", "his", "her", "its",
  "they", "them", "she", "he", "him", "our", "out", "all", "any", "can",
  "will", "would", "there", "their", "what", "when", "which", "who", "how",
  "book", "books", "author", "chapter", "page", "reader", "reading", "said",
  "one", "two", "also", "more", "most", "than", "then", "into", "only",
]);

// 出现在词首/词尾即视为虚词缀的汉字
const CJK_STOP_CHARS = new Set(
  "的了是我你他她它们这那和与就都也很不还没在有要会对把被从到让给而且但却只个之其所以为以及于"
);

// 高频但无区分度的二元组
const CJK_STOP_TERMS = new Set([
  "我们", "你们", "他们", "自己", "什么", "这个", "那个", "这样", "那样",
  "一个", "一些", "可以", "没有", "就是", "还是", "但是", "因为", "所以",
  "如果", "虽然", "然后", "已经", "非常", "不是", "这些", "那些", "时候",
  "问题", "东西", "事情", "地方", "方面", "进行", "通过", "对于", "关于",
  "阅读", "书籍", "作者", "本书", "内容", "读者",
]);

/** 提取用于统计的词：英文取 3 字母以上单词，中文取二元组 */
export const tokenize = (text: string): string[] => {
  if (!text) return [];
  const clean = text.replace(/<[^>]+>/g, " ");
  const out: string[] = [];

  const latin = clean.toLowerCase().match(/[a-z][a-z'’-]{2,}/g) || [];
  for (const word of latin) {
    if (word.length >= 3 && !LATIN_STOP.has(word)) out.push(word);
  }

  const runs = clean.match(/[一-鿿]+/g) || [];
  for (const run of runs) {
    if (run.length < 2) continue;
    for (let i = 0; i + 2 <= run.length; i++) {
      const gram = run.slice(i, i + 2);
      if (CJK_STOP_TERMS.has(gram)) continue;
      if (CJK_STOP_CHARS.has(gram[0]) || CJK_STOP_CHARS.has(gram[1])) continue;
      out.push(gram);
    }
  }
  return out;
};

/** 去掉邮箱、链接、绝对路径、手机号、超长数字串 */
export const sanitize = (text: string): string => {
  if (!text) return "";
  return text
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, " ")
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/(?:\/Users|\/home|\/root|[A-Za-z]:\\Users)\/[^\s"'<>]+/g, " ")
    .replace(/\b1[3-9]\d{9}\b/g, " ")
    .replace(/\b\d{15,}\b/g, " ");
};

/**
 * 词频统计。同一文档内重复只计一次文档频次（DF），
 * 出现在超过 60% 文档里的词视为无区分度并剔除。
 */
export const topTerms = (docs: string[], limit = 30, minCount = 2): Term[] => {
  const counts = new Map<string, number>();
  const docFreq = new Map<string, number>();
  let docsWithText = 0;

  for (const doc of docs) {
    const tokens = tokenize(sanitize(doc));
    if (!tokens.length) continue;
    docsWithText += 1;
    for (const token of tokens) {
      counts.set(token, (counts.get(token) || 0) + 1);
    }
    for (const token of new Set(tokens)) {
      docFreq.set(token, (docFreq.get(token) || 0) + 1);
    }
  }

  const terms: Term[] = [];
  for (const [term, count] of counts) {
    if (count < minCount) continue;
    if (docsWithText >= 5 && (docFreq.get(term) || 0) / docsWithText > 0.6) continue;
    terms.push({ term, count });
  }
  terms.sort(
    (a, b) => b.count - a.count || b.term.length - a.term.length || a.term.localeCompare(b.term)
  );
  return terms.slice(0, limit);
};

const splitList = (value?: string): string[] =>
  (value || "")
    .split(/[/,，;；、|]/)
    .map((item) => item.trim())
    .filter((item) => item.length > 0 && item.length <= 40);

const topStrings = (values: string[], limit: number): string[] => {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) || 0) + 1);
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([value]) => value);
};

const toPercent = (value?: string | number): number => {
  const num = typeof value === "number" ? value : parseFloat(value || "");
  return Number.isFinite(num) ? num : 0;
};

const formatOf = (book: ProfileBookInput): string => {
  if (book.format) return book.format.toLowerCase();
  const ext = (book.name || "").split(".").pop() || "";
  return ext && ext.length <= 5 ? ext.toLowerCase() : "unknown";
};

export const buildProfile = (input: ProfileInput): UserProfile => {
  const books = (input.books || []).filter((b) => !!b && typeof b === "object");
  const locations = input.locations || {};

  let finished = 0;
  let inProgress = 0;
  const byFormat: Record<string, number> = {};
  const authors: string[] = [];
  const subjects: string[] = [];

  for (const book of books) {
    const format = formatOf(book);
    byFormat[format] = (byFormat[format] || 0) + 1;
    const percent = toPercent(book.key ? locations[book.key]?.percentage : 0);
    if (percent >= 99) finished += 1;
    else if (percent > 0) inProgress += 1;
    authors.push(...splitList(book.author));
    subjects.push(...splitList(book.subject));
  }

  const nameOf = new Map<string, string>();
  for (const book of books) {
    if (book.key && book.name) nameOf.set(book.key, book.name);
  }

  const recentTitles = [...books]
    .sort((a, b) => (b.modified || "").localeCompare(a.modified || ""))
    .map((book) => (book.name || "").trim())
    .filter(Boolean)
    .slice(0, 8);

  const notes = (input.notes || []).filter((n) => !!n && typeof n === "object");
  const noteDocs = notes.map((note) => `${note.text || ""} ${note.notes || ""}`);

  const bookmarkCounts = new Map<string, number>();
  for (const bookmark of input.bookmarks || []) {
    const key = bookmark?.bookKey;
    if (key) bookmarkCounts.set(key, (bookmarkCounts.get(key) || 0) + 1);
  }
  const topBooks = [...bookmarkCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([key]) => nameOf.get(key) || "")
    .filter(Boolean)
    .slice(0, 5);

  const wanted = (input.wanted || []).filter((w) => !!w && typeof w === "object");
  const wantedTitles = wanted
    .map((item) => (item.title || "").trim())
    .filter(Boolean)
    .slice(0, 8);

  return {
    version: 1,
    generatedAt: input.now ?? Date.now(),
    library: {
      total: books.length,
      finished,
      inProgress,
      byFormat,
      recentTitles,
      topAuthors: topStrings(authors, 8),
      topSubjects: topStrings(subjects, 8),
    },
    notes: { total: notes.length, topTerms: topTerms(noteDocs) },
    bookmarks: { total: (input.bookmarks || []).length, topBooks },
    wanted: { count: wanted.length, recentTitles: wantedTitles },
    folders: input.folders?.length ? input.folders : undefined,
    browser: input.browser?.topDomains?.length ? input.browser : undefined,
    interests: (input.interests || []).map((i) => i.trim()).filter(Boolean).slice(0, 12),
  };
};

/** 把画像压成 prompt 里的一段文本，控制在千字以内 */
export const formatProfileForPrompt = (profile: UserProfile): string => {
  const lines: string[] = [];
  const { library, notes, bookmarks, wanted, folders, browser, interests } = profile;

  lines.push("【读者画像・本地聚合，非原文】");
  lines.push(
    `书库：${library.total} 本，读完 ${library.finished}，在读 ${library.inProgress}；格式 ${Object.entries(
      library.byFormat
    )
      .map(([k, v]) => `${k}×${v}`)
      .join(" ") || "未知"}`
  );
  if (library.recentTitles.length) lines.push(`最近导入：${library.recentTitles.join("、")}`);
  if (library.topAuthors.length) lines.push(`常读作者：${library.topAuthors.join("、")}`);
  if (library.topSubjects.length) lines.push(`书籍主题：${library.topSubjects.join("、")}`);
  if (notes.total) lines.push(`笔记 ${notes.total} 条`);
  if (notes.topTerms.length) {
    lines.push(
      `笔记高频词：${notes.topTerms.slice(0, 20).map((t) => `${t.term}(${t.count})`).join("、")}`
    );
  }
  if (bookmarks.topBooks.length) lines.push(`常做标记的书：${bookmarks.topBooks.join("、")}`);
  if (wanted.recentTitles.length) {
    lines.push(`想读清单：${wanted.recentTitles.join("、")}（已收藏，不要重复推荐）`);
  }
  for (const folder of folders || []) {
    lines.push(
      `本地书目「${folder.label}」：${folder.totalFiles} 个文件${
        folder.truncated ? "（已截断）" : ""
      }${folder.topTerms.length ? `；主题词 ${folder.topTerms.join("、")}` : ""}`
    );
  }
  if (browser) {
    lines.push(
      `近 ${browser.days} 天常访问：${browser.topDomains
        .slice(0, 10)
        .map((d) => `${d.domain}(${d.visits})`)
        .join("、")}`
    );
  }
  if (interests.length) lines.push(`自述兴趣：${interests.join("、")}`);

  return lines.join("\n");
};

/** 空画像：用户什么都没授权时仍能对话 */
export const emptyProfile = (now = Date.now()): UserProfile => ({
  version: 1,
  generatedAt: now,
  library: {
    total: 0,
    finished: 0,
    inProgress: 0,
    byFormat: {},
    recentTitles: [],
    topAuthors: [],
    topSubjects: [],
  },
  notes: { total: 0, topTerms: [] },
  bookmarks: { total: 0, topBooks: [] },
  wanted: { count: 0, recentTitles: [] },
  interests: [],
});
