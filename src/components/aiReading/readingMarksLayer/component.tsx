import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import toast from "react-hot-toast";
import { isElectron } from "react-device-detect";
import { useAppStore } from "../../../store/useAppStore";
import { isPaginatedBook } from "../../../utils/common";
import { getRenderedDocs, toMainRect } from "../../../utils/aiReading/pageDocs";
import { loadCachedIndex } from "../../../utils/aiReading/bookIndex";
import {
  getCurrentDocIndex,
  onReaderPositionChange,
} from "../../../utils/aiReading/readerAdapter";
import {
  chapterParagraphs,
  getFocusedDocIndex,
  getMarksRenderScope,
  isFocusMode,
  loadChapterMarks,
  requestFocusAnnotation,
  setMarksRenderScope,
  subscribeChapterTasks,
  subscribeMarksChanged,
} from "../../../utils/aiReading/readingMarksService";
import { clearMarks, hitAnnotation, renderMarks } from "../../../utils/aiReading/marksRenderer";
import {
  Annotation,
  COMPANION_ACTIONS,
  ChapterMarks,
  CompanionAction,
} from "../../../utils/aiReading/readingMarks";
import type { BookIndex, IndexChapter } from "../../../utils/aiReading/indexText";
import { ACTION_LABEL_KEYS, KIND_LABEL_KEYS } from "../readingCompanion/labels";
import { errorText } from "../chapterCompanion/component";
import AuthorActions from "../authorCard/AuthorActions";
import { requestExplain } from "../../../utils/aiReading/guideNav";
import { ConfigService } from "../../../assets/lib/kookit-extra-browser.min";
import { PeerQuotesResult, quotesForChapter } from "../../../utils/aiReading/peerQuotes";
import {
  PEER_QUOTES_RENDER_KEY,
  loadPeerQuotes,
  notifyPeerQuotesChanged,
  subscribePeerQuotesChanged,
} from "../../../utils/aiReading/peerQuotesService";
import {
  clearPeerQuotes,
  hitPeerQuote,
  renderPeerQuotes,
} from "../../../utils/aiReading/peerQuotesRenderer";
import type { LocatedQuote } from "../../../utils/aiReading/peerQuotes";
import {
  PageMark,
  chapterPageMarks,
} from "../../../utils/aiReading/pageBrief";
import {
  loadChapterPageBriefs,
  subscribePageBriefs,
} from "../../../utils/aiReading/pageBriefService";
import {
  clearPageMarks,
  hitPageMark,
  renderPageMarks,
} from "../../../utils/aiReading/pageMarksRenderer";
import { jumpToChapter } from "../../../utils/aiReading/readerAdapter";
import {
  loadSavedAnswers,
  subscribeSavedAnswersChanged,
} from "../../../utils/aiReading/savedAnswersService";
import {
  clearSavedAnswerMarks,
  hitSavedAnswer,
  renderSavedAnswerMarks,
} from "../../../utils/aiReading/savedAnswersRenderer";
import { markableAnswers } from "../../../utils/aiReading/savedAnswers";
import type { SavedAnswer } from "../../../utils/aiReading/savedAnswers";
import SavedAnswerCard from "../savedAnswerCard";
import { getCompanionSource } from "../../../utils/aiReading/bookProfileService";
import "../chapterPreview/chapterPreview.css";
import "./readingMarksLayer.css";

/** 书页上点开的注脚卡片 */
type OpenNote = {
  docIndex: number;
  key: string;
  num: number;
  item: Annotation;
  /** 标注在主窗口中的位置（px） */
  rect: { left: number; top: number; bottom: number };
};

/** 书页上点开的读者摘录卡片 */
type OpenPeer = { item: LocatedQuote; rect: { left: number; top: number; bottom: number } };

/** 书页上点开的页边注卡片（v3 K-B 按页伴读） */
type OpenPageMark = { docIndex: number; item: PageMark; rect: { left: number; top: number; bottom: number } };

const isPeerQuotesOn = () => ConfigService.getReaderConfig(PEER_QUOTES_RENDER_KEY) !== "no";

