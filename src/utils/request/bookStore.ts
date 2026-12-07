import type { BookSource } from "../../constants/bookSourceList";
import { classicTitleAliases } from "../../constants/classicTitleAliases";
import { supportedFormats } from "../common";
import { fetchWithPolicy } from "./http";
import { ACQUISITION_RELS, DOWNLOAD_TYPES, fetchOPDSFeed } from "./opds";
import type { OPDSEntry, OPDSFeed, OPDSLink } from "./opds";

export interface StoreBook {
  id: string;
  title: string;
  author: string;
  coverUrl: string;
  // 书籍详情 feed（Gutenberg 列表条目是导航链接）
  detailUrl: string;
  // 列表条目本身就带下载链接时直接使用
  entry: OPDSEntry | null;
  // 已匹配的版本书页，不是可导入的文件。
  websiteUrl?: string;
}

export interface StoreBookDetail {
  title: string;
  authors: string[];
  summary: string;
  coverUrl: string;
  language: string;
  pubDate: string;
  rights: string;
  categories: string[];
  downloadLinks: OPDSLink[];
}

const getEntryFeedLink = (entry: OPDSEntry): string =>
  entry.links.find(
    (l) =>
      l.rel === "subsection" || l.type?.includes("application/atom+xml")
  )?.href || "";

export const getSupportedDownloadLinks = (entry: OPDSEntry): OPDSLink[] =>
  entry.links.filter((l) => {
    if (!ACQUISITION_RELS.includes(l.rel)) return false;
    const ext = DOWNLOAD_TYPES[l.type];
    return !!ext && supportedFormats.includes("." + ext);
  });

/**
 * 把 OPDS 列表条目转成书城卡片；分类/作者等纯导航条目返回 null。
 */
export const toStoreBook = (
  entry: OPDSEntry,
  source: BookSource
): StoreBook | null => {
  const hasDownload = getSupportedDownloadLinks(entry).length > 0;
  const detailUrl = getEntryFeedLink(entry);
  const isBookFeed = source.bookFeedPattern
    ? source.bookFeedPattern.test(detailUrl)
    : false;
  if (!hasDownload && !isBookFeed) return null;
  const author =
    entry.authors.join(", ") ||
    // Gutenberg 列表把作者放在 content 里
    (entry.summary.length < 120 ? entry.summary.trim() : "");
  const derivedCover =
    isBookFeed && source.coverFromBookFeed
      ? source.coverFromBookFeed(detailUrl)
      : "";
  return {
    id: entry.id || detailUrl,
    title: entry.title,
    author,
    coverUrl: derivedCover || entry.coverUrl || entry.thumbnailUrl,
    detailUrl: hasDownload ? "" : detailUrl,
    entry: hasDownload ? entry : null,
  };
};

// 下载按钮排序：EPUB 优先，带图版本优先（无图版本常缺插图，体验较差）
const linkPriority = (link: OPDSLink): number => {
  const isEpub = DOWNLOAD_TYPES[link.type] === "epub";
  const text = `${link.title || ""} ${link.href}`.toLowerCase();
  const isNoImages = text.includes("no images") || text.includes("noimages");
  const isEpub3 = text.includes("epub3");
  return (isEpub ? 0 : 10) + (isNoImages ? 5 : 0) + (isEpub3 ? 0 : 1);
};

/**
 * 合并一本书的详情：Gutenberg 的详情 feed 里同一本书有多个条目（有图/无图版本），
 * 下载链接需要合并去重，简介取第一个非空的。
 */
