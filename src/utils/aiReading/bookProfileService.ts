// AI 伴读 v3 K-A：书籍识别与书籍档案的生成与缓存（渲染进程）。
// 缓存：<数据目录>/ai-reading/<bookKey>/identity.json（K1）、profile.json（K2）；
// 档案生成后把其中的导读写入 guide.json（source = "knowledge"），现有组件直接复用。
// 任务状态放在模块级，关闭面板不会中断；一次只跑一本书。
import { getStorageLocation } from "../common";
import { getPrompt } from "./aiGateway";
import { AiTaskError, RunningTask, hasAiBackend, runStructured } from "./chapterPointsService";
import { deleteBookGuide, loadBookGuide, saveBookGuide } from "./bookGuideService";
import {
  BOOK_IDENTITY_SCHEMA,
  BOOK_PROFILE_BATCH_SCHEMA,
  BOOK_PROFILE_SCHEMA,
  BOOK_PROFILE_VERSION,
  BookIdentity,
  BookProfile,
  buildBookIdentityPrompt,
  buildBookProfilePrompt,
  indexFingerprint,
  isProfileValid,
  mergeProfileBatches,
  profileChapterOf,
  profileChapters,
  splitProfileBatches,
  toBookIdentity,
  toBookProfile,
} from "./bookProfile";
import { BookIndex, IndexChapter, detectBookLanguage } from "./indexText";
import { profileLanguageLine } from "./companionLanguage";
import { buildChapterPreview } from "./readingGoals";
import { loadChapterPoints } from "./chapterPointsService";
import { loadReadingGoals } from "./readingGoalsService";
import { loadPeerSummary } from "./peerSummaryService";
import { difficultiesForChapter } from "./peerSummary";

/** 用户对本书伴读来源的手动选择；没有选择时按熟悉度自动决定 */
export type SourceOverride = "knowledge" | "text";

interface IdentityFile {
  version: number;
  bookKey: string;
  indexHash: string;
  /** 只手动选了来源、还没识别时为 null */
  identity: BookIdentity | null;
  override?: SourceOverride;
  costUsd: number;
  createdAt: number;
}

const bookFile = (bookKey: string, name: string) =>
  window.electronAPI.path.join(getStorageLocation() || "", "ai-reading", bookKey, name);

const readJson = (file: string): unknown => {
  const fs = window.electronAPI.fs;
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, "utf8"));
};

const writeJson = (bookKey: string, name: string, data: unknown) => {
  const fs = window.electronAPI.fs;
  const dir = window.electronAPI.path.join(getStorageLocation() || "", "ai-reading", bookKey);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(bookFile(bookKey, name), JSON.stringify(data, null, 1));
};

const loadIdentityFile = (index: BookIndex): IdentityFile | null => {
  try {
    const data = readJson(bookFile(index.bookKey, "identity.json")) as Partial<IdentityFile> | null;
    return data &&
      data.version === BOOK_PROFILE_VERSION &&
      data.bookKey === index.bookKey &&
      data.indexHash === indexFingerprint(index) &&
      (data.identity || data.override)
      ? (data as IdentityFile)
      : null;
  } catch (e) {
    console.warn("AI identity cache unreadable", e);
    return null;
  }
};

export const loadBookIdentity = (index: BookIndex): BookIdentity | null =>
  loadIdentityFile(index)?.identity || null;

export const loadBookProfile = (index: BookIndex): BookProfile | null => {
  try {
    const data = readJson(bookFile(index.bookKey, "profile.json")) as Partial<BookProfile> | null;
    return isProfileValid(data, index) ? data : null;
  } catch (e) {
    console.warn("AI profile cache unreadable", e);
    return null;
  }
};

/**
 * 本书采用的伴读来源：
 * - 手动选过的以手动为准；
 * - 否则按识别结果：不熟悉的书逐章读原文，其余用模型知识；
 * - 还没识别时为 unknown。
 */
export const getCompanionSource = (index: BookIndex): "knowledge" | "text" | "unknown" => {
  const file = loadIdentityFile(index);
  if (file?.override) return file.override;
  if (!file?.identity) return "unknown";
  return file.identity.familiarity === "unfamiliar" ? "text" : "knowledge";
};

export const getSourceOverride = (index: BookIndex): SourceOverride | null =>
  loadIdentityFile(index)?.override || null;

/**
 * 手动切换来源，guide.json 随之切换（profile.json 保留，可随时切回）：
 * - 切到知识模式且已有档案：把档案里的导读写回 guide.json（覆盖原文导读，原文导读可重新生成，已有章节要点不受影响）；
 * - 切到原文模式：去掉 guide.json 里的知识导读，导读页回到「逐章读原文生成」。
 */