const CARD_WIDTH = 340;
const CARD_GAP = 8;

/**
 * AI 伴读：把已生成的术语与核心观点标注渲染到书页上；点击标注时在旁边弹出注脚卡片，
 * 核心观点还可进入进一步功能。卡片可用 ×、Esc、点击别处或翻页关闭；也可一键隐藏书页标注。
 */
const ReadingMarksLayer = () => {
  const { t } = useTranslation();
  const htmlBook = useAppStore((s) => s.reader.htmlBook);
  const currentBook = useAppStore((s) => s.book.currentBook);
  const handleCompanionPanel = useAppStore((s) => s.handleCompanionPanel);
  const [note, setNote] = useState<OpenNote | null>(null);
  const [peer, setPeer] = useState<OpenPeer | null>(null);
  const [pageMark, setPageMark] = useState<OpenPageMark | null>(null);
  // 问 AI / 没看懂 / 问作者 的已保存回答
  const [saved, setSaved] = useState<{
    entry: SavedAnswer;
    rect: { left: number; top: number; bottom: number };
  } | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);

  // 卡片打开时：Esc 或点击主窗口其他位置关闭
  useEffect(() => {
    if (!note && !peer && !pageMark && !saved) return;
    const close = () => {
      setNote(null);
      setPeer(null);
      setPageMark(null);
      setSaved(null);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    const onDown = (e: MouseEvent) => {
      if (!cardRef.current?.contains(e.target as Node)) close();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onDown);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onDown);
    };
  }, [note, peer, pageMark, saved]);

  useEffect(() => {
    const rendition = htmlBook?.rendition;
    if (!isElectron || !rendition || !currentBook?.key) return;
    const boundDocs = new WeakSet<Document>();

    const docsWithIndex = () => getRenderedDocs(currentBook, rendition);

    /** iframe 内的划线 → 主窗口坐标 */
    const rangeRect = (doc: Document, range: Range | undefined, event: MouseEvent) => {
      const box = range?.getClientRects()[0] || range?.getBoundingClientRect();
      if (box) return toMainRect(doc, box);
      return { left: event.clientX, top: event.clientY, bottom: event.clientY };
    };

    const onClick = (event: MouseEvent) => {
      const doc = (event.target as Node | null)?.ownerDocument;
      if (!doc || doc.getSelection()?.toString().trim()) return;
      // 伴读标注优先，其次页边注，再看读者摘录
      const hit = hitAnnotation(doc, event.clientX, event.clientY);
      const pageHit = hit ? null : hitPageMark(doc, event.clientX, event.clientY);
      const peerHit = hit || pageHit ? null : hitPeerQuote(doc, event.clientX, event.clientY);
      const savedHit =
        hit || pageHit || peerHit ? null : hitSavedAnswer(doc, event.clientX, event.clientY);
      if (!hit && !pageHit && !peerHit && !savedHit) {
        setNote(null);
        setPeer(null);
        setPageMark(null);
        setSaved(null);
        return;
      }
      // 阻止点击翻页（mouseEvent.ts 会跳过 defaultPrevented 的点击）：
      // 双栏排版下大部分正文落在左右 30% 的翻页区内，不拦截时一点标注就翻页
      event.preventDefault();
      if (savedHit) {
        setNote(null);
        setPeer(null);
        setPageMark(null);
        setSaved({
          entry: savedHit.entry,
          rect: rangeRect(doc, undefined, event),
        });
        return;
      }
      if (pageHit) {
        setNote(null);
        setPeer(null);
        setSaved(null);
        setPageMark({
          docIndex: pageHit.docIndex,
          item: pageHit.mark.item,
          rect: rangeRect(doc, pageHit.mark.ranges[0], event),
        });
        return;
      }
      if (peerHit) {
        setNote(null);
        setPageMark(null);
        setSaved(null);
        setPeer({ item: peerHit.quote.item, rect: rangeRect(doc, peerHit.quote.ranges[0], event) });
        return;
      }
      const { docIndex, annotation } = hit!;
      setPeer(null);
      setPageMark(null);
      setSaved(null);
      setNote({
        docIndex,
        key: annotation.key,
        num: annotation.index + 1,
        item: annotation.item,
        rect: rangeRect(doc, annotation.ranges[0], event),
      });
    };

    const onKeyInBook = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setNote(null);
      setPeer(null);
      setPageMark(null);
      setSaved(null);
    };

    // 翻页时不重复读盘：索引与各章标注缓存在闭包里，标注变化时失效
    let index: BookIndex | null = null;
    const marksCache = new Map<number, ChapterMarks | null>();
    // 读者摘录（E2）：undefined = 尚未读取
    let peerQuotes: PeerQuotesResult | null | undefined;
    // 本书伴读来源（切换来源时会发 marksChanged，随之失效）
    let isKnowledge: boolean | undefined;
    // 已保存的回答（问 AI / 没看懂 / 问作者）：按文档缓存，生成或重新生成后失效
    const savedCache = new Map<number, SavedAnswer[]>();
    const getSaved = (docIndex: number) => {
      if (!savedCache.has(docIndex)) {
        savedCache.set(docIndex, markableAnswers(loadSavedAnswers(currentBook.key), docIndex));
      }
      return savedCache.get(docIndex)!;
    };
    // 按页伴读的页边注（按文档缓存；生成新的一页时失效）
    const pageMarksCache = new Map<number, { marks: PageMark[]; stamp: string }>();
    const getPageMarks = (docIndex: number) => {
      if (!pageMarksCache.has(docIndex)) {
        const briefs = loadChapterPageBriefs(currentBook.key, docIndex);
        pageMarksCache.set(docIndex, {
          marks: chapterPageMarks(briefs),
          stamp: String(briefs?.pages.length || 0) + ":" + String(briefs?.pages[briefs.pages.length - 1]?.createdAt || 0),
        });
      }
      return pageMarksCache.get(docIndex)!;
    };
    const getMarks = (chapter: IndexChapter) => {
      if (!marksCache.has(chapter.docIndex)) {
        marksCache.set(chapter.docIndex, loadChapterMarks(currentBook.key, chapter));
      }
      return marksCache.get(chapter.docIndex) || null;
    };

    const render = () => {
      const scope = getMarksRenderScope();
      const peerOn = isPeerQuotesOn();
      if ((scope !== "off" || peerOn) && !index) index = loadCachedIndex(currentBook);
      if (isKnowledge === undefined) isKnowledge = !!index && getCompanionSource(index) === "knowledge";
      if (peerOn && index && peerQuotes === undefined) peerQuotes = loadPeerQuotes(index);
      // 「仅本章」：面板里打开的章节；没打开时为正在读的章节
      const focused = getFocusedDocIndex();
      const target = focused >= 0 ? focused : getCurrentDocIndex(rendition);
      for (const { doc, docIndex } of docsWithIndex()) {
        // 读者摘录与伴读标注各自独立开关
        const chapterQuotes = peerOn && peerQuotes ? quotesForChapter(peerQuotes, docIndex) : [];
        if (chapterQuotes.length) {
          try {
            renderPeerQuotes(doc, docIndex, chapterQuotes, String(peerQuotes!.createdAt));
          } catch (e) {
            console.warn("AI peer quotes render failed", e);
          }
        } else {
          clearPeerQuotes(doc);
        }
        const chapter = scope === "off" ? undefined : index?.chapters.find((c) => c.docIndex === docIndex);
        const marks =
          chapter && (scope === "book" || target === docIndex) ? getMarks(chapter) : null;
        // 页边注：知识模式、且本章没有原文标注时才画（原文标注优先），与伴读标注共用开关
        const pageMarks = scope !== "off" && !marks && isKnowledge ? getPageMarks(docIndex) : null;
        if (pageMarks && pageMarks.marks.length) {
          try {
            renderPageMarks(doc, docIndex, pageMarks.marks, pageMarks.stamp);
          } catch (e) {
            console.warn("AI page marks render failed", e);
          }
        } else {
          clearPageMarks(doc);
        }
        // 已保存回答的标记：与章节标注共用「在书页上显示」开关
        const savedEntries = scope === "off" ? [] : getSaved(docIndex);
        if (savedEntries.length) {
          try {
            renderSavedAnswerMarks(doc, docIndex, savedEntries);
          } catch (e) {
            console.warn("AI saved answers render failed", e);
          }
        } else {
          clearSavedAnswerMarks(doc);
        }
        if (!chapter || !marks) {
          clearMarks(doc);
        } else {
          try {
            // PDF 等固定版式的文字层透明，改文字颜色会显形重影，不做淡化
            renderMarks(doc, marks, chapterParagraphs(chapter), {
              dim: isFocusMode() && !isPaginatedBook(currentBook),
            });
          } catch (e) {
            console.warn("AI reading marks render failed", e);
          }
        }
        if (!chapterQuotes.length && !marks && !pageMarks?.marks.length && !savedEntries.length) continue;
        if (!boundDocs.has(doc)) {
          boundDocs.add(doc);
          // 捕获阶段：先于引擎在 document 上冒泡阶段注册的翻页监听执行
          doc.addEventListener("click", onClick, true);
          doc.addEventListener("keydown", onKeyInBook);
        }
      }
    };

    // 引擎渲染完成后 DOM 才稳定，稍等再渲染
    let timer: ReturnType<typeof setTimeout> | null = null;
    const schedule = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(render, 150);
    };
    schedule();
    const offPos = onReaderPositionChange(rendition, schedule);
    const closeNote = () => {
      setNote(null);
      setPeer(null);
      setPageMark(null);
    };
    rendition.on("page-changed", closeNote);
    const offTasks = subscribeChapterTasks((task) => {
      if (task.bookKey !== currentBook.key) return;
      if (task.phase === "done") {
        toast.success(t("Reading companion ready") + `：${task.chapterTitle}`, { id: "ai-rc-task-" + task.docIndex });
      } else if (task.phase === "error") {
        toast.error(`${task.chapterTitle}：${errorText(t, task.error)}`, { id: "ai-rc-task-" + task.docIndex });
      }
    });
    const offMarks = subscribeMarksChanged((key) => {
      if (key && key !== currentBook.key) return;
      marksCache.clear();
      pageMarksCache.clear();
      isKnowledge = undefined;
      // 清除缓存后索引会重建
      if (key) index = null;
      schedule();
    });
    const offPageBriefs = subscribePageBriefs((key, docIndex) => {
      if (key !== currentBook.key) return;
      pageMarksCache.delete(docIndex);
      schedule();
    });
    const offSaved = subscribeSavedAnswersChanged((key) => {
      if (key !== currentBook.key) return;
      savedCache.clear();
      schedule();
    });
    const offPeer = subscribePeerQuotesChanged((key) => {
      if (key && key !== currentBook.key) return;
      peerQuotes = undefined;
      schedule();
    });
    return () => {
      if (timer) clearTimeout(timer);
      offPos();
      rendition.off?.("page-changed", closeNote);
      offMarks();
      offPageBriefs();
      offPeer();
      offSaved();
      offTasks();
      for (const { doc } of docsWithIndex()) {
        clearMarks(doc);
        clearPageMarks(doc);
        clearPeerQuotes(doc);
        clearSavedAnswerMarks(doc);
        doc.removeEventListener("click", onClick, true);
        doc.removeEventListener("keydown", onKeyInBook);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [htmlBook, currentBook?.key]);
  if (saved) {
    return (
      <SavedAnswerCard
        entry={saved.entry}
        rect={saved.rect}
        onClose={() => setSaved(null)}
      />
    );
  }

  if (pageMark) {
    const vh = window.innerHeight;
    const { item } = pageMark;
    const below = Math.min(Math.max(pageMark.rect.bottom, 12), vh - 12) + CARD_GAP;
    const placeAbove = below + 200 > vh && pageMark.rect.top > 220;
    const left = Math.max(12, Math.min(pageMark.rect.left, window.innerWidth - CARD_WIDTH - 12));
    const style: React.CSSProperties = placeAbove
      ? { left, bottom: vh - pageMark.rect.top + CARD_GAP, width: CARD_WIDTH }
      : { left, top: Math.min(below, vh - 160), width: CARD_WIDTH };
    const kindKey = item.kind === "callback" ? "Earlier concept" : KIND_LABEL_KEYS[item.kind];
    const index = loadCachedIndex(currentBook);
    const target =
      item.kind === "callback" && item.callbackDocIndex !== undefined && item.callbackDocIndex >= 0
        ? index?.chapters.find((c) => c.docIndex === item.callbackDocIndex) || null
        : null;
    return (
      <div
        ref={cardRef}
        className={"ai-note-card ai-note-card-" + item.kind}
        style={style}
        role="dialog"
        aria-label={t(kindKey)}
      >
        <div className="ai-note-card-head">
          <span className={"ai-note-card-badge ai-note-card-badge-" + item.kind}>{t(kindKey)}</span>
          <span className="ai-knowledge-badge">{t("From model knowledge")}</span>
          <span className="ai-note-card-spacer"></span>
          <span
            className="icon-close ai-note-card-close"
            title={t("Close") + " (Esc)"}
            aria-label={t("Close")}
            onClick={() => setPageMark(null)}
          ></span>
        </div>
        {(item.kind === "term" || item.kind === "callback") && <div className="ai-note-card-word">{item.quote}</div>}
        <div className="ai-note-card-body">{item.footnote}</div>
        <div className="ai-note-card-foot">
          {target && (
            <span
              className="ai-note-card-action"
              onClick={() => {
                if (htmlBook?.rendition) jumpToChapter(htmlBook.rendition, target).catch(() => toast.error(t("Jump failed")));
                setPageMark(null);
              }}
            >
              ↩ {target.title}
            </span>
          )}
          {item.kind === "idea" && (
            <AuthorActions
              claim={item.quote}
              docIndex={pageMark.docIndex}
              chapterTitle={index?.chapters.find((c) => c.docIndex === pageMark.docIndex)?.title || ""}
              className="ai-note-card-action"
              onOpen={() => setPageMark(null)}
            />
          )}
          {item.kind === "hard" && (
            <span
              className="ai-note-card-action"
              onClick={() => {
                requestExplain({ text: item.quote, docIndex: pageMark.docIndex });
                setPageMark(null);
              }}
            >
              {t("I don't get it")}
            </span>
          )}
          <span className="ai-note-card-spacer"></span>
          <span
            className="ai-note-card-link"
            title={t("AI_COMPANION_HIDE_HINT")}
            onClick={() => {
              setMarksRenderScope("off");
              setPageMark(null);
            }}
          >
            {t("Hide marks")}
          </span>
        </div>
      </div>
    );
  }

  if (peer) {
    const vh = window.innerHeight;
    const width = 280;
    const top = Math.min(Math.max(peer.rect.bottom, 12) + CARD_GAP, vh - 120);
    const left = Math.max(12, Math.min(peer.rect.left, window.innerWidth - width - 12));
    return (
      <div
        ref={cardRef}
        className="ai-note-card ai-note-card-peer"
        style={{ left, top, width }}
        role="dialog"
        aria-label={t("Reader quotes")}
      >
        <div className="ai-note-card-head">
          <span className="ai-note-card-badge ai-note-card-badge-peer">{t("Reader opinions")}</span>
          <span className="ai-note-card-spacer"></span>
          <span
            className="icon-close ai-note-card-close"
            title={t("Close") + " (Esc)"}
            aria-label={t("Close")}
            onClick={() => setPeer(null)}
          ></span>
        </div>
        <div className="ai-note-card-body">
          {peer.item.readers > 1
            ? t("AI_PEER_QUOTE_READERS", { count: peer.item.readers })
            : t("A Douban reader excerpted this passage")}
          {peer.item.likes > 0 ? ` · ${peer.item.likes} ${t("likes")}` : ""}
        </div>
        <div className="ai-note-card-foot">
          <span className="ai-note-card-spacer"></span>
          <span
            className="ai-note-card-link"
            onClick={() => {
              ConfigService.setReaderConfig(PEER_QUOTES_RENDER_KEY, "no");
              notifyPeerQuotesChanged(currentBook.key);
              setPeer(null);
            }}
          >
            {t("Hide reader quotes")}
          </span>
        </div>
      </div>
    );
  }

  if (!note) return null;

  const openInPanel = (action?: CompanionAction) => {
    requestFocusAnnotation({ docIndex: note.docIndex, annotation: note.key, action });
    handleCompanionPanel(true);
    setNote(null);
  };

  // 默认放在标注下方，下方放不下时放上方；水平方向不超出窗口
  // 坐标换算异常（例如引擎嵌套 iframe 的偏移取不到）时，兜底放在窗口内，保证卡片可见
  const vh = window.innerHeight;
  const anchorTop = Math.min(Math.max(note.rect.top, 12), vh - 12);
  const anchorBottom = Math.min(Math.max(note.rect.bottom, anchorTop), vh - 12);
  const below = anchorBottom + CARD_GAP;
  const placeAbove = below + 220 > vh && anchorTop > 240;
  const left = Math.max(12, Math.min(note.rect.left, window.innerWidth - CARD_WIDTH - 12));
  const style: React.CSSProperties = placeAbove
    ? { left, bottom: vh - anchorTop + CARD_GAP, width: CARD_WIDTH }
    : { left, top: Math.min(below, vh - 160), width: CARD_WIDTH };
  const { item } = note;

  return (
    <div
      ref={cardRef}
      className={"ai-note-card ai-note-card-" + item.kind}
      style={style}
      role="dialog"
      aria-label={t(KIND_LABEL_KEYS[item.kind])}
    >
      <div className="ai-note-card-head">
        <span className={"ai-note-card-badge ai-note-card-badge-" + item.kind}>
          {t(KIND_LABEL_KEYS[item.kind])}
        </span>
        <span className="ai-note-card-num">[{note.num}]</span>
        <span className="ai-note-card-spacer"></span>
        <span
          className="icon-close ai-note-card-close"
          title={t("Close") + " (Esc)"}
          aria-label={t("Close")}
          onClick={() => setNote(null)}
        ></span>
      </div>
      {item.kind === "term" && <div className="ai-note-card-word">{item.quote}</div>}
      <div className="ai-note-card-body">{item.footnote}</div>
      <div className="ai-note-card-foot">
        {item.kind === "idea" &&
          COMPANION_ACTIONS.map((a) => (
            <span key={a} className="ai-note-card-action" onClick={() => openInPanel(a)}>
              {t(ACTION_LABEL_KEYS[a])}
            </span>
          ))}
        {item.kind === "idea" && (
          <AuthorActions
            claim={item.quote}
            docIndex={note.docIndex}
            chapterTitle={loadCachedIndex(currentBook)?.chapters.find((c) => c.docIndex === note.docIndex)?.title || ""}
            className="ai-note-card-action"
            onOpen={() => setNote(null)}
          />
        )}
        {item.kind === "hard" && (
          <span
            className="ai-note-card-action"
            onClick={() => {
              requestExplain({ text: item.quote, docIndex: note.docIndex });
              setNote(null);
            }}
          >
            {t("I don't get it")}
          </span>
        )}
        <span className="ai-note-card-spacer"></span>
        <span className="ai-note-card-link" onClick={() => openInPanel()}>
          {t("View in panel")}
        </span>
        <span
          className="ai-note-card-link"
          title={t("AI_COMPANION_HIDE_HINT")}
          onClick={() => {
            setMarksRenderScope("off");
            setNote(null);
          }}
        >
          {t("Hide marks")}
        </span>
      </div>
    </div>
  );
};

export default ReadingMarksLayer;