export const toStoreBookDetail = (
  entries: OPDSEntry[],
  fallback: StoreBook
): StoreBookDetail => {
  const bookEntries = entries.filter(
    (e) => getSupportedDownloadLinks(e).length > 0
  );
  const seen = new Set<string>();
  const downloadLinks: OPDSLink[] = [];
  for (const e of bookEntries) {
    for (const link of getSupportedDownloadLinks(e)) {
      if (seen.has(link.href)) continue;
      seen.add(link.href);
      downloadLinks.push(link);
    }
  }
  downloadLinks.sort((a, b) => linkPriority(a) - linkPriority(b));
  const first = bookEntries[0];
  const pick = (getter: (e: OPDSEntry) => string) =>
    bookEntries.map(getter).find(Boolean) || "";
  return {
    title: first?.title || fallback.title,
    authors: first?.authors.length
      ? first.authors
      : fallback.author
        ? [fallback.author]
        : [],
    summary: pick((e) => e.summary),
    coverUrl: pick((e) => e.coverUrl) || fallback.coverUrl,
    language: pick((e) => e.language),
    pubDate: pick((e) => e.pubDate),
    rights: pick((e) => e.rights),
    categories: first?.categories || [],
    downloadLinks,
  };
};

export const getNextPageUrl = (feed: OPDSFeed): string =>
  feed.links.find((l) => l.rel === "next")?.href || "";

export const buildSearchUrl = (source: BookSource, query: string): string =>
  source.searchTemplate.replace(
    "{searchTerms}",
    encodeURIComponent(query.trim())
  );

// 书名归一化：去掉标点、空白、大小写差异，便于跨书源比对
export const normalizeTitle = (title: string): string =>
  title
    .toLowerCase()
    .normalize("NFKC")
    .replace(/[\s\p{P}\p{S}]+/gu, "");

// 副标题（冒号、分号、括号之后）在不同书源里写法差异很大，只取主标题
const mainTitle = (title: string): string =>
  title.split(/[:;：；(（[【,，—–-]/)[0] || title;

/**
 * 去掉括号、冒号后的册数、版本说明，如「三国演义（全二册）」「三国演义 : 大字本」。
 * 书源接口按字面检索，带这些后缀时一本都搜不到。只剩不到两个字时保留原书名。
 */
export const stripTitleSuffix = (title: string): string => {
  const main = mainTitle(title).trim();
  return main.length >= 2 ? main : title.trim();
};

/**
 * 判断书源里的书名是否对应豆瓣上的书：任一候选书名的主标题与结果主标题互相包含即视为同一本。
 */
export const isTitleMatch = (resultTitle: string, queries: string[]): boolean => {
  const result = normalizeTitle(mainTitle(resultTitle));
  if (!result) return false;
  return queries.some((q) => {
    const query = normalizeTitle(mainTitle(q));
    // 过短的书名（如单字）容易误匹配
    if (query.length < 2) return false;
    return result === query || result.includes(query) || query.includes(result);
  });
};

// 豆瓣书名是简体，Gutenberg、Internet Archive、书格、ctext 的古籍多以繁体著录，
// 按字面检索时简体书名搜不到。字典约 1MB，只在书名含汉字时按需加载。
let toTraditional: Promise<(text: string) => string> | null = null;

/** 为含汉字的书名追加繁体写法，原书名排在前面；字典加载失败时原样返回 */
export const withTraditionalVariants = async (
  queries: string[]
): Promise<string[]> => {
  if (!queries.some((q) => /\p{Script=Han}/u.test(q))) return queries;
  try {
    toTraditional ??= import("opencc-js/cn2t").then(({ Converter }) =>
      Converter({ from: "cn", to: "t" })
    );
    const convert = await toTraditional;
    return Array.from(new Set([...queries, ...queries.map(convert)]));
  } catch (err) {
    toTraditional = null;
    console.error("load opencc failed", err);
    return queries;
  }
};

/**
 * 书名命中古典名著别名表时，在候选末尾追加该书的其他书名。按主标题比对，
 * 「三国演义（全二册）」也能命中。原有候选保持在前，书源搜够结果就会停下。
 */
export const withClassicAliases = (queries: string[]): string[] => {
  const keys = new Set(queries.map((q) => normalizeTitle(stripTitleSuffix(q))));
  const aliases = classicTitleAliases
    .filter((group) => group.some((name) => keys.has(normalizeTitle(name))))
    .flat();
  return Array.from(new Set([...queries, ...aliases]));
};

export const buildWebSearchUrl = (source: BookSource, query: string): string =>
  source.webSearchTemplate.replace(
    "{searchTerms}",
    encodeURIComponent(query.trim())
  );

const MAX_MATCHES_PER_SOURCE = 3;

const OPENSTAX_API =
  "https://openstax.org/apps/cms/api/v2/pages/?type=books.Book&fields=title,authors,cover_url,high_resolution_pdf_url,book_state&limit=250";

interface OpenStaxBook {
  id?: number;
  title?: string;
  book_state?: string;
  cover_url?: string;
  high_resolution_pdf_url?: string;
  authors?: { value?: { name?: string; senior_author?: boolean } }[];
  meta?: { html_url?: string };
}

/** 把 OpenStax 书目条目转成带 PDF 下载链接的书城条目；没有 PDF 的返回 null */
export const toOpenStaxStoreBook = (book: OpenStaxBook): StoreBook | null => {
  if (!book.title || !book.high_resolution_pdf_url) return null;
  const authors = (book.authors || [])
    .filter((a) => a.value?.senior_author)
    .map((a) => a.value?.name || "")
    .filter(Boolean);
  const entry: OPDSEntry = {
    id: `openstax-${book.id}`,
    title: book.title,
    authors,
    summary: "",
    coverUrl: book.cover_url || "",
    thumbnailUrl: "",
    links: [
      {
        href: book.high_resolution_pdf_url,
        type: "application/pdf",
        rel: "http://opds-spec.org/acquisition/open-access",
        title: "PDF",
      },
    ],
    updated: "",
    isNavigation: false,
    publisher: "OpenStax",
    language: "en",
    pubDate: "",
    rights: "CC BY",
    categories: [],
  };
  return {
    id: entry.id,
    title: book.title,
    author: authors.join(", "),
    // 封面是 SVG 卡片，导入后作为书籍封面不合适，留给豆瓣封面
    coverUrl: "",
    detailUrl: "",
    entry,
  };
};

// 书目只有一百多本，整份拉取后缓存；失败时清掉缓存以便下次重试
let openStaxCatalog: Promise<OpenStaxBook[]> | null = null;
const getOpenStaxCatalog = () => {
  if (!openStaxCatalog) {
    openStaxCatalog = fetch(OPENSTAX_API, { signal: AbortSignal.timeout(30000) })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      })
      .then((data: { items?: OpenStaxBook[] }) => data.items || [])
      .catch((err) => {
        openStaxCatalog = null;
        throw err;
      });
  }
  return openStaxCatalog;
};

