import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import toast from "react-hot-toast";
import { isElectron } from "react-device-detect";
import { ConfigService } from "../../../assets/lib/kookit-extra-browser.min";
import { useAppStore } from "../../../store/useAppStore";
import { loadCachedIndex } from "../../../utils/aiReading/bookIndex";
import type { BookIndex } from "../../../utils/aiReading/indexText";
import { BookGuide, guideEntryFor } from "../../../utils/aiReading/bookGuide";
import type { BookGenre } from "../../../utils/aiReading/bookProfile";
import { loadBookGuide, subscribeGuideJob } from "../../../utils/aiReading/bookGuideService";
import {
  getCompanionSource,
  loadBookIdentity,
  subscribeProfileJob,
} from "../../../utils/aiReading/bookProfileService";
import { hasAiBackend } from "../../../utils/aiReading/chapterPointsService";
import { getVisibleParagraphs } from "../../../utils/aiReading/pageDocs";
import { PageInput, toPageInput } from "../../../utils/aiReading/pageBriefService";
import type { PageBrief } from "../../../utils/aiReading/pageBrief";
import { jumpToChapter, onReaderPositionChange } from "../../../utils/aiReading/readerAdapter";
import { requestExplain } from "../../../utils/aiReading/guideNav";
import { subscribeMarksChanged } from "../../../utils/aiReading/readingMarksService";
import {
  BubbleKind,
  FrequencyState,
  ProactiveLevel,
  ProactiveSignal,
  canShowBubble,
  conceptsOnPage,
  downgradeLevel,
  enabledSignals,
  explainTargetOf,
  fastForwardKind,
  initialFrequency,
  recordOutcome,
  recordShown,
  resolveLevel,
  signalLevelOf,
} from "../../../utils/aiReading/proactiveRules";
import {
  IDLE_AFTER_MS,
  PagePos,
  PageTurn,
  accrueDwell,
  comparePos,
  detectBackFlip,
  dwellThreshold,
  isFastForward,
  pushDwell,
} from "../../../utils/aiReading/readingSignals";
import {
  PROACTIVE_LEVEL_KEY,
  getLastActivityAt,
  markReaderActivity,
  pageBriefWithinBudget,
} from "../../../utils/aiReading/proactiveService";
import "../chapterPreview/chapterPreview.css";
import "./proactiveBubble.css";

interface Bubble {
  id: number;
  kind: BubbleKind;
  text: string;
  docIndex: number;
  chapterKey: number;
  /** dwell：「拆开看看」时交给「没看懂」的文字 */
  explainText?: string;
  /** callback：概念首次出现的章节 */
  jumpTo?: number;
  collapsed: boolean;
  /** 读者展开 / 跳转 / 找回过 */
  engaged: boolean;
  /** 指针停在气泡上：不自动收起（不算作参与） */
  hovered: boolean;
}

/** 气泡出现后这么久无交互，自动收起成页边小圆点 */
const AUTO_COLLAPSE_MS = 8_000;
const TICK_MS = 5_000;
const MAX_TURNS = 30;
/** 记住最近这么多页的文字，回翻时用来找读者可能在找的概念 */
const MAX_PAGE_TEXTS = 20;

const posKey = (p: PagePos) => `${p.docIndex}:${p.page}`;

/**
 * AI 伴读 v3 P：书页主动层的气泡。根据阅读信号（停留过久、快速翻页、回翻）在书页右侧
 * 主动出现一句提示 + 1–2 个按钮；8 秒无交互自动收起成小圆点，点圆点找回。
 * 频率受档位、每章上限、间隔、连续被关闭自动降档与每日预算控制。
 * 设计见 docs/ai-reading/proactive-companion-design.md §5。
 */