export const setSourceOverride = (index: BookIndex, override: SourceOverride) => {
  const file = loadIdentityFile(index);
  writeJson(index.bookKey, "identity.json", {
    version: BOOK_PROFILE_VERSION,
    bookKey: index.bookKey,
    indexHash: indexFingerprint(index),
    identity: file?.identity || null,
    costUsd: file?.costUsd || 0,
    createdAt: file?.createdAt || Date.now(),
    override,
  } satisfies IdentityFile);
  const guide = loadBookGuide(index.bookKey);
  if (override === "knowledge") {
    const profile = loadBookProfile(index);
    if (profile && guide?.source !== "knowledge") saveBookGuide(profile.guide);
  } else if (guide?.source === "knowledge") {
    deleteBookGuide(index.bookKey);
  }
  emit();
};

// ---------- 后台任务 ----------

export type ProfileJobState = {
  bookKey: string;
  phase: "identify" | "profile" | "done" | "error" | "cancelled";
  /** 生成档案前识别出模型不熟悉这本书，没有继续生成 */
  unfamiliar?: boolean;
  /** 分批生成档案时的进度 */
  part: number;
  parts: number;
  error?: AiTaskError | Error;
};

type Listener = (s: ProfileJobState | null) => void;

let job: {
  state: ProfileJobState;
  running: RunningTask | null;
  cancelled: boolean;
  /** 识别进行中时用户点了「生成导读」：识别完成后接着生成档案 */
  wantProfile: boolean;
} | null = null;
const listeners = new Set<Listener>();

const emit = () => {
  const snapshot = job ? { ...job.state } : null;
  listeners.forEach((l) => l(snapshot));
};

export const subscribeProfileJob = (listener: Listener) => {
  listeners.add(listener);
  listener(job ? { ...job.state } : null);
  return () => {
    listeners.delete(listener);
  };
};

const isActive = () => !!job && (job.state.phase === "identify" || job.state.phase === "profile");

export const getProfileJob = (bookKey: string) =>
  job && job.state.bookKey === bookKey ? { ...job.state } : null;

export const cancelProfileJob = (bookKey?: string) => {
  if (!job || !isActive() || (bookKey && job.state.bookKey !== bookKey)) return;
  job.cancelled = true;
  job.running?.cancel();
};

const begin = (bookKey: string, phase: ProfileJobState["phase"]) => {
  if (isActive()) {
    if (job!.state.bookKey === bookKey) return null;
    cancelProfileJob();
  }
  job = { state: { bookKey, phase, part: 0, parts: 0 }, running: null, cancelled: false, wantProfile: false };
  emit();
  const current = job;
  const set = (patch: Partial<ProfileJobState>) => {
    if (job !== current) return;
    current.state = { ...current.state, ...patch };
    emit();
  };
  return { current, set };
};

const finishWithError = (
  ctx: NonNullable<ReturnType<typeof begin>>,
  e: unknown
) => {
  if (ctx.current.cancelled) {
    ctx.set({ phase: "cancelled" });
    return;
  }
  ctx.set({ phase: "error", error: e instanceof Error ? e : new Error(String(e)) });
};

type BookMeta = { name: string; author?: string; publisher?: string };

const runIdentify = async (
  book: BookMeta,
  index: BookIndex,
  ctx: NonNullable<ReturnType<typeof begin>>
): Promise<BookIdentity> => {
  const chapters = profileChapters(index);
  const out = await runStructured({
    system: getPrompt("bookIdentity"),
    prompt: buildBookIdentityPrompt({
      bookTitle: book.name,
      author: book.author || "",
      publisher: book.publisher || "",
      chapters,
    }),
    schema: BOOK_IDENTITY_SCHEMA,
    onRunning: (t) => (ctx.current.running = t),
  });
  ctx.current.running = null;
  const identity = toBookIdentity(out.raw, chapters);
  const old = loadIdentityFile(index);
  writeJson(index.bookKey, "identity.json", {
    version: BOOK_PROFILE_VERSION,
    bookKey: index.bookKey,
    indexHash: indexFingerprint(index),
    identity,
    ...(old?.override ? { override: old.override } : {}),
    costUsd: out.costUsd,
    createdAt: Date.now(),
  } satisfies IdentityFile);
  return identity;
};

/**
 * K1：识别本书并判定熟悉度（一次短调用，结果缓存）。
 * 已有识别结果时直接返回；没有可用 AI 服务时不做任何事。
 */
export const identifyBook = async (book: BookMeta, index: BookIndex, force = false) => {
  if (!force && loadIdentityFile(index)?.identity) return;
  if (!hasAiBackend() || profileChapters(index).length === 0) return;
  const ctx = begin(index.bookKey, "identify");
  if (!ctx) return;
  try {
    await runIdentify(book, index, ctx);
    if (ctx.current.wantProfile && !ctx.current.cancelled) {
      await runProfile(book, index, ctx);
      return;
    }
    ctx.set({ phase: "done" });
  } catch (e) {
    finishWithError(ctx, e);
  }
};

