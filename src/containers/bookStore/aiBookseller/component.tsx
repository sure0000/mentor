import { ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { marked } from "marked";
import DOMPurify from "dompurify";
import toast from "react-hot-toast";
import { useAppStore } from "../../../store/useAppStore";
import { StoreBookCard, type StoreBookItem } from "../bookCard";
import { formatProfileForPrompt } from "../../../utils/agent/profile";
import { collectProfile } from "../../../utils/agent/context";
import {
  loadProfile,
  mergeFolderScan,
  saveProfile,
} from "../../../utils/agent/profileStore";
import {
  abortAgentTurn,
  createAgentSessionId,
  disposeAgentSession,
  isAgentAvailable,
  resolveAgentBackend,
  runAgentTurn,
} from "../../../utils/agent/client";
import { openInBrowser } from "../../../utils/common";
import { sameStoreBook, type StoreSourceId } from "../../../utils/storage/wantToRead";
import type {
  AgentBook,
  AgentErrorCode,
  AgentEvent,
  UserProfile,
} from "../../../utils/agent/types";
import {
  appendAgentEvent,
  settleItems,
  type ToolItem,
  type TranscriptItem,
} from "./transcript";

const RATING_MAX: Record<StoreSourceId, number> = { douban: 10, goodreads: 5 };
const STORAGE_KEY = "mentor-agent-conversation";
const TOOL_DETAILS_LIMIT = 2400;

interface BookRoot {
  id: string;
  path: string;
  label: string;
}

interface SavedConversation {
  sessionId: string;
  items: TranscriptItem[];
  consent?: Consent;
}

interface Consent {
  library: boolean;
  browser: boolean;
  clipboard: boolean;
}

const loadSaved = (): SavedConversation | null => {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
    if (!raw || typeof raw.sessionId !== "string" || !Array.isArray(raw.items)) return null;
    return raw as SavedConversation;
  } catch {
    return null;
  }
};

const saveConversation = (data: SavedConversation) => {
  try {
    // 工具返回的大对象不落盘，重启后卡片仍然可读
    const items = data.items.map((item) => {
      if (item.kind !== "tool" || item.details === undefined) return item;
      const size = JSON.stringify(item.details).length;
      return size > TOOL_DETAILS_LIMIT ? { ...item, details: undefined } : item;
    });
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...data, items }));
  } catch {
    // 存储失败不影响对话
  }
};

const errorTextFor = (code: AgentErrorCode | undefined, t: (key: string) => string) => {
  switch (code) {
    case "tool-calling-unsupported":
      return t(
        "This model does not support tool calls. Pick a model with function calling in Settings > AI."
      );
    case "auth":
      return t("The API key was rejected. Check it in Settings > AI.");
    case "model-not-found":
      return t("The configured model was not found. Check the model name in Settings > AI.");
    case "rate-limit":
      return t("The provider is rate limiting requests. Try again in a moment.");
    case "aborted":
      return t("Stopped.");
    default:
      return t("The model returned an error");
  }
};

/** 工具结果的可读预览：检索结果列表比整段 JSON 好读得多 */
const renderToolDetails = (item: ToolItem) => {
  const data = item.details as Record<string, unknown> | undefined;
  if (!data || typeof data !== "object") return item.args || "";
  if (item.tool === "search_books" && Array.isArray(data.books)) {
    const books = data.books as { title: string; author?: string; rating?: number | null }[];
    if (!books.length) return "没有匹配结果";
    return books
      .map((book, index) => {
        const rating = typeof book.rating === "number" ? ` · ${book.rating.toFixed(1)}` : "";
        return `${index + 1}. ${book.title}${rating}${book.author ? ` · ${book.author}` : ""}`;
      })
      .join("\n");
  }
  if (item.tool === "library_lookup" && Array.isArray(data.books)) {
    const books = data.books as { title?: string; author?: string; progress?: number | null }[];
    if (!books.length) return "没有匹配的书";
    return books
      .map((book) => {
        const progress = typeof book.progress === "number" ? ` · 已读 ${book.progress}%` : "";
        return `${book.title || "未命名"}${book.author ? ` · ${book.author}` : ""}${progress}`;
      })
      .join("\n");
  }
  if (item.tool === "notes_lookup" && Array.isArray(data.notes)) {
    const notes = data.notes as { text?: string }[];
    if (!notes.length) return "没有匹配的笔记";
    return notes.map((note) => `· ${note.text || ""}`).join("\n");
  }
  if (item.tool === "get_book_detail") {
    const summary = typeof data.summary === "string" ? data.summary : "";
    return summary || item.args || "";
  }
  if (item.tool === "want_to_read" && Array.isArray(data.books)) {
    const books = data.books as { title?: string }[];
    return books.length ? books.map((book) => `· ${book.title || ""}`).join("\n") : "想读清单是空的";
  }
  return JSON.stringify(data, null, 2).slice(0, 1600);
};