/** 在 OpenStax 书目里按书名匹配，在售版本（live）排在已停更版本前面 */
export const matchOpenStax = (
  catalog: OpenStaxBook[],
  queries: string[]
): StoreBook[] =>
  catalog
    .filter((b) => b.title && isTitleMatch(b.title, queries))
    .sort((a, b) => Number(b.book_state === "live") - Number(a.book_state === "live"))
    .map(toOpenStaxStoreBook)
    .filter((b): b is StoreBook => b !== null)
    .slice(0, MAX_MATCHES_PER_SOURCE);

const fetchJson = async (url: string): Promise<unknown> => {
  const response = await fetchWithPolicy(url);
  if (!response.ok)
    throw new Error(`HTTP ${response.status}: ${response.statusText}`);
  return response.json();
};

/** 依次用候选书名搜索，凑够结果即停；全部失败才抛错，以区分「没找到」和「访问失败」 */
const searchByQueries = async (
  queries: string[],
  search: (query: string) => Promise<StoreBook[]>
): Promise<StoreBook[]> => {
  const matches = new Map<string, StoreBook>();
  let lastError: unknown = null;
  let isAnySucceeded = false;
  for (const query of queries) {
    try {
      for (const book of await search(query)) {
        if (!matches.has(book.id)) matches.set(book.id, book);
      }
      isAnySucceeded = true;
    } catch (err) {
      lastError = err;
    }
    if (matches.size >= MAX_MATCHES_PER_SOURCE) break;
  }
  if (!isAnySucceeded && lastError) throw lastError;
  return Array.from(matches.values()).slice(0, MAX_MATCHES_PER_SOURCE);
};

const SEARCH_LIMIT = 20;

