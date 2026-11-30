import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import toast from "react-hot-toast";
import { useAppStore } from "../../../store/useAppStore";
import { BookIndex } from "../../../utils/aiReading/indexText";
import { DoubanBook } from "../../../utils/request/douban";
import { PeerAccessLimitedError } from "../../../utils/request/doubanPeers";
import { SourceUnavailableError } from "../../../utils/request/http";
import {
  PEER_CATEGORIES,
  PeerCategory,
  PeerSource,
  PeerSummary,
} from "../../../utils/aiReading/peerSummary";
import {
  PeerJobProgress,
  generatePeerSummary,
  loadPeerSource,
  loadPeerSummary,
  savePeerSource,
  searchDoubanCandidates,
} from "../../../utils/aiReading/peerSummaryService";
import {
  AiTaskError,
  RunningTask,
  hasAiBackend,
} from "../../../utils/aiReading/chapterPointsService";
import { errorText } from "../chapterCompanion/component";
import { ConfigService } from "../../../assets/lib/kookit-extra-browser.min";
import { PeerQuotesResult } from "../../../utils/aiReading/peerQuotes";
import {
  PEER_QUOTES_RENDER_KEY,
  generatePeerQuotes,
  loadPeerQuotes,
  notifyPeerQuotesChanged,
} from "../../../utils/aiReading/peerQuotesService";
import { jumpToQuote } from "../../../utils/aiReading/readerAdapter";
import "../readingGoalsCard/readingGoalsCard.css";
import "../chapterPreview/chapterPreview.css";
import "./peerSummaryCard.css";

interface PeerSummaryCardProps {
  index: BookIndex;
  onJump: (docIndex: number) => void;
  /** 作为独立页面打开时默认展开 */
  defaultOpen?: boolean;
}

const CATEGORY_LABEL_KEYS: Record<PeerCategory, string> = {
  gains: "Shared takeaways",
  difficulties: "Common difficulties",
  controversies: "Main controversies",
  misreadings: "Common misreadings",
};

const PHASE_LABEL_KEYS: Record<PeerJobProgress["phase"], string> = {
  comments: "Fetching short comments",
  reviews: "Fetching reviews",
  fulltext: "Fetching full reviews",
  quotes: "Fetching reader quotes",
  summary: "Summarizing",
};

/** 面板里列出的读者摘录条数（按点赞排序） */
const QUOTES_SHOWN = 8;

/**
 * AI 伴读 v2：读者视角摘要（F12）。在全书导读中折叠显示，展开后才可能请求豆瓣；
 * 先由用户确认豆瓣条目（版本 / 译本），再抓取匿名可见的短评与书评，交给 AI 归纳。
 */