/** K2：生成书籍档案（章节多时分批），完成后写 profile.json 与 guide.json */
export const startProfileJob = async (book: BookMeta, index: BookIndex) => {
  // 本书正在识别（打开面板时自动发起）：识别完成后接着生成
  if (isActive() && job!.state.bookKey === index.bookKey) {
    if (job!.state.phase === "identify") job!.wantProfile = true;
    return;
  }
  const ctx = begin(index.bookKey, "identify");
  if (ctx) await runProfile(book, index, ctx);
};

/** 生成档案（缺识别结果时先识别）；错误与取消都记在任务状态里，不抛出 */
const runProfile = async (book: BookMeta, index: BookIndex, ctx: NonNullable<ReturnType<typeof begin>>) => {
  try {
    const file = loadIdentityFile(index);
    const identity = file?.identity || (await runIdentify(book, index, ctx));
    if (ctx.current.cancelled) throw new AiTaskError("cancelled");
    // 模型不熟悉这本书时不硬写档案，除非用户手动选了知识模式
    if (identity.familiarity === "unfamiliar" && file?.override !== "knowledge") {
      ctx.set({ phase: "done", unfamiliar: true });
      return;
    }
    // 手动选了知识模式、但探针没通过的书，按「了解不完整」的要求写
    const promptIdentity =
      identity.familiarity === "unfamiliar" ? { ...identity, familiarity: "partial" as const } : identity;
    const chapters = profileChapters(index);
    const batches = splitProfileBatches(chapters);
    const languageLine = profileLanguageLine(detectBookLanguage(index.chapters));
    ctx.set({ phase: "profile", part: 0, parts: batches.length });
    const raws: unknown[] = [];
    let durationMs = 0;
    let costUsd = 0;
    for (let i = 0; i < batches.length; i++) {
      if (ctx.current.cancelled) throw new AiTaskError("cancelled");
      ctx.set({ part: i + 1 });
      const first = raws[0] as { mainline?: unknown } | undefined;
      const out = await runStructured({
        system: getPrompt("bookProfile"),
        prompt: buildBookProfilePrompt({
          bookTitle: book.name,
          author: book.author || "",
          identity: promptIdentity,
          chapters: batches[i],
          languageLine,
          batch:
            batches.length > 1
              ? {
                  part: i + 1,
                  parts: batches.length,
                  total: chapters.length,
                  mainline: typeof first?.mainline === "string" ? first.mainline : "",
                }
              : undefined,
        }),
        schema: i === 0 ? BOOK_PROFILE_SCHEMA : BOOK_PROFILE_BATCH_SCHEMA,
        onRunning: (t) => (ctx.current.running = t),
      });
      ctx.current.running = null;
      raws.push(out.raw);
      durationMs += out.durationMs;
      // 通用接口拿不到花费（-1），有一次拿不到就整体记为未知
      costUsd = costUsd < 0 || out.costUsd < 0 ? -1 : costUsd + out.costUsd;
    }
    let profile: BookProfile;
    try {
      profile = toBookProfile(mergeProfileBatches(raws), { index, chapters, identity, costUsd, durationMs });
    } catch (e) {
      throw new AiTaskError("bad-output");
    }
    writeJson(index.bookKey, "profile.json", profile);
    saveBookGuide(profile.guide);
    ctx.set({ phase: "done" });
  } catch (e) {
    ctx.current.running = null;
    finishWithError(ctx, e);
  }
};

// ---------- 读前内容 ----------

/**
 * 组装某章的读前内容（书页预读卡与面板「本章」标签共用），只读缓存、不调用 AI：
 * 导读、本章要点、阅读目标、读者难点；知识模式下再加书籍档案里本章的问题与难点。
 */
export const loadChapterPreview = (index: BookIndex, chapter: IndexChapter) => {
  const useProfile = getCompanionSource(index) === "knowledge";
  const profileChapter = useProfile ? profileChapterOf(loadBookProfile(index), chapter.docIndex) : null;
  return buildChapterPreview({
    docIndex: chapter.docIndex,
    chapterText: chapter.text,
    guide: loadBookGuide(index.bookKey),
    points: loadChapterPoints(index.bookKey, chapter),
    goals: loadReadingGoals(index.bookKey),
    peerDifficulties: difficultiesForChapter(loadPeerSummary(index.bookKey), chapter.docIndex).map((p) => p.point),
    profileQuestion: profileChapter?.question,
    profileHardSpots: profileChapter?.hardSpots,
  });
};