// 网站搜索都可能包含评论、图咏等相关书；只接受同名书（允许副标题不同）。
const matchesWebsiteTitle = (title: string, queries: string[]) => {
  const key = (s: string) => normalizeTitle(s.split(/[:：;；]/)[0]);
  const result = key(title);
  return !!result && queries.some((query) => result === key(query));
};

// 书格收的是古籍刻本，书名前常带刊刻、批评、版式等修饰，如「新刻全像水浒传」
// 「李卓吾先生批评西游记」「新镌通俗演义三国志传」，括号里是版本说明。
// 去掉括号后与候选书名相同，或以候选书名结尾都算同一本。候选书名至少两个字，
// 避免「经」「书」这类单字结尾误命中；《史记菁华录》这类以书名开头的选本、注本不算。
export const matchesShugeTitle = (title: string, queries: string[]) => {
  const result = normalizeTitle(title.split(/[（(]/)[0]);
  return !!result && queries.some((query) => {
    const key = normalizeTitle(stripTitleSuffix(query));
    return key.length >= 2 && result.endsWith(key);
  });
};

interface ShugeResult {
  id: number;
  title: string;
  url: string;
}

interface GoogleVolume {
  id: string;
  volumeInfo?: { title?: string; authors?: string[] };
  accessInfo?: { viewability?: string };
}

const searchWebsiteEditions = async (
  source: BookSource, query: string, queries: string[]
): Promise<StoreBook[]> => {
  const data = await fetchJson(buildSearchUrl(source, query));
  if (source.type === "shuge") {
    if (!Array.isArray(data)) throw new Error("Invalid Shuge search response");
    return (data as ShugeResult[]).flatMap(({ id, title, url }) =>
      title && matchesShugeTitle(title, queries) &&
      /^https:\/\/www\.shuge\.org\/view\/[\w%-]+\/?$/.test(url)
        ? [{ id: `shuge-${id}`, title, author: "", websiteUrl: url, coverUrl: "", detailUrl: "", entry: null }]
        : []
    );
  }
  const { items = [] } = data as { items?: GoogleVolume[] };
  return items.flatMap(({ id, volumeInfo, accessInfo }) => {
    const title = volumeInfo?.title;
    if (!id || !title || accessInfo?.viewability !== "ALL_PAGES" ||
        !matchesWebsiteTitle(title, queries)) return [];
    return [{
      id: `googlebooks-${id}`, title, author: volumeInfo?.authors?.join(", ") || "",
      websiteUrl: `https://books.google.com/books?id=${encodeURIComponent(id)}&printsec=frontcover`,
      coverUrl: "", detailUrl: "", entry: null,
    }];
  });
};

interface CtextBook {
  title?: string;
  urn?: string;
}

/**
 * ctext 书名检索结果转成跳转网页的条目。精校本 URN 形如 ctp:shiji，网页是 /shiji；
 * 维基扫描本形如 ctp:wb948371，网页是 wiki.pl?res=948371。只收同名书，不收《後紅樓夢》等续作。
 */
export const parseCtextSearch = (
  data: unknown,
  queries: string[]
): StoreBook[] => {
  const books = (data as { books?: CtextBook[] })?.books;
  if (!Array.isArray(books)) throw new Error("Invalid ctext search response");
  return books
    .flatMap(({ title, urn }) => {
      const path = urn?.match(/^ctp:([a-z0-9-]+)$/)?.[1];
      if (!title || !path || !matchesWebsiteTitle(title, queries)) return [];
      const res = path.match(/^wb(\d+)$/)?.[1];
      const websiteUrl = res
        ? `https://ctext.org/wiki.pl?if=gb&res=${res}`
        : `https://ctext.org/${path}/zh`;
      return [{
        id: `ctext-${path}`, title, author: "", websiteUrl,
        coverUrl: "", detailUrl: "", entry: null,
      }];
    })
    .slice(0, MAX_MATCHES_PER_SOURCE);
};

// 维基文库没有 OPDS，用 MediaWiki 接口找篇目，再由 ws-export 导出整本 EPUB
interface WikisourcePage {
  index?: number;
  title?: string;
  // 中文站标题多为繁体，这里有各变体写法，用于匹配简体书名
  varianttitles?: Record<string, string>;
  pageprops?: { disambiguation?: string };
}

// 繁体标题的简繁变体由 MediaWiki 的 varianttitles 提供；老版本不支持时不带该参数
export const buildWikisourceSearchUrl = (
  lang: string,
  query: string,
  withVariants = true
): string => {
  const params = new URLSearchParams({
    action: "query",
    generator: "search",
    gsrsearch: query.trim(),
    gsrnamespace: "0",
    gsrlimit: String(SEARCH_LIMIT),
    prop: withVariants ? "info|pageprops" : "info",
    format: "json",
    formatversion: "2",
    origin: "*",
  });
  if (withVariants) {
    params.set("inprop", "varianttitles");
    params.set("ppprop", "disambiguation");
  }
  return `https://${lang}.wikisource.org/w/api.php?${params}`;
};

const isMediaWikiError = (data: unknown) =>
  typeof (data as { error?: unknown })?.error === "object" &&
  (data as { error?: unknown }).error !== null;

/** 从 MediaWiki 响应里取出书名匹配的篇目；跳过章节子页面和消歧义页 */
export const parseWikisourceSearch = (
  data: unknown,
  lang: string,
  queries: string[]
): StoreBook[] => {
  const pages =
    (data as { query?: { pages?: WikisourcePage[] } })?.query?.pages || [];
  return [...pages]
    .sort((a, b) => (a.index || 0) - (b.index || 0))
    .flatMap((page) => {
      const title = page.title || "";
      if (!title || title.includes("/")) return [];
      if (page.pageprops?.disambiguation !== undefined) return [];
      const titles = [title, ...Object.values(page.varianttitles || {})];
      if (!titles.some((item) => isTitleMatch(item, queries))) return [];
      const params = new URLSearchParams({
        lang,
        page: title,
        format: "epub-3",
      });
      const entry: OPDSEntry = {
        id: `wikisource-${lang}-${title}`,
        title,
        authors: [],
        summary: "",
        coverUrl: "",
        thumbnailUrl: "",
        links: [
          {
            href: `https://ws-export.wmcloud.org/?${params}`,
            type: "application/epub+zip",
            rel: "http://opds-spec.org/acquisition/open-access",
            title: "EPUB",
          },
        ],
        updated: "",
        isNavigation: false,
        publisher: "Wikisource",
        language: lang,
        pubDate: "",
        rights: "",
        categories: [],
      };
      return [
        { id: entry.id, title, author: "", coverUrl: "", detailUrl: "", entry },
      ];
    })
    .slice(0, MAX_MATCHES_PER_SOURCE);
};

const ARCHIVE_METADATA = "https://archive.org/metadata/";

// 图书馆扫描、Gutenberg 馆藏，加上标了公版标记（CC PDM / CC0）的条目；排除仅供借阅的在版书。
// 中国国家图书馆善本（national-library-china-rare-books）是馆方上传的古籍扫描，按册分条目。
const ARCHIVE_FILTER =
  "mediatype:texts AND (collection:(gutenberg OR americana OR europeanlibraries OR toronto" +
  " OR national-library-china-rare-books) OR licenseurl:*publicdomain*)" +
  " AND NOT collection:(inlibrary OR printdisabled)";

export const buildArchiveSearchUrl = (query: string): string => {
  // 去掉会破坏检索语法的标点，只保留文字
  const words = query.replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const params = new URLSearchParams({
    // 短语匹配，避免「史記」命中《廿二史劄記》这类只含其中几个字的书
    q: `title:("${words}") AND ${ARCHIVE_FILTER}`,
    rows: String(SEARCH_LIMIT),
    output: "json",
  });
  for (const field of ["identifier", "title", "creator"])
    params.append("fl[]", field);
  params.append("sort[]", "downloads desc");
  return `https://archive.org/advancedsearch.php?${params}`;
};

interface ArchiveDoc {
  identifier?: string;
  title?: string;
  creator?: string | string[];
}

// 古籍扫描按册上传，书名形如「史記 一百三十卷 第23冊」
const ARCHIVE_VOLUME = /\s*第\s*([0-9０-９一二三四五六七八九十百〇零]+)\s*[冊册]\s*$/u;
const CHINESE_DIGITS = "〇一二三四五六七八九";

/** 册号转数字，「十二」「一百零三」等也能识别；认不出的排在最后 */
const parseVolumeNumber = (text: string): number => {
  const ascii = text.normalize("NFKC");
  if (/^\d+$/.test(ascii)) return Number(ascii);
  let total = 0;
  let digit = 0;
  for (const ch of text) {
    const value = CHINESE_DIGITS.indexOf(ch);
    if (value >= 0) digit = value;
    else if (ch === "零") digit = 0;
    else if (ch === "十" || ch === "百") {
      total += (digit || 1) * (ch === "十" ? 10 : 100);
      digit = 0;
    } else return Infinity;
  }
  return total + digit || Infinity;
};

/** 同一部书的多册只保留册号最小的一册，占用一个结果位置；其余条目保持原顺序 */
const mergeArchiveVolumes = (docs: ArchiveDoc[]): ArchiveDoc[] => {
  const firstVolume = new Map<string, { doc: ArchiveDoc; volume: number }>();
  const result: (ArchiveDoc | string)[] = [];
  for (const doc of docs) {
    const match = doc.title?.match(ARCHIVE_VOLUME);
    if (!match || !doc.title) {
      result.push(doc);
      continue;
    }
    const key = normalizeTitle(doc.title.slice(0, match.index));
    const volume = parseVolumeNumber(match[1]);
    const seen = firstVolume.get(key);
    if (!seen) {
      firstVolume.set(key, { doc, volume });
      result.push(key);
    } else if (volume < seen.volume) {
      firstVolume.set(key, { doc, volume });
    }
  }
  return result.map((item) =>
    typeof item === "string" ? firstVolume.get(item)!.doc : item
  );
};

export const parseArchiveSearch = (
  data: unknown,
  queries: string[]
): StoreBook[] => {
  const docs =
    (data as { response?: { docs?: ArchiveDoc[] } })?.response?.docs || [];
  return mergeArchiveVolumes(docs)
    .flatMap((doc) => {
      if (!doc.identifier || !doc.title || !isTitleMatch(doc.title, queries))
        return [];
      return [
        {
          id: `archive-${doc.identifier}`,
          title: doc.title,
          author: [doc.creator || []].flat().join(", "),
          coverUrl: "",
          detailUrl: ARCHIVE_METADATA + encodeURIComponent(doc.identifier),
          entry: null,
        },
      ];
    })
    .slice(0, MAX_MATCHES_PER_SOURCE);
};

interface ArchiveFile {
  name?: string;
  private?: string;
  // original 是上传的原件，derivative 是 Archive 自动生成的 OCR 等派生文件
  source?: string;
  // 字节数，元数据里是字符串
  size?: string;
}

// 整本书会一次读进内存再导入，几百 MB 的扫描件不提供直接下载，用户可到网站上查看
export const ARCHIVE_MAX_FILE_BYTES = 200 * 1024 * 1024;

const formatFileSize = (bytes: number) =>
  bytes >= 1024 * 1024
    ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1024))} KB`;

/** 文件名不固定，需从元数据的文件清单里取；加密、受限或过大的文件不可下载，原件优先 */
export const parseArchiveFiles = (data: unknown): OPDSLink[] => {
  const { metadata, files } = (data || {}) as {
    metadata?: { identifier?: string; "access-restricted-item"?: string };
    files?: ArchiveFile[];
  };
  const id = metadata?.identifier;
  if (!id || metadata?.["access-restricted-item"] === "true") return [];
  const pick = (ext: string, type: string): OPDSLink[] => {
    const file = (files || [])
      .filter(
        (f) =>
          f.name?.toLowerCase().endsWith("." + ext) &&
          f.private !== "true" &&
          !/_(lcp|encrypted|text)\.\w+$/i.test(f.name) &&
          !(Number(f.size) > ARCHIVE_MAX_FILE_BYTES)
      )
      .sort((a, b) => Number(b.source === "original") - Number(a.source === "original"))[0];
    if (!file?.name) return [];
    const path = file.name.split("/").map(encodeURIComponent).join("/");
    const size = Number(file.size);
    return [
      {
        href: `https://archive.org/download/${encodeURIComponent(id)}/${path}`,
        type,
        rel: "http://opds-spec.org/acquisition/open-access",
        title: ext.toUpperCase() + (size > 0 ? ` · ${formatFileSize(size)}` : ""),
      },
    ];
  };
  return [
    ...pick("epub", "application/epub+zip"),
    ...pick("pdf", "application/pdf"),
  ];
};

