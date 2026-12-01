import { useState } from "react";
import { useTranslation } from "react-i18next";

import "./popupOption.css";

import { popupList, PopupOptionKey } from "../../../constants/popupList";
import {
  ConfigService,
  HighlightUtil,
} from "../../../assets/lib/kookit-extra-browser.min";
import toast from "react-hot-toast";
import {
  getSelection,
  getSelectionSentence,
} from "../../../utils/reader/mouseEvent";
import copy from "copy-text-to-clipboard";
import { getIframeDoc } from "../../../utils/reader/docUtil";
import {
  isFixedLayoutBook,
  isReadingRawPDF,
  openExternalUrl,
} from "../../../utils/common";
import { createHighlight } from "../../../utils/reader/noteUtil";
import { captureQuoteAnchor } from "../../../utils/reader/quoteMark";
import { Tooltip } from "react-tooltip";
import { isElectron } from "react-device-detect";
import {
  requestExplain,
  requestSelectionCompanion,
} from "../../../utils/aiReading/guideNav";
import { COMPANION_ACTIONS, CompanionAction } from "../../../utils/aiReading/readingMarks";
import { ACTION_LABEL_KEYS } from "../../aiReading/readingCompanion/labels";
import { useAppStore } from "../../../store/useAppStore";

export interface PopupOptionProps {
  noteKey: string;
  rect: DOMRect;
  cfiRange: string;
  chapterDocIndex: number;
  chapter: string;
}

declare var window: any;

const highlightUtil: any = new HighlightUtil(ConfigService);

