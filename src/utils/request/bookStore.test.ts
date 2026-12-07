import { describe, expect, it, vi } from "vitest";

// utils/common 依赖浏览器环境的库，这里只需要 supportedFormats
vi.mock("../common", () => ({ supportedFormats: [".epub", ".mobi"] }));
import { bookSourceList } from "../../constants/bookSourceList";
import {
  ARCHIVE_MAX_FILE_BYTES,
  buildArchiveSearchUrl,
  buildSearchUrl,
  findInSource,
  isTitleMatch,
  matchesShugeTitle,
  matchOpenStax,
  parseArchiveFiles,
  parseArchiveSearch,
  parseWikisourceSearch,
  resolveDownloadLinks,
  stripTitleSuffix,
  toStoreBook,
  toStoreBookDetail,
  withClassicAliases,
  withTraditionalVariants,
} from "./bookStore";
import { downloadOPDSFile } from "./opds";
import type { OPDSEntry, OPDSLink } from "./opds";

const gutenberg = bookSourceList.find((s) => s.id === "gutenberg")!;

const entry = (links: OPDSLink[], extra: Partial<OPDSEntry> = {}): OPDSEntry => ({
  id: "id",
  title: "Frankenstein",
  authors: [],
  summary: "",
  coverUrl: "",
  thumbnailUrl: "",
  links,
  updated: "",
  isNavigation: false,
  publisher: "",
  language: "",
  pubDate: "",
  rights: "",
  categories: [],
  ...extra,
});

const epub = (href: string): OPDSLink => ({
  href,
  type: "application/epub+zip",
  rel: "http://opds-spec.org/acquisition",
});