const ProactiveBubble = () => {
  const { t } = useTranslation();
  const htmlBook = useAppStore((s) => s.reader.htmlBook);
  const currentBook = useAppStore((s) => s.book.currentBook);
  const [bubble, setBubble] = useState<Bubble | null>(null);
  const bubbleRef = useRef<Bubble | null>(null);
  const freqRef = useRef<FrequencyState>(initialFrequency());
  /** 本次打开期间因连续被关闭而降的档数 */
  const downgradesRef = useRef(0);
  const indexRef = useRef<BookIndex | null>(null);
  /** 本书的导读与类型：打开书、清缓存、切换来源时读一次，避免每次翻页 / 计时都读文件 */
  const guideRef = useRef<BookGuide | null>(null);
  const genreRef = useRef<BookGenre | null>(null);
  const nextId = useRef(1);

  const updateBubble = (next: Bubble | null) => {
    bubbleRef.current = next;
    setBubble(next);
  };

  const effectiveLevel = (): ProactiveLevel => {
    let level = resolveLevel(ConfigService.getReaderConfig(PROACTIVE_LEVEL_KEY), genreRef.current);
    for (let i = 0; i < downgradesRef.current; i++) level = downgradeLevel(level);
    return level;
  };

  /** 气泡结束（被替换、关闭、换章）：记录读者的反应，连续被忽略时降档 */
  const finish = (outcome?: "engaged" | "dismissed") => {
    const b = bubbleRef.current;
    if (!b) return;
    const result = recordOutcome(freqRef.current, outcome || (b.engaged ? "engaged" : "dismissed"));
    freqRef.current = result.state;
    if (result.downgrade && effectiveLevel() !== "quiet") {
      downgradesRef.current++;
      toast(t("Fewer proactive hints from now on"), { id: "ai-proactive-downgrade" });
    }
    updateBubble(null);
  };

  // 自动收起
  useEffect(() => {
    if (!bubble || bubble.collapsed || bubble.engaged || bubble.hovered) return;
    const timer = setTimeout(() => {
      const b = bubbleRef.current;
      if (b && b.id === bubble.id) updateBubble({ ...b, collapsed: true });
    }, AUTO_COLLAPSE_MS);
    return () => clearTimeout(timer);
  }, [bubble?.id, bubble?.collapsed, bubble?.engaged, bubble?.hovered]);

  useEffect(() => {
    const rendition = htmlBook?.rendition;
    updateBubble(null);
    freqRef.current = initialFrequency();
    downgradesRef.current = 0;
    if (!isElectron || !rendition || !currentBook?.key) return;
    const loadBookState = () => {
      const index = (indexRef.current = loadCachedIndex(currentBook));
      guideRef.current = index ? loadBookGuide(index.bookKey) : null;
      genreRef.current = index ? loadBookIdentity(index)?.genre || null : null;
    };
    loadBookState();

    let disposed = false;
    let turns: PageTurn[] = [];
    let dwellHistory: number[] = [];
    let page: PageInput | null = null;
    let pos: PagePos | null = null;
    let activeMs = 0;
    let lastTick = Date.now();
    let dwellFired = false;
    const pageTexts = new Map<string, string>();
    let timer: ReturnType<typeof setTimeout> | null = null;

    const chapterKeyOf = (docIndex: number) => guideEntryFor(guideRef.current, docIndex)?.docIndex ?? docIndex;

    const isOn = (signal: ProactiveSignal) => enabledSignals(effectiveLevel()).includes(signal);

    const isKnowledge = () => {
      const index = indexRef.current;
      return !!index && getCompanionSource(index) === "knowledge" && hasAiBackend();
    };

    const show = (b: Omit<Bubble, "id" | "chapterKey" | "collapsed" | "engaged" | "hovered">) => {
      const chapterKey = chapterKeyOf(b.docIndex);
      const now = Date.now();
      if (!canShowBubble(freqRef.current, chapterKey, now)) return null;
      if (bubbleRef.current) finish();
      freqRef.current = recordShown(freqRef.current, chapterKey, now);
      const next: Bubble = { ...b, id: nextId.current++, chapterKey, collapsed: false, engaged: false, hovered: false };
      updateBubble(next);
      return next.id;
    };

    const patch = (id: number, p: Partial<Bubble>) => {
      const b = bubbleRef.current;
      if (b && b.id === id) updateBubble({ ...b, ...p });
    };

    const briefFor = (target: PageInput): Promise<PageBrief | null> => {
      const index = indexRef.current;
      if (!index) return Promise.resolve(null);
      return pageBriefWithinBudget({ bookTitle: currentBook.name, index, page: target }).catch((e) => {
        console.warn("proactive page brief failed", e);
        return null;
      });
    };

    // ---- 停留过久 ----
    const onDwell = () => {
      if (!page || !isOn("dwell") || !isKnowledge()) return;
      const target = page;
      const id = show({
        kind: "dwell",
        text: t("AI_PROACTIVE_DWELL_GENERIC"),
        docIndex: target.docIndex,
        explainText: explainTargetOf({ marks: [] }, target.paragraphs),
      });
      if (id === null) return;
      briefFor(target).then((brief) => {
        if (!brief || disposed) return;
        patch(id, {
          text: brief.role ? t("AI_PROACTIVE_DWELL", { role: brief.role }) : t("AI_PROACTIVE_DWELL_GENERIC"),
          explainText: explainTargetOf(brief, target.paragraphs),
        });
      });
    };

    // ---- 快速翻页（积极档）：等本页伴读回来，仍在本章时提示略读或放慢 ----
    const onFastForward = () => {
      if (!page || !isOn("fastForward") || !isKnowledge()) return;
      if (!canShowBubble(freqRef.current, chapterKeyOf(page.docIndex), Date.now())) return;
      const target = page;
      briefFor(target).then((brief) => {
        if (!brief || disposed || !page) return;
        if (chapterKeyOf(page.docIndex) !== chapterKeyOf(target.docIndex)) return;
        const kind = fastForwardKind(brief);
        if (!kind) return;
        show({
          kind,
          text: t(kind === "skim" ? "AI_PROACTIVE_SKIM" : "AI_PROACTIVE_SLOW_DOWN", { role: brief.role }),
          docIndex: target.docIndex,
        });
      });
    };

    // ---- 回翻：回翻前那一页用到的前文概念（不调用 AI） ----
    const onBackFlip = (from: PagePos) => {
      const index = indexRef.current;
      if (!index || !pos || !isOn("backFlip")) return;
      const text = pageTexts.get(posKey(from));
      const guide = guideRef.current;
      if (!text || !guide) return;
      const concept = conceptsOnPage(
        guide.concepts,
        text,
        chapterKeyOf(from.docIndex),
        chapterKeyOf(pos.docIndex)
      )[0];
      if (!concept) return;
      const title =
        guideEntryFor(guide, concept.firstDocIndex)?.title ||
        index.chapters.find((c) => c.docIndex === concept.firstDocIndex)?.title ||
        "";
      show({
        kind: "callback",
        text: t("AI_PROACTIVE_CALLBACK", { term: concept.term, chapter: title }),
        docIndex: pos.docIndex,
        jumpTo: concept.firstDocIndex,
      });
    };

    const onPageChange = async () => {
      if (disposed) return;
      if (effectiveLevel() === "off" || !indexRef.current) return;
      const next = toPageInput(getVisibleParagraphs(currentBook, rendition));
      let pageNo = 0;
      try {
        pageNo = (await rendition.getProgress())?.currentPage || 0;
      } catch (e) {
        // 取不到页码时只按文档比较前后
      }
      if (disposed) return;
      const docIndex = next?.docIndex ?? pos?.docIndex ?? -1;
      if (docIndex < 0) return;
      const nextPos = { docIndex, page: pageNo };
      if (pos && comparePos(pos, nextPos) === 0 && page?.key === next?.key) return;

      // 结算上一页的停留
      if (page) dwellHistory = pushDwell(dwellHistory, activeMs);
      activeMs = 0;
      lastTick = Date.now();
      dwellFired = false;
      page = next;
      pos = nextPos;
      if (next) {
        pageTexts.set(posKey(nextPos), next.paragraphs.join("\n"));
        if (pageTexts.size > MAX_PAGE_TEXTS) pageTexts.delete(pageTexts.keys().next().value as string);
      }
      // 换章后上一章的气泡不再相关
      const b = bubbleRef.current;
      if (b && chapterKeyOf(b.docIndex) !== chapterKeyOf(docIndex)) finish();

      turns = [...turns, { at: Date.now(), pos: nextPos }].slice(-MAX_TURNS);
      const back = detectBackFlip(turns, chapterKeyOf);
      if (back) {
        onBackFlip(back);
        return;
      }
      if (isFastForward(turns, Date.now())) {
        // 同一串快翻只提示一次
        turns = [turns[turns.length - 1]];
        onFastForward();
      }
    };

    const schedule = () => {
      // 键盘、滚轮翻页也算操作
      markReaderActivity();
      if (timer) clearTimeout(timer);
      // 引擎渲染完成后 DOM 才稳定，稍等再取可见文字
      timer = setTimeout(onPageChange, 400);
    };

    const tick = setInterval(() => {
      const now = Date.now();
      const isIdle = document.hidden || !document.hasFocus() || now - getLastActivityAt() > IDLE_AFTER_MS;
      activeMs = accrueDwell(activeMs, lastTick, now, isIdle);
      lastTick = now;
      if (!page || dwellFired) return;
      const level = effectiveLevel();
      if (level === "off" || level === "quiet") return;
      if (activeMs > dwellThreshold(dwellHistory, signalLevelOf(level))) {
        dwellFired = true;
        onDwell();
      }
    }, TICK_MS);

    schedule();
    const offPos = onReaderPositionChange(rendition, schedule);
    // 清除缓存、切换伴读来源后重新读取索引
    const offMarks = subscribeMarksChanged((key) => {
      if (key && key !== currentBook.key) return;
      loadBookState();
    });
    // 识别、档案、导读生成完成后重新读取（伴读来源、类型、概念都可能变化）
    const onJob = (job: { bookKey: string; phase: string } | null) => {
      if (job?.bookKey === currentBook.key && job.phase === "done") loadBookState();
    };
    const offProfile = subscribeProfileJob(onJob);
    const offGuide = subscribeGuideJob(onJob);
    return () => {
      disposed = true;
      if (timer) clearTimeout(timer);
      clearInterval(tick);
      offPos();
      offMarks();
      offProfile();
      offGuide();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [htmlBook, currentBook?.key]);

  if (!bubble) return null;

  if (bubble.collapsed) {
    return (
      <div
        className="ai-proactive-dot"
        title={t("Show the hint again")}
        aria-label={t("Show the hint again")}
        onClick={() => updateBubble({ ...bubble, collapsed: false, engaged: true })}
      >
        <span className="icon-companion"></span>
      </div>
    );
  }

  const expand = async () => {
    if (bubble.kind === "callback" && bubble.jumpTo !== undefined) {
      const chapter = indexRef.current?.chapters.find((c) => c.docIndex === bubble.jumpTo);
      finish("engaged");
      if (!chapter || !htmlBook?.rendition) return;
      try {
        await jumpToChapter(htmlBook.rendition, chapter);
      } catch (e) {
        toast.error(t("Jump failed"));
      }
      return;
    }
    if (bubble.kind === "dwell" && bubble.explainText) {
      requestExplain({ text: bubble.explainText, docIndex: bubble.docIndex });
    }
    finish("engaged");
  };

  const actionLabel =
    bubble.kind === "dwell" ? t("Break it down") : bubble.kind === "callback" ? t("Go there") : t("OK");

  return (
    <div
      className="ai-proactive-bubble"
      role="status"
      onMouseEnter={() => updateBubble({ ...bubble, hovered: true })}
      onMouseLeave={() => updateBubble({ ...bubble, hovered: false })}
    >
      <div className="ai-proactive-text">{bubble.text}</div>
      <div className="ai-proactive-actions">
        {bubble.kind !== "callback" && (
          <span className="ai-knowledge-badge">{t("From model knowledge")}</span>
        )}
        <span className="ai-preview-spacer"></span>
        <span className="ai-preview-muted" onClick={() => finish("dismissed")}>
          {t("No thanks")}
        </span>
        <span className="ai-proactive-primary" onClick={expand}>
          {actionLabel}
        </span>
      </div>
    </div>
  );
};

export default ProactiveBubble;