const PeerSummaryCard = ({ index, onJump, defaultOpen = false }: PeerSummaryCardProps) => {
  const { t } = useTranslation();
  const currentBook = useAppStore((s) => s.book.currentBook);
  const htmlBook = useAppStore((s) => s.reader.htmlBook);
  const [isOpen, setIsOpen] = useState(defaultOpen);
  const [quotes, setQuotes] = useState<PeerQuotesResult | null>(() =>
    loadPeerQuotes(index)
  );
  const [quotesOnPage, setQuotesOnPage] = useState(
    () => ConfigService.getReaderConfig(PEER_QUOTES_RENDER_KEY) !== "no"
  );
  const [summary, setSummary] = useState<PeerSummary | null>(() =>
    loadPeerSummary(index.bookKey)
  );
  const [source, setSource] = useState<PeerSource | null>(() =>
    loadPeerSource(index.bookKey)
  );
  const [candidates, setCandidates] = useState<DoubanBook[] | null>(null);
  const [isSearching, setIsSearching] = useState(false);
  const [progress, setProgress] = useState<PeerJobProgress | null>(null);
  const [error, setError] = useState("");
  const abort = useRef<AbortController | null>(null);
  const running = useRef<RunningTask | null>(null);

  useEffect(
    () => () => {
      abort.current?.abort();
      running.current?.cancel();
    },
    []
  );

  const titleOf = (docIndex: number) =>
    index.chapters.find((c) => c.docIndex === docIndex)?.title ||
    String(docIndex);

  const describeError = (e: unknown) => {
    if (e instanceof PeerAccessLimitedError)
      return t("AI_PEERS_ACCESS_LIMITED");
    if (e instanceof SourceUnavailableError)
      return t("AI_PEERS_SOURCE_UNAVAILABLE");
    if (e instanceof Error && e.message === "no-peer-content")
      return t("No reader reviews found for this edition");
    return errorText(t, e);
  };

  const handleSearch = async () => {
    if (!currentBook) return;
    setIsSearching(true);
    setError("");
    try {
      const list = await searchDoubanCandidates(currentBook);
      setCandidates(list);
      if (list.length === 0) setError(t("No matching book found on Douban"));
    } catch (e) {
      setError(describeError(e));
    } finally {
      setIsSearching(false);
    }
  };

  const handleGenerate = async (src: PeerSource) => {
    if (!currentBook) return;
    if (!hasAiBackend()) {
      toast.error(t("AI_GUIDE_NO_SERVICE"));
      return;
    }
    setError("");
    abort.current = new AbortController();
    setProgress({ phase: "comments", done: 0, total: 1 });
    try {
      const next = await generatePeerSummary({
        book: currentBook,
        source: src,
        signal: abort.current.signal,
        onProgress: setProgress,
        onRunning: (task) => (running.current = task),
      });
      setSummary(next);
    } catch (e) {
      const cancelled =
        (e instanceof AiTaskError && e.code === "cancelled") ||
        (e instanceof DOMException && e.name === "AbortError");
      if (!cancelled) setError(describeError(e));
    } finally {
      abort.current = null;
      running.current = null;
      setProgress(null);
    }
  };

  // E2：读者摘录只做文本比对，不需要 AI 服务
  const handleQuotes = async (src: PeerSource) => {
    setError("");
    abort.current = new AbortController();
    setProgress({ phase: "quotes", done: 0, total: 1 });
    try {
      const next = await generatePeerQuotes({
        index,
        source: src,
        signal: abort.current.signal,
        onProgress: setProgress,
      });
      setQuotes(next);
      if (next.located.length === 0) {
        toast(
          next.stats.otherLanguage > next.stats.total / 2
            ? t("AI_PEER_QUOTES_OTHER_LANGUAGE")
            : t("AI_PEER_QUOTES_NONE_LOCATED")
        );
      }
    } catch (e) {
      const cancelled = e instanceof DOMException && e.name === "AbortError";
      if (!cancelled) setError(describeError(e));
    } finally {
      abort.current = null;
      setProgress(null);
    }
  };

  const toggleQuotesOnPage = () => {
    const next = !quotesOnPage;
    setQuotesOnPage(next);
    ConfigService.setReaderConfig(PEER_QUOTES_RENDER_KEY, next ? "yes" : "no");
    notifyPeerQuotesChanged(index.bookKey);
  };

  const jumpToPeerQuote = async (docIndex: number, text: string) => {
    const chapter = index.chapters.find((c) => c.docIndex === docIndex);
    if (!chapter || !htmlBook?.rendition) return;
    try {
      const how = await jumpToQuote(
        htmlBook.rendition,
        { docIndex, title: chapter.title, href: chapter.href },
        text
      );
      if (how === "chapter")
        toast(t("Jumped to the chapter; exact paragraph not found"));
    } catch (e) {
      toast.error(t("Jump failed"));
    }
  };

  const handleConfirm = (book: DoubanBook) => {
    const src = savePeerSource(index.bookKey, book);
    setSource(src);
    setCandidates(null);
    // 换了版本：旧的摘录定位结果作废
    setQuotes(null);
    if (hasAiBackend()) handleGenerate(src);
  };

  const renderQuotes = (src: PeerSource) => (
    <div className="ai-peer-group ai-peer-quotes">
      <div className="ai-peer-group-head">
        <span className="ai-peer-group-dot"></span>
        <span className="ai-peer-group-title">{t("Reader quotes")}</span>
      </div>
      {!quotes ? (
        <div className="ai-goals-actions">
          <span className="ai-guide-hint">{t("AI_PEER_QUOTES_INTRO")}</span>
          <span className="ai-guide-link" onClick={() => handleQuotes(src)}>
            {t("Fetch reader quotes")}
          </span>
        </div>
      ) : (
        <>
          <div className="ai-goals-actions">
            <span className="ai-guide-hint">
              {t("AI_PEER_QUOTES_STATS", {
                located: quotes.stats.located,
                total: quotes.stats.total,
                places: quotes.located.length,
              })}
              {quotes.stats.otherLanguage > 0
                ? " · " +
                  t("AI_PEER_QUOTES_SKIPPED", {
                    count: quotes.stats.otherLanguage,
                  })
                : ""}
            </span>
          </div>
          {quotes.located.slice(0, QUOTES_SHOWN).map((q) => (
            <div
              key={`${q.docIndex}:${q.para}`}
              className="ai-peer-quote"
              onClick={() => jumpToPeerQuote(q.docIndex, q.text)}
              title={t("Jump to this passage")}
            >
              <span className="ai-peer-quote-text">
                {q.text.length > 80 ? q.text.slice(0, 80) + "…" : q.text}
              </span>
              <span className="ai-peer-quote-meta">
                {titleOf(q.docIndex)}
                {q.readers > 1 ? ` · ${q.readers} ${t("readers")}` : ""}
                {q.likes > 0 ? ` · ${q.likes} ${t("likes")}` : ""}
              </span>
            </div>
          ))}
          <div className="ai-goals-actions">
            {quotes.located.length > 0 && (
              <span className="ai-guide-link" onClick={toggleQuotesOnPage}>
                {quotesOnPage
                  ? t("Hide reader quotes")
                  : t("Show reader quotes on the page")}
              </span>
            )}
            <span className="ai-guide-link" onClick={() => handleQuotes(src)}>
              {t("Refresh")}
            </span>
          </div>
        </>
      )}
    </div>
  );

  const stop = () => {
    abort.current?.abort();
    running.current?.cancel();
  };

  const renderCandidates = () =>
    candidates &&
    candidates.length > 0 && (
      <div className="ai-peer-candidates">
        <div className="ai-guide-hint">{t("AI_PEERS_PICK_EDITION")}</div>
        {candidates.map((c) => (
          <div
            key={c.id}
            className="ai-peer-candidate"
            onClick={() => handleConfirm(c)}
          >
            <div className="ai-peer-candidate-title">
              {c.title}
              {c.rating ? (
                <span className="ai-guide-hint"> · {c.rating}</span>
              ) : null}
              {c.votes ? (
                <span className="ai-guide-hint">
                  {" "}
                  · {c.votes} {t("ratings")}
                </span>
              ) : null}
            </div>
            <div className="ai-guide-hint">{c.abstract}</div>
          </div>
        ))}
        <span className="ai-guide-link" onClick={() => setCandidates(null)}>
          {t("Cancel")}
        </span>
      </div>
    );

  const renderBody = () => {
    if (progress) {
      return (
        <div className="ai-goals-actions">
          <span>
            <span className="icon-loading ai-guide-spin"></span>{" "}
            {t(PHASE_LABEL_KEYS[progress.phase])}
            {progress.phase !== "summary"
              ? ` ${progress.done}/${progress.total}`
              : "…"}
          </span>
          <span className="ai-guide-link" onClick={stop}>
            {t("Stop")}
          </span>
        </div>
      );
    }
    if (candidates) return renderCandidates();
    if (!summary) {
      return (
        <>
          <div className="ai-guide-hint">{t("AI_PEERS_INTRO")}</div>
          <div className="ai-goals-actions">
            {source ? (
              <>
                <span
                  className="ai-points-button ai-goals-button"
                  onClick={() => handleGenerate(source)}
                >
                  {t("Summarize reader reviews")}
                </span>
                <span className="ai-guide-hint">{source.title}</span>
                <span className="ai-guide-link" onClick={handleSearch}>
                  {t("Change edition")}
                </span>
              </>
            ) : (
              <span
                className="ai-points-button ai-goals-button"
                onClick={handleSearch}
              >
                {isSearching
                  ? t("Searching...")
                  : t("Find this book on Douban")}
              </span>
            )}
          </div>
          {source && renderQuotes(source)}
        </>
      );
    }
    return (
      <>
        {summary.overall && (
          <div className="ai-peer-overall">
            <div className="ai-peer-overall-label">{t("Overall impression")}</div>
            <div>{summary.overall}</div>
          </div>
        )}
        {PEER_CATEGORIES.map(
          (k) =>
            summary[k].length > 0 && (
              <div key={k} className={"ai-peer-group ai-peer-" + k}>
                <div className="ai-peer-group-head">
                  <span className="ai-peer-group-dot"></span>
                  <span className="ai-peer-group-title">{t(CATEGORY_LABEL_KEYS[k])}</span>
                  <span className="ai-peer-group-count">{summary[k].length}</span>
                </div>
                {summary[k].map((p, i) => (
                  <div key={i} className="ai-peer-point">
                    <div className="ai-peer-point-text">{p.point}</div>
                    {p.examples.map((e, j) => (
                      <div key={j} className="ai-peer-example">
                        {e}
                      </div>
                    ))}
                    {p.docIndexes.length > 0 && (
                      <div className="ai-peer-chips">
                        {p.docIndexes.map((d) => (
                          <span
                            key={d}
                            className="ai-peer-chip"
                            title={t("Jump to this chapter")}
                            onClick={() => onJump(d)}
                          >
                            {titleOf(d)}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )
        )}
        <div className="ai-peer-meta">
          <span className="ai-guide-hint">
            {t("Based on")} {summary.reviewCount} {t("reviews")} ·{" "}
            {summary.commentCount} {t("short comments")} ·{" "}
            {summary.source.title}
          </span>
          <span className="ai-peer-spacer"></span>
          <span
            className="ai-guide-link"
            onClick={() => handleGenerate(summary.source)}
          >
            {t("Regenerate")}
          </span>
          <span className="ai-guide-link" onClick={handleSearch}>
            {t("Change edition")}
          </span>
        </div>
        {renderQuotes(summary.source)}
      </>
    );
  };

  return (
    <div className={"ai-points-section ai-peer-card" + (defaultOpen ? " ai-peer-card-page" : "")}>
      <div
        className="ai-points-label ai-peer-head"
        onClick={defaultOpen ? undefined : () => setIsOpen(!isOpen)}
      >
        <span className="ai-peer-head-title">
          {defaultOpen ? "" : isOpen ? "▾ " : "▸ "}
          {t("What other readers think")}
        </span>
        <span className="ai-peer-badge">{t("Reader opinions")}</span>
      </div>
      {isOpen && (
        <>
          {renderBody()}
          {error && <div className="ai-points-error">{error}</div>}
        </>
      )}
    </div>
  );
};

export default PeerSummaryCard;