describe("bookStore", () => {
  it("把 Gutenberg 列表条目转成书籍卡片并推导封面", () => {
    const book = toStoreBook(
      entry(
        [
          {
            href: "https://www.gutenberg.org/ebooks/84.opds",
            type: "application/atom+xml;profile=opds-catalog",
            rel: "subsection",
          },
        ],
        { summary: "Mary Wollstonecraft Shelley" }
      ),
      gutenberg
    );
    expect(book).toMatchObject({
      author: "Mary Wollstonecraft Shelley",
      detailUrl: "https://www.gutenberg.org/ebooks/84.opds",
      coverUrl:
        "https://www.gutenberg.org/cache/epub/84/pg84.cover.medium.jpg",
      entry: null,
    });
  });

  it("过滤掉作者/主题等导航条目", () => {
    expect(
      toStoreBook(
        entry([
          {
            href: "https://www.gutenberg.org/ebooks/authors/search.opds/?query=x",
            type: "application/atom+xml;profile=opds-catalog",
            rel: "subsection",
          },
        ]),
        gutenberg
      )
    ).toBeNull();
  });

  it("合并多个版本的下载链接并去重", () => {
    const fallback = toStoreBook(entry([epub("https://a/1.epub")]), gutenberg)!;
    const detail = toStoreBookDetail(
      [
        entry([epub("https://a/1.epub")], { summary: "<p>s</p>" }),
        entry([epub("https://a/1.epub"), epub("https://a/2.epub")]),
      ],
      fallback
    );
    expect(detail.downloadLinks.map((l) => l.href)).toEqual([
      "https://a/1.epub",
      "https://a/2.epub",
    ]);
    expect(detail.summary).toBe("<p>s</p>");
  });

  it("下载链接 EPUB 优先、带图版本优先", () => {
    const fallback = toStoreBook(entry([epub("https://a/x.epub")]), gutenberg)!;
    const mobi: OPDSLink = {
      href: "https://a/84.kindle.images",
      type: "application/x-mobipocket-ebook",
      rel: "http://opds-spec.org/acquisition",
    };
    const detail = toStoreBookDetail(
      [
        entry([
          { ...epub("https://a/84.epub.noimages"), title: "EPUB (no images)" },
          mobi,
          epub("https://a/84.epub.images"),
          epub("https://a/84.epub3.images"),
        ]),
      ],
      fallback
    );
    expect(detail.downloadLinks.map((l) => l.href)).toEqual([
      "https://a/84.epub3.images",
      "https://a/84.epub.images",
      "https://a/84.epub.noimages",
      "https://a/84.kindle.images",
    ]);
  });

  it("搜索关键词会被编码", () => {
    expect(buildSearchUrl(gutenberg, " 紅樓 ")).toBe(
      "https://www.gutenberg.org/ebooks/search.opds/?query=%E7%B4%85%E6%A8%93"
    );
  });

  it("Atom enclosure 下载链接视为可下载书籍", () => {
    const source = bookSourceList.find((s) => s.id === "standardebooks")!;
    const book = toStoreBook(
      entry([
        {
          href: "https://se/a.epub",
          type: "application/epub+zip",
          rel: "enclosure",
        },
      ]),
      source
    );
    expect(book?.entry).not.toBeNull();
    expect(book?.detailUrl).toBe("");
  });

  it("所有书源 id 唯一且至少有一个分类", () => {
    const ids = bookSourceList.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const s of bookSourceList) {
      expect(s.categories.length).toBeGreaterThan(0);
      expect(s.searchTemplate).toContain("{searchTerms}");
    }
  });

  it("书名匹配忽略大小写、标点和副标题", () => {
    expect(isTitleMatch("Frankenstein; Or, The Modern Prometheus", ["Frankenstein"])).toBe(true);
    expect(isTitleMatch("The Adventures of Sherlock Holmes", ["the adventures of sherlock holmes"])).toBe(true);
    expect(isTitleMatch("红楼梦（全二册）", ["红楼梦"])).toBe(true);
    expect(isTitleMatch("Pride and Prejudice", ["Frankenstein"])).toBe(false);
    // 单字书名容易误匹配，不参与比对
    expect(isTitleMatch("It", ["I"])).toBe(false);
  });

  it("每个书源都配置了网站搜索页", () => {
    for (const s of bookSourceList) {
      expect(s.webSearchTemplate).toMatch(/^https:\/\/.*\{searchTerms\}/);
    }
  });

  it("OpenStax 按书名匹配，在售版本优先，没有 PDF 的跳过", () => {
    const catalog = [
      { id: 1, title: "Calculus Volume 1", book_state: "retired", high_resolution_pdf_url: "https://a/old.pdf" },
      { id: 2, title: "Calculus Volume 1", book_state: "live", high_resolution_pdf_url: "https://a/new.pdf",
        authors: [{ value: { name: "Gilbert Strang", senior_author: true } }, { value: { name: "X", senior_author: false } }] },
      { id: 3, title: "Calculus Volume 1", book_state: "live" },
      { id: 4, title: "Biology 2e", book_state: "live", high_resolution_pdf_url: "https://a/bio.pdf" },
    ];
    const found = matchOpenStax(catalog, ["Calculus Volume 1"]);
    expect(found.map((b) => b.id)).toEqual(["openstax-2", "openstax-1"]);
    expect(found[0].author).toBe("Gilbert Strang");
    expect(found[0].entry?.links[0]).toMatchObject({ href: "https://a/new.pdf", type: "application/pdf" });
  });

  it("维基文库用简体书名匹配繁体标题，跳过子页面和消歧义页", () => {
    const variants = { "zh-hans": "红楼梦", "zh-hant": "紅樓夢" };
    const data = {
      query: {
        pages: [
          { index: 3, title: "紅樓夢/第001回", varianttitles: variants },
          { index: 1, title: "紅樓夢 (消歧義)", varianttitles: variants, pageprops: { disambiguation: "" } },
          { index: 2, title: "紅樓夢", varianttitles: variants },
        ],
      },
    };
    const found = parseWikisourceSearch(data, "zh", ["红楼梦"]);
    expect(found.map((b) => b.title)).toEqual(["紅樓夢"]);
    const href = new URL(found[0].entry!.links[0].href);
    expect(href.searchParams.get("page")).toBe("紅樓夢");
    expect(parseWikisourceSearch({}, "zh", ["红楼梦"])).toEqual([]);
  });

  it("下载拿到人机验证 HTML 页时报错，而不是当作 EPUB 导入", async () => {
    const [book] = parseWikisourceSearch(
      { query: { pages: [{ index: 1, title: "Frankenstein" }] } },
      "en",
      ["Frankenstein"]
    );
    const [link] = await resolveDownloadLinks(book);
    expect(link.href).toBe(
      "https://ws-export.wmcloud.org/?lang=en&page=Frankenstein&format=epub-3"
    );
    // ws-export 的 Anubis 对浏览器 UA 返回 200 + text/html 的验证页
    vi.stubGlobal("fetch", vi.fn(async () =>
      new Response("<title>Making sure you're not a bot!</title>", {
        headers: { "content-type": "text/html; charset=utf-8" },
      })
    ));
    try {
      await expect(downloadOPDSFile("Frankenstein", link)).rejects.toThrow(/HTML/);
      vi.stubGlobal("fetch", vi.fn(async () =>
        new Response(new Uint8Array([0x50, 0x4b, 3, 4]), {
          headers: { "content-type": "application/epub+zip" },
        })
      ));
      const file = await downloadOPDSFile("Frankenstein", link);
      expect(file.name).toBe("Frankenstein.epub");
      expect(file.size).toBe(4);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("Internet Archive 只查公版馆藏并从文件清单取下载链接", () => {
    const q = new URL(buildArchiveSearchUrl('Dune: "Part" (1)')).searchParams.get("q");
    expect(q).toContain('title:("Dune Part 1") AND');
    expect(q).toContain("NOT collection:(inlibrary OR printdisabled)");
    expect(q).toContain("national-library-china-rare-books");
    expect(q).toContain("OR licenseurl:*publicdomain*)");
    const found = parseArchiveSearch(
      { response: { docs: [{ identifier: "a1", title: "Frankenstein", creator: ["Shelley"] }, { identifier: "b", title: "Other" }] } },
      ["Frankenstein"]
    );
    expect(found).toMatchObject([{ author: "Shelley", detailUrl: "https://archive.org/metadata/a1" }]);
    const files = [{ name: "a1_lcp.epub" }, { name: "x.pdf", private: "true" }, { name: "my book.epub" }];
    expect(parseArchiveFiles({ metadata: { identifier: "a1" }, files }).map((l) => l.href)).toEqual([
      "https://archive.org/download/a1/my%20book.epub",
    ]);
    expect(parseArchiveFiles({ metadata: { identifier: "a1", "access-restricted-item": "true" }, files })).toEqual([]);
  });

  it("Internet Archive 古籍多册只保留册号最小的一册", () => {
    const docs = [
      { identifier: "v23", title: "史記 一百三十卷 第23冊" },
      { identifier: "pg", title: "史記" },
      { identifier: "v十二", title: "史記 一百三十卷 第十二冊" },
      { identifier: "v3", title: "史記 一百三十卷 第3冊" },
      { identifier: "other", title: "史記 八十卷 第1冊" },
    ];
    expect(parseArchiveSearch({ response: { docs } }, ["史記"]).map((b) => b.id)).toEqual([
      "archive-v3", "archive-pg", "archive-other",
    ]);
  });

  it("Internet Archive 优先取原件，跳过超过大小上限的文件", () => {
    const big = String(ARCHIVE_MAX_FILE_BYTES + 1);
    const files = [
      { name: "scan.epub", source: "derivative", size: "1000" },
      { name: "book.epub", source: "original", size: String(3 * 1024 * 1024) },
      { name: "huge.pdf", source: "original", size: big },
      { name: "small.pdf", source: "derivative" },
    ];
    expect(parseArchiveFiles({ metadata: { identifier: "a1" }, files })).toMatchObject([
      { href: "https://archive.org/download/a1/book.epub", title: "EPUB · 3.0 MB" },
      { href: "https://archive.org/download/a1/small.pdf", title: "PDF" },
    ]);
  });

  it("维基文库接口不认识 varianttitles 时退回普通检索", async () => {
    const source = bookSourceList.find((s) => s.id === "wikisource-zh")!;
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      calls.push(url);
      return Response.json(
        calls.length === 1
          ? { error: { code: "unknown_inprop" } }
          : { query: { pages: [{ index: 1, title: "紅樓夢" }] } }
      );
    }));
    const found = await findInSource(source, ["紅樓夢"]);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toContain("inprop=varianttitles");
    expect(calls[1]).not.toContain("inprop");
    expect(found.map((b) => b.title)).toEqual(["紅樓夢"]);
    vi.unstubAllGlobals();
  });

  it("按书源类型完成检索和下载链接解析", async () => {
    const source = bookSourceList.find((s) => s.id === "archive")!;
    vi.stubGlobal("fetch", vi.fn(async (url: string) =>
      Response.json(
        url.includes("/metadata/")
          ? { metadata: { identifier: "a1" }, files: [{ name: "a1.epub" }] }
          : { response: { docs: [{ identifier: "a1", title: "Frankenstein" }] } }
      )
    ));
    const [book] = await findInSource(source, ["Frankenstein"]);
    expect(await resolveDownloadLinks(book)).toHaveLength(1);
    vi.unstubAllGlobals();
  });

  it("书格接受带刊刻、批评修饰和版本说明的刻本书名，不收图咏、选本", () => {
    const match = (title: string, queries: string[]) => matchesShugeTitle(title, queries);
    expect(match("新刻全像水浒传", ["水浒传"])).toBe(true);
    expect(match("李卓吾先生批评西游记", ["西游记"])).toBe(true);
    expect(match("资治通鉴（吴勉学刊本）", ["资治通鉴"])).toBe(true);
    expect(match("毛诗（仿宋相台五经本）", ["诗经", "毛诗"])).toBe(true);
    expect(match("新镌通俗演义三国志传", ["三国演义（全二册）", "三国志传"])).toBe(true);
    expect(match("红楼梦图咏", ["红楼梦"])).toBe(false);
    expect(match("史记菁华录", ["史记"])).toBe(false);
    expect(match("水浒全图", ["水浒传"])).toBe(false);
    expect(match("孝经", ["经"])).toBe(false);
  });

  it("书格匹配作品书页，不把相关作品、外站地址或书页当下载", async () => {
    const source = bookSourceList.find((s) => s.id === "shuge")!;
    const url = "https://www.shuge.org/view/hong_lou_meng/";
    vi.stubGlobal("fetch", vi.fn(async () => Response.json([
      { id: 1, title: "红楼梦图咏", url },
      { id: 2, title: "红楼梦", url: "https://example.com/view/book/" },
      { id: 3, title: "红楼梦", url },
    ])));
    try {
      const books = await findInSource(source, ["红楼梦"]);
      expect(books).toMatchObject([{ id: "shuge-3", websiteUrl: url }]);
      expect(await resolveDownloadLinks(books[0])).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("Google 图书只返回开放全文的同名版本", async () => {
    const source = bookSourceList.find((s) => s.id === "googlebooks")!;
    const volumeInfo = { title: "Dune", authors: ["Frank Herbert"] };
    const items = ["PARTIAL", "NO_PAGES", "ALL_PAGES"].map((viewability) => ({
      id: viewability, volumeInfo, accessInfo: { viewability },
    }));
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ items })));
    try {
      expect(new URL(buildSearchUrl(source, "Dune")).searchParams.get("filter")).toBe("free-ebooks");
      expect(await findInSource(source, ["Dune"])).toMatchObject([{
        author: "Frank Herbert", websiteUrl: "https://books.google.com/books?id=ALL_PAGES&printsec=frontcover",
      }]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("古典名著追加别名，带册数后缀的书名也能命中；其他书不变", () => {
    expect(withClassicAliases(["三国演义（全二册）"])).toEqual([
      "三国演义（全二册）", "三国演义", "三国志演义", "三国志通俗演义", "三国志传",
    ]);
    expect(withClassicAliases(["石头记"])).toEqual(["石头记", "红楼梦"]);
    expect(withClassicAliases(["Dune", "三体"])).toEqual(["Dune", "三体"]);
  });

  it("去掉书名里的册数、版本等后缀，过短时保留原书名", () => {
    expect(stripTitleSuffix("三国演义（全二册）")).toBe("三国演义");
    expect(stripTitleSuffix("三国演义（上下） : 三国演义大字本")).toBe("三国演义");
    expect(stripTitleSuffix("Dune: Part One")).toBe("Dune");
    expect(stripTitleSuffix("红楼梦")).toBe("红楼梦");
    expect(stripTitleSuffix("X（新版）")).toBe("X（新版）");
  });

  it("中文书名追加繁体写法，原书名在前；外文书名不变", async () => {
    expect(await withTraditionalVariants(["红楼梦", "Dream of the Red Chamber"])).toEqual([
      "红楼梦", "Dream of the Red Chamber", "紅樓夢",
    ]);
    expect(await withTraditionalVariants(["儒林外史"])).toEqual(["儒林外史"]);
    expect(await withTraditionalVariants(["Dune"])).toEqual(["Dune"]);
  });

  it("ctext 只收同名书，精校本和维基本分别跳到对应网页", async () => {
    const source = bookSourceList.find((s) => s.id === "ctext")!;
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ books: [
      { title: "史記", urn: "ctp:shiji" },
      { title: "史記正義", urn: "ctp:wb710475" },
      { title: "史記", urn: "ctp:wb948371" },
      { title: "史記", urn: "ctp:shiji/wu-di-ben-ji" },
    ] })));
    try {
      const books = await findInSource(source, ["史记", "史記"]);
      expect(books.map((b) => b.websiteUrl)).toEqual([
        "https://ctext.org/shiji/zh",
        "https://ctext.org/wiki.pl?if=gb&res=948371",
      ]);
      expect(await resolveDownloadLinks(books[0])).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