const PopupOption = (props: PopupOptionProps) => {
  const currentBook = useAppStore((s) => s.book.currentBook);
  const highlight = useAppStore((s) => s.reader.highlight);
  const htmlBook = useAppStore((s) => s.reader.htmlBook);
  const handleOpenMenu = useAppStore((s) => s.handleOpenMenu);
  const handleNoteKey = useAppStore((s) => s.handleNoteKey);
  const handleMenuMode = useAppStore((s) => s.handleMenuMode);
  const handleSpeechDialog = useAppStore((s) => s.handleSpeechDialog);
  const handleSpeechStartText = useAppStore((s) => s.handleSpeechStartText);
  const handleSpeechAutoStart = useAppStore((s) => s.handleSpeechAutoStart);
  const handleFetchNotes = useAppStore((s) => s.handleFetchNotes);
  const handleOriginalText = useAppStore((s) => s.handleOriginalText);
  const handleOriginalSentence = useAppStore((s) => s.handleOriginalSentence);
  const handleQuoteText = useAppStore((s) => s.handleQuoteText);
  const { t } = useTranslation();
  const handleNote = () => {
    handleMenuMode("note");
    handleOpenMenu(true);
  };
  const handleCopy = () => {
    let text = getSelection(currentBook);
    if (!text) return;
    if (isReadingRawPDF(currentBook)) {
      text = text.split("\n").join(" ").trim();
    }
    let copied = false;
    const docs = getIframeDoc(currentBook);
    for (let i = 0; i < docs.length && !copied; i++) {
      const doc = docs[i];
      if (!doc) continue;
      const sel = doc.getSelection();
      if (!sel || sel.rangeCount === 0 || !sel.toString().trim()) continue;
      copied = doc.execCommand("copy");
    }
    if (!copied) {
      copy(text);
    }
    handleOpenMenu(false);
    for (let i = 0; i < docs.length; i++) {
      let doc = docs[i];
      if (!doc) continue;
      doc.getSelection()?.empty();
    }
    toast.success(t("Copying successful"));
  };
  const handleTrans = () => {
    handleMenuMode("trans");
    handleOriginalText(getSelection(currentBook));
    handleOpenMenu(true);
  };
  const handleDict = () => {
    handleMenuMode("dict");
    handleOriginalText(getSelection(currentBook));
    handleOriginalSentence(
      getSelectionSentence(currentBook)
    );
    handleOpenMenu(true);
  };
  const handleDigest = async () => {
    await createHighlight({
      currentBook: currentBook,
      htmlBook: htmlBook,
      chapterDocIndex: props.chapterDocIndex,
      chapter: props.chapter,
      color: highlightUtil.formatHighlightValue(highlight),
      t: t,
      onNoteClick: handleNoteClick,
      onSuccess: () => {
        handleOpenMenu(false);
        handleFetchNotes();
        handleMenuMode("");
      },
    });
  };

  const handleNoteClick = (event: Event) => {
    handleNoteKey((event.target as any).dataset.key);
    handleMenuMode("note");
    handleOpenMenu(true);
  };
  const handleJump = (url: string) => {
    openExternalUrl(url);
  };
  const handleSearchInternet = () => {
    const query = getSelection(currentBook);
    handleJump(
      navigator.language === "zh-CN"
        ? "https://www.baidu.com/s?wd=" + query
        : "https://www.google.com/search?q=" + query
    );
  };
  const handleSpeak = () => {
    var msg = new SpeechSynthesisUtterance();
    msg.text = getSelection(currentBook);
    if (window.speechSynthesis && window.speechSynthesis.getVoices) {
      msg.voice = window.speechSynthesis.getVoices()[0];
      window.speechSynthesis.speak(msg);
    }
  };

  const handleReadFromHere = () => {
    const text =
      getSelectionSentence(currentBook) ||
      getSelection(currentBook);
    if (!text) return;

    handleSpeechStartText(text);
    handleSpeechAutoStart(true);
    handleSpeechDialog(true);
    handleOpenMenu(false);
  };

  const handleAssistant = () => {
    const text = getSelection(currentBook);
    if (!text) return;

    // 侧边栏停靠后正文会重排、原选区消失，先记下引文以便重排后重新标记和定位
    captureQuoteAnchor(currentBook);
    handleQuoteText(text);
    handleMenuMode("assistant");
    handleOpenMenu(true);
  };

  // AI 伴读 v2：「没看懂」分层解释，在书页右侧浮动显示，不占用问书面板
  const handleExplain = () => {
    const text = getSelection(currentBook);
    if (!text) return;
    requestExplain({ text, docIndex: props.chapterDocIndex });
    handleOpenMenu(false);
  };

  // AI 伴读：划选任意文字即可在书页旁使用伴读功能，不必先打开伴读面板
  const handleCompanion = (action: CompanionAction) => {
    const text = getSelection(currentBook);
    if (!text) return;
    requestSelectionCompanion({ text, docIndex: props.chapterDocIndex, action });
    handleOpenMenu(false);
  };

  const handleOptionClick = (optionKey: PopupOptionKey) => {
    switch (optionKey) {
      case "note":
        handleNote();
        break;
      case "highlight":
        handleDigest();
        break;
      case "translation":
        handleTrans();
        break;
      case "copy":
        handleCopy();
        break;
      case "dict":
        handleDict();
        break;
      case "browser":
        handleSearchInternet();
        break;
      case "speaker":
        handleSpeak();
        break;
      case "speech-start":
        handleReadFromHere();
        break;
      case "assistant":
        handleAssistant();
        break;
      case "explain":
        handleExplain();
        break;
      default:
        break;
    }
  };

  const [isMoreOpen, setIsMoreOpen] = useState(false);
  const isFixedLayout = isFixedLayoutBook(currentBook);
  const options = popupList.filter((item) => {
    if (isFixedLayout && (item.key === "note" || item.key === "highlight")) {
      return false;
    }
    // 依赖全书索引与本地 AI 调用，仅桌面端
    if (item.key === "explain" && !isElectron) return false;
    // 伴读功能单独成组，不混在常用操作里
    if (item.key === "explain") return false;
    return true;
  });
  const primary = options.filter((item) => !item.secondary);
  const secondary = options.filter((item) => item.secondary);
  const renderOption = (item: (typeof options)[number]) => (
    <div
      key={item.key}
      className={item.name + "-option"}
      onClick={() => {
        handleOptionClick(item.key);
      }}
    >
      <span
        data-tooltip-id="option-tooltip"
        data-tooltip-content={t(item.title)}
      >
        <span
          className={`icon-${item.icon} ${item.name}-icon`}
          style={{ pointerEvents: "none" }}
        ></span>
      </span>
      <span className="menu-option-label">{t(item.title)}</span>
    </div>
  );
  return (
    <div className="menu-list">
      <Tooltip id="option-tooltip" style={{ zIndex: 25 }} />
      {/* 伴读组：与其它选项同样的图标 + 文字，归在一起放在最上面。
          辅助阅读与「没看懂」的前三层重复，已由「没看懂」承担 */}
      {isElectron && (
        <div className="menu-companion-group">
          {[
            {
              key: "explain",
              icon: "explain",
              title: "I don't get it",
              onClick: handleExplain,
            },
            {
              key: "relate",
              icon: "share",
              title: "Knowledge links",
              onClick: () => handleCompanion("relate"),
            },
            {
              key: "further",
              icon: "search-book",
              title: "Further reading",
              onClick: () => handleCompanion("further"),
            },
          ].map((cell) => (
            <div
              key={cell.key}
              className="companion-option"
              onClick={cell.onClick}
            >
              <span
                data-tooltip-id="option-tooltip"
                data-tooltip-content={t(cell.title)}
              >
                <span
                  className={`icon-${cell.icon} ${cell.key}-icon`}
                  style={{ pointerEvents: "none" }}
                ></span>
              </span>
              <span className="menu-option-label">{t(cell.title)}</span>
            </div>
          ))}
        </div>
      )}
      {primary.map(renderOption)}
      {secondary.length > 0 && (
        <div
          className="more-option"
          onClick={() => setIsMoreOpen(!isMoreOpen)}
        >
          <span className="icon-more more-icon"></span>
          <span className="menu-option-label">
            {t(isMoreOpen ? "Less" : "More")}
          </span>
        </div>
      )}
      {isMoreOpen && secondary.map(renderOption)}
    </div>
  );
};

export default PopupOption;