const Markdown = ({ text }: { text: string }) => {
  const html = useMemo(() => {
    try {
      return DOMPurify.sanitize(marked.parse(text) as string, { FORBID_TAGS: ["style"] });
    } catch {
      return "";
    }
  }, [text]);
  return <div className="book-store-ai-md" dangerouslySetInnerHTML={{ __html: html }} />;
};

const AiBookseller = ({
  modeSwitch,
  onOpenBook,
}: {
  modeSwitch?: ReactNode;
  /** 点开推荐的书：交给书城走聚合检索与下载，而不是直接跳外部页面 */
  onOpenBook?: (book: StoreBookItem, sourceId: StoreSourceId) => void;
}) => {
  const { t } = useTranslation();
  const [savedOnce] = useState(() => loadSaved());
  const saved = savedOnce;
  const sessionRef = useRef(saved?.sessionId || createAgentSessionId());
  const backend = useMemo(() => resolveAgentBackend(), []);
  const aiReady = isAgentAvailable() && !!backend;
  const autoStarted = useRef(false);

  const toggleWantedBook = useAppStore((s) => s.handleToggleWantedBook);
  const wantedBooks = useAppStore((s) => s.manager.wantedBooks);

  const [items, setItems] = useState<TranscriptItem[]>(saved?.items || []);
  const [consent, setConsent] = useState<Consent>(
    saved?.consent || { library: true, browser: false, clipboard: false }
  );
  // 默认读取本机常用目录，不再让用户挑；真正扫描时仍会弹一次授权确认
  const [roots, setRoots] = useState<BookRoot[]>([]);
  const [profileText, setProfileText] = useState(() => {
    // 先把上次保存的画像显示出来，第一轮对话再更新
    const saved = loadProfile();
    return saved ? formatProfileForPrompt(saved) : "";
  });
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [showContext, setShowContext] = useState(false);
  const [showThinking, setShowThinking] = useState(true);
  const [openTools, setOpenTools] = useState<Record<string, boolean>>({});
  const listRef = useRef<HTMLDivElement>(null);
  const busyRef = useRef(false);

  useEffect(() => {
    busyRef.current = busy;
  }, [busy]);

  useEffect(() => {
    let cancelled = false;
    window.electronAPI
      ?.invoke<BookRoot[]>("agent-roots")
      .then((list) => {
        if (!cancelled && Array.isArray(list)) setRoots(list);
      })
      .catch((error) => console.warn("load default book folders failed", error));
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    saveConversation({ sessionId: sessionRef.current, items, consent });
  }, [items, consent]);

  useEffect(() => () => disposeAgentSession(sessionRef.current), []);

  // 新内容进来时贴底；用户向上翻看时不打扰
  useEffect(() => {
    const node = listRef.current;
    if (!node) return;
    const nearBottom = node.scrollHeight - node.scrollTop - node.clientHeight < 160;
    if (nearBottom) node.scrollTop = node.scrollHeight;
  }, [items]);

  const handleEvent = useCallback(
    (event: AgentEvent) => {
      if (event.type === "done") {
        setBusy(false);
        return;
      }
      // 主进程启动时自动扫描的目录结果，直接并进画像；随后落到对话流里一条弱提示
      if (event.type === "folders") {
        let mergedProfile: UserProfile | null = null;
        for (const folder of event.folders || []) {
          mergedProfile = mergeFolderScan(folder) || mergedProfile;
        }
        if (mergedProfile) setProfileText(formatProfileForPrompt(mergedProfile));
      }
      // 目录扫描完成后把结果并进已保存的画像，下次对话不必重扫
      if (event.type === "tool-end" && event.tool === "scan_folder" && event.ok) {
        const merged = mergeFolderScan(event.details);
        if (merged) setProfileText(formatProfileForPrompt(merged));
      }
      setItems((prev) =>
        appendAgentEvent(prev, event, {
          showThinking,
          errorText: (code) => errorTextFor(code, t),
          foldersText: (folders) =>
            t("Read local folders: {{list}}", {
              list: folders
                .map(
                  (folder) =>
                    t("{{label}} · {{files}} files", {
                      label: folder.label,
                      files: folder.totalFiles,
                    }) + (folder.truncated ? ` ${t("(truncated)")}` : "")
                )
                .join(", "),
            }),
        })
      );
    },
    [showThinking, t]
  );

  const send = useCallback(
    async (raw?: string, options: { force?: boolean; silentUser?: boolean } = {}) => {
      const message = (raw ?? input).trim();
      if (busyRef.current) return;
      // 没有输入也没有上下文时不必发请求；新对话的自动开跑用 force 跳过这一判断
      if (!message && !options.force && items.length > 0) return;
      if (!backend) {
        toast.error(t("AI service is not configured"));
        return;
      }
      if (message && !options.silentUser) {
        setItems((prev) => [...prev, { kind: "user", id: `u-${Date.now()}`, text: message }]);
      }
      setInput("");
      setBusy(true);
      busyRef.current = true;

      // 每轮重新聚合画像：书库和进度可能在别处变过
      let text = profileText;
      try {
        const next = await collectProfile({ library: consent.library, interests: [] });
        // 目录扫描结果不在 collectProfile 里，沿用画像里已保存的部分
        const cached = loadProfile();
        const profile = cached?.folders?.length
          ? { ...next, folders: cached.folders }
          : next;
        saveProfile(profile);
        text = formatProfileForPrompt(profile);
        setProfileText(text);
      } catch (error) {
        console.warn("agent profile failed", error);
      }

      try {
        const result = await runAgentTurn({
          sessionId: sessionRef.current,
          backend,
          profileText: text,
          grants: {
            roots: roots.length
              ? Object.fromEntries(roots.map((root) => [root.id, root.path]))
              : undefined,
            browser: consent.browser,
            clipboard: consent.clipboard,
          },
          message: message || undefined,
          showThinking,
          onEvent: handleEvent,
        });
        if (!result?.ok && result.code !== "aborted") {
          toast.error(errorTextFor(result.code, t));
        }
      } catch (error) {
        toast.error(t("AI request failed"));
      } finally {
        setBusy(false);
        busyRef.current = false;
        setItems((prev) => settleItems(prev, t("No result")));
      }
    },
    [backend, consent, handleEvent, input, items.length, profileText, roots, showThinking, t]
  );

  // 只用一句话起个头，读什么由 agent 自己判断
  const autoPrompt = t("Recommend a few books worth reading now.");

  // 首次进入直接让 agent 自己去看书库和笔记，不需要用户先发话
  useEffect(() => {
    if (!aiReady || autoStarted.current) return;
    if (items.length > 0) return;
    autoStarted.current = true;
    void send(autoPrompt, {
      silentUser: true,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aiReady]);

  const stop = () => {
    void abortAgentTurn(sessionRef.current);
  };

  const newConversation = () => {
    const previous = sessionRef.current;
    sessionRef.current = createAgentSessionId();
    setItems([]);
    setInput("");
    setProfileText("");
    void disposeAgentSession(previous);
    window.setTimeout(
      () =>
        void send(autoPrompt, {
          force: true,
          silentUser: true,
        }),
      0
    );
  };

  const toStoreBook = (book: AgentBook) => ({
    id: book.url || `${book.source}:${book.title}`,
    title: book.title,
    abstract: book.author || "",
    coverUrl: book.coverUrl || "",
    rating: typeof book.rating === "number" ? book.rating : null,
    votes: book.votes || 0,
    url: book.url || "",
    sourceId: book.source,
  });

  const isWanted = (book: AgentBook) =>
    wantedBooks.some((item) => sameStoreBook(item, toStoreBook(book)));

  const toolSummaryText = (item: ToolItem) => {
    if (item.state === "running") return t("running");
    if (item.state === "error") return item.summary || t("failed");
    return item.summary || t("done");
  };

  return (
    <div className="book-store-container book-store-ai">
      <div className="book-store-toolbar">
        {modeSwitch}
        <span className="book-store-title">{t("AI recommends")}</span>
      </div>

      <div className="book-store-ai-agentbar">
        <span className="book-store-ai-agentdot" />
        <span className="book-store-ai-agentname">{t("Book agent")}</span>
        <span className="book-store-ai-agentmodel">{backend?.modelId || t("no model")}</span>
        <span className={"book-store-ai-agentstate" + (busy ? " is-running" : "")}>
          {busy ? t("working") : aiReady ? t("ready") : t("not configured")}
        </span>
        <div className="book-store-ai-agentactions">
          <button onClick={() => setShowContext((prev) => !prev)}>
            {showContext ? t("Hide context") : t("Context")}
          </button>
          <button onClick={newConversation} disabled={busy}>
            {t("New conversation")}
          </button>
          {busy && <button className="is-stop" onClick={stop}>{t("Stop")}</button>}
        </div>
      </div>

      {showContext && (
        <div className="book-store-ai-context">
          <div className="book-store-ai-context-row">
            <span className="book-store-ai-context-title">{t("What the agent may read")}</span>
            <label className="book-store-ai-source">
              <input
                type="checkbox"
                checked={consent.library}
                onChange={(e) => setConsent({ ...consent, library: e.target.checked })}
              />
              <span>{t("Library, notes and reading progress")}</span>
            </label>
            <label className="book-store-ai-source">
              <input
                type="checkbox"
                checked={consent.browser}
                onChange={(e) => setConsent({ ...consent, browser: e.target.checked })}
              />
              <span>{t("Browser history (domains only)")}</span>
            </label>
            <label className="book-store-ai-source">
              <input
                type="checkbox"
                checked={consent.clipboard}
                onChange={(e) => setConsent({ ...consent, clipboard: e.target.checked })}
              />
              <span>{t("Clipboard (current content only)")}</span>
            </label>
            <span className="book-store-ai-folder">
              <span>{t("Default folders")}</span>
              <span>{roots.length ? roots.map((root) => root.label).join("、") : t("Loading…")}</span>
              <span className="book-store-ai-folder-hint">
                {t("Only formats and book titles, no file contents")}
              </span>
            </span>
          </div>
          {profileText && (
            <>
              <div className="book-store-ai-context-title">
                {t("Profile sent with every turn")}
              </div>
              <pre className="book-store-ai-profile-text">{profileText}</pre>
            </>
          )}
          <label className="book-store-ai-source">
            <input
              type="checkbox"
              checked={showThinking}
              onChange={(e) => setShowThinking(e.target.checked)}
            />
            <span>{t("Show reasoning")}</span>
          </label>
        </div>
      )}

      <div className="book-store-ai-messages" ref={listRef}>
        {items.length === 0 && (
          <div className="book-store-ai-empty">
            {!aiReady ? (
              <p>
                {!isAgentAvailable()
                  ? t("Agent bridge unavailable — restart the app")
                  : t("No model resolved from Settings > AI")}
              </p>
            ) : (
              <p>{t("Looking at your library and notes…")}</p>
            )}
          </div>
        )}

        {items.map((item) => {
          if (item.kind === "user") {
            return (
              <div className="book-store-ai-message is-user" key={item.id}>
                {item.text}
              </div>
            );
          }
          if (item.kind === "assistant") {
            return (
              <div className="book-store-ai-message is-agent" key={item.id}>
                {item.text ? <Markdown text={item.text} /> : busy ? <span className="book-store-ai-caret" /> : null}
              </div>
            );
          }
          if (item.kind === "thinking") {
            return (
              <details className="book-store-ai-think" key={item.id}>
                <summary>{t("Reasoning")}</summary>
                <div>{item.text}</div>
              </details>
            );
          }
          if (item.kind === "notice") {
            return (
              <div
                className={"book-store-ai-notice" + (item.tone === "error" ? " is-error" : "")}
                key={item.id}
              >
                {item.text}
              </div>
            );
          }
          if (item.kind === "books") {
            return (
              <div className="book-store-ai-recommend" key={item.id}>
                {item.intro && <p className="book-store-ai-intro-text">{item.intro}</p>}
                <div className="book-store-grid">
                  {item.books.map((book, index) => {
                    const wanted = isWanted(book);
                    return (
                      <div className="book-store-ai-item" key={`${item.id}-${index}`}>
                        <StoreBookCard
                          book={toStoreBook(book)}
                          ratingMax={RATING_MAX[book.source]}
                          reason={book.reason}
                          onOpen={() => {
                            if (!book.url) return;
                            if (onOpenBook) onOpenBook(toStoreBook(book), book.source);
                            else openInBrowser(book.url);
                          }}
                        />
                        <button
                          className={"book-store-ai-want" + (wanted ? " is-on" : "")}
                          onClick={() => toggleWantedBook(toStoreBook(book))}
                        >
                          {wanted ? t("Remove from want to read") : t("Want to read")}
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          }
          const open = !!openTools[item.id];
          return (
            <div className={"book-store-ai-tool is-" + item.state} key={item.id}>
              <button
                className="book-store-ai-toolhead"
                onClick={() => setOpenTools((prev) => ({ ...prev, [item.id]: !prev[item.id] }))}
              >
                <span className="book-store-ai-toolcaret">{open ? "▾" : "▸"}</span>
                <span className="book-store-ai-toolname">{item.label}</span>
                {item.args && <span className="book-store-ai-toolargs">{item.args}</span>}
                <span className="book-store-ai-toolstatus">{toolSummaryText(item)}</span>
              </button>
              {open && (
                <pre className="book-store-ai-toolbody">{renderToolDetails(item)}</pre>
              )}
            </div>
          );
        })}
      </div>

      <div className="book-store-ai-composer">
        <textarea
          value={input}
          rows={1}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void send();
            }
          }}
          placeholder={t("Tell the agent what you feel like reading")}
        />
        <button onClick={busy ? stop : () => void send()} disabled={!busy && !input.trim()}>
          {busy ? t("Stop") : t("Send")}
        </button>
      </div>
    </div>
  );
};

export default AiBookseller;