/**
 * 在单个书源里按候选书名搜索，返回书名匹配的条目。
 */
export const findInSource = async (
  source: BookSource,
  queries: string[]
): Promise<StoreBook[]> => {
  if (source.type === "openstax") {
    return matchOpenStax(await getOpenStaxCatalog(), queries);
  }
  return searchByQueries(queries, async (query) => {
    if (source.type === "zlibrary") {
      const response = await fetchWithPolicy(buildSearchUrl(source, query));
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const doc = new DOMParser().parseFromString(await response.text(), "text/html");
      const cards = doc.querySelectorAll("z-bookcard");
      if (!cards.length && !doc.querySelector(".notFound, #searchResultBox")) {
        throw new Error("Unrecognized Z-Library search page");
      }
      return Array.from(cards).flatMap((card) => {
        const title = card.querySelector('[slot="title"]')?.textContent?.trim();
        const href = card.getAttribute("href");
        if (!title || !href || !matchesWebsiteTitle(title, queries)) return [];
        const url = URL.canParse(href, source.homepage) ? new URL(href, source.homepage) : null;
        const id = url?.pathname.match(/^\/book\/(\d+)\/[\w-]+(?:\/|$)/)?.[1];
        if (!id || !url || url.origin !== source.homepage || url.username || url.password) return [];
        return [{
          id: `zlibrary-${id}`, title, websiteUrl: url.origin + url.pathname,
          author: card.querySelector('[slot="author"]')?.textContent?.trim() || "",
          coverUrl: "", detailUrl: "", entry: null,
        }];
      });
    }
    if (source.type === "shuge" || source.type === "googlebooks") {
      return searchWebsiteEditions(source, query, queries);
    }
    if (source.type === "ctext") {
      return parseCtextSearch(await fetchJson(buildSearchUrl(source, query)), queries);
    }
    if (source.type === "wikisource") {
      const lang = source.lang || "en";
      let data = await fetchJson(buildWikisourceSearchUrl(lang, query));
      // 接口不认识 varianttitles 时整次检索会失败，退回只用标题匹配
      if (isMediaWikiError(data)) {
        data = await fetchJson(buildWikisourceSearchUrl(lang, query, false));
      }
      return parseWikisourceSearch(data, lang, queries);
    }
    if (source.type === "archive") {
      const url = buildArchiveSearchUrl(query);
      return parseArchiveSearch(await fetchJson(url), queries);
    }
    const feed = await fetchOPDSFeed(buildSearchUrl(source, query));
    return feed.entries
      .map((entry) => toStoreBook(entry, source))
      .filter(
        (b): b is StoreBook => b !== null && isTitleMatch(b.title, queries)
      );
  });
};

/**
 * 取一本书源条目的可下载链接；Gutenberg 等列表条目需要再请求详情 feed。
 */
export const resolveDownloadLinks = async (
  book: StoreBook
): Promise<OPDSLink[]> => {
  if (book.entry) return toStoreBookDetail([book.entry], book).downloadLinks;
  if (!book.detailUrl) return [];
  if (book.detailUrl.startsWith(ARCHIVE_METADATA)) {
    return parseArchiveFiles(await fetchJson(book.detailUrl));
  }
  const feed = await fetchOPDSFeed(book.detailUrl);
  return toStoreBookDetail(feed.entries, book).downloadLinks;
};
