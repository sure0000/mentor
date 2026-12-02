import React, { useEffect, useRef, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import toast from "react-hot-toast";
import { isElectron } from "react-device-detect";
import { ConfigService } from "../../assets/lib/kookit-extra-browser.min";
import Bookmark from "../../models/Bookmark";
import BookLocation from "../../models/BookLocation";
import DatabaseService from "../../utils/storage/databaseService";
import TTSUtil from "../../utils/reader/ttsUtil";
import {
  handleExitFullScreen,
  handleFullScreen,
  isReadingRawPDF,
  getRightPanelInset,
} from "../../utils/common";
import { useAppStore } from "../../store/useAppStore";
import {
  DAY_BG,
  DAY_TEXT,
  NIGHT_BG,
  NIGHT_TEXT,
  isNightReaderBg,
} from "../../constants/themeList";
import { toggleNavTab } from "../../utils/reader/mouseEvent";
import { getReaderBackgroundColor } from "../../utils/reader/readerTheme";
import WindowControls from "../windowControls";
import "./readerTopToolbar.css";

export interface ReaderTopToolbarProps {
  isNearEdge: boolean;
  isSideRailShown: boolean;
  currentDuration: number;
  isMacOS: boolean;
  isSeparateElectronWindow: boolean;
  isFullscreen: boolean;
  showQuickButtons: () => void;
  hideQuickButtons: () => void;
  showSideRail: () => void;
  hideSideRail: () => void;
  handleDialogButtonHover: (
    handleDialog: (isOpen: boolean) => void,
    dialogSelector: string
  ) => {
    onMouseEnter: (event: { currentTarget: HTMLElement }) => void;
    onMouseLeave: () => void;
  };
  handleAnnotationClick: () => void;
  handleEnterReader: (position: string) => void;
}

declare var window: any;

const ReaderTopToolbar = (props: ReaderTopToolbarProps) => {
  const currentBook = useAppStore((s) => s.book.currentBook);
  const htmlBook = useAppStore((s) => s.reader.htmlBook);
  const readerMode = useAppStore((s) => s.reader.readerMode);
  const readerBackgroundColor = useAppStore((s) => s.reader.backgroundColor);
  const currentChapter = useAppStore((s) => s.reader.currentChapter);
  const renderBookFunc = useAppStore((s) => s.book.renderBookFunc);
  const handleBackgroundColor = useAppStore((s) => s.handleBackgroundColor);
  const isSettingLocked = useAppStore((s) => s.reader.isSettingLocked);
  const isDockedRight = useAppStore((s) => s.reader.isDockedRight);
  const companionInset = useAppStore((s) => s.reader.companionInset);
  const isNavLocked = useAppStore((s) => s.reader.isNavLocked);
  const isAnnotationOpen = useAppStore((s) => s.reader.isAnnotationOpen);
  const handleStudyLangDialog = useAppStore((s) => s.handleStudyLangDialog);
  const handleAssistReadDialog = useAppStore((s) => s.handleAssistReadDialog);
  const handleScalePageDialog = useAppStore((s) => s.handleScalePageDialog);
  const handleSpeechDialog = useAppStore((s) => s.handleSpeechDialog);
  const handleMenuMode = useAppStore((s) => s.handleMenuMode);
  const handleOriginalText = useAppStore((s) => s.handleOriginalText);
  const handleOpenMenu = useAppStore((s) => s.handleOpenMenu);
  const isCompanionOpen = useAppStore((s) => s.reader.isCompanionOpen);
  const handleCompanionPanel = useAppStore((s) => s.handleCompanionPanel);
  const handlePdfTranslationPanel = useAppStore(
    (s) => s.handlePdfTranslationPanel
  );
  const handleReadingState = useAppStore((s) => s.handleReadingState);
  const handleFetchBookmarks = useAppStore((s) => s.handleFetchBookmarks);
  const handleShowBookmark = useAppStore((s) => s.handleShowBookmark);
  const handleSearch = useAppStore((s) => s.handleSearch);
  const handleHtmlBook = useAppStore((s) => s.handleHtmlBook);
  const { t } = useTranslation();
  const [timeLeft, setTimeLeft] = useState(0);
  const { isFullscreen } = props;
  const timeStampRef = useRef(Date.now());
  const speedRef = useRef(30000);

  const handleDisplayBookmark = async () => {
    const book = useAppStore.getState().book.currentBook;
    if (!book?.key) return;
    handleShowBookmark(false);
    let bookLocation: {
      text: string;
      count: string;
      chapterTitle: string;
      chapterDocIndex: string;
      chapterHref: string;
      percentage: string;
      cfi: string;
    } = ConfigService.getObjectConfig(book.key, "recordLocation", {});
    let bookmarks = await DatabaseService.getRecordsByBookKey(
      book.key,
      "bookmarks"
    );
    bookmarks.forEach((item) => {
      if (item.cfi === JSON.stringify(bookLocation)) {
        handleShowBookmark(true);
      }
    });
  };

  const handleScreen = () => {
    isFullscreen ? handleExitFullScreen() : handleFullScreen();
  };

  const handleExit = async () => {
    handleReadingState(false);
    handleSearch(false);
    window.speechSynthesis && window.speechSynthesis.cancel();
    TTSUtil.pauseAudio();
    if (isElectron) {
      await window.electronAPI.invoke("reader-window-close");
    } else {
      handleExitFullScreen();
      handleHtmlBook(null);
      ConfigService.setReaderConfig("isFinishWebReading", "yes");
      window.close();
    }
  };

  const handleAddBookmark = async () => {
    const state = useAppStore.getState();
    const book = state.book.currentBook;
    const htmlBook = state.reader.htmlBook;
    if (!book?.key || !htmlBook) return;
    let bookKey = book.key;
    let bookLocation: BookLocation = ConfigService.getObjectConfig(
      bookKey,
      "recordLocation",
      {}
    );
    let text = bookLocation.text;
    let chapter = bookLocation.chapterTitle;
    let percentage = bookLocation.percentage;
    let isDuplicate = false;
    let bookmarks = await DatabaseService.getRecordsByBookKey(
      bookKey,
      "bookmarks"
    );
    for (let i = 0; i < bookmarks.length; i++) {
      if (
        bookmarks[i].percentage === bookLocation.percentage &&
        bookmarks[i].page === bookLocation.page
      ) {
        isDuplicate = true;
        break;
      }
    }
    if (isDuplicate) {
      toast.error(t("Bookmark already exists"));
      return;
    }

    let cfi = JSON.stringify(bookLocation);
    if (!text) {
      text = (await htmlBook.rendition.visibleText()).join(" ");
    }
    text = text
      .replace(/\s\s/g, "")
      .replace(/\r/g, "")
      .replace(/\n/g, "")
      .replace(/\t/g, "")
      .replace(/\f/g, "");

    let bookmark = new Bookmark(
      bookKey,
      cfi,
      text.substr(0, 200),
      percentage,
      chapter
    );
    await DatabaseService.saveRecord(bookmark, "bookmarks");
    handleFetchBookmarks();
    handleShowBookmark(true);
  };

  useEffect(() => {
    if (!htmlBook) return;
    const rendition = htmlBook.rendition;
    const onPageChanged = async () => {
      speedRef.current = Date.now() - timeStampRef.current;
      timeStampRef.current = Date.now();
      let pageProgress = await rendition.getProgress();
      setTimeLeft(
        ((pageProgress.totalPage - pageProgress.currentPage) *
          speedRef.current) /
          1000
      );
      handleDisplayBookmark();
    };
    rendition.on("page-changed", onPageChanged);
    return () => {
      rendition.off?.("page-changed", onPageChanged);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [htmlBook]);

  const [isMoreOpen, setIsMoreOpen] = useState(false);
  const moreClicked = useRef(false);
  const closeMore = () => {
    moreClicked.current = false;
    setIsMoreOpen(false);
  };

  /** 低频工具聚合进「更多」菜单；点击后在「更多」按钮下方打开原有的设置浮层 */
  const moreRef = useRef<HTMLDivElement | null>(null);
  const openDialog =
    (handleDialog: (isOpen: boolean) => void, selector: string) =>
    () => {
      if (!moreRef.current) return;
      const hover = props.handleDialogButtonHover(handleDialog, selector);
      // 浮层定位到「更多」按钮下方
      hover.onMouseEnter({ currentTarget: moreRef.current });
      // 浮层自身在鼠标移出时收起；鼠标一直没移上去时稍后收起
      window.setTimeout(hover.onMouseLeave, 1500);
    };
  const isTextBook = !!currentBook && !isReadingRawPDF(currentBook);
  const isNightTheme = isNightReaderBg(readerBackgroundColor || getReaderBackgroundColor());
  const moreItems: {
    key: string;
    icon: string;
    label: string;
    onClick: () => void;
  }[] = [
    // 翻译：所有可读文字的书共用一个入口，PDF 的覆盖/侧边对照在同一个浮层里切换
    ...(currentBook
      ? [
          {
            key: "trans",
            icon: "icon-trans",
            label: "Translate",
            onClick: openDialog(
              handleStudyLangDialog,
              ".study-lang-dialog-container"
            ),
          },
        ]
      : []),
    ...(isTextBook
      ? [
          {
            key: "assist",
            icon: "icon-reading-mode",
            label: "Reading modes",
            onClick: openDialog(
              handleAssistReadDialog,
              ".assist-read-dialog-container"
            ),
          },
        ]
      : []),
    ...(readerMode === "scroll" || readerMode === "single"
      ? [
          {
            key: "scale",
            icon: "icon-page-width",
            label: "Page width",
            onClick: openDialog(
              handleScalePageDialog,
              ".scale-page-dialog-container"
            ),
          },
        ]
      : []),
    ...(currentBook &&
    isReadingRawPDF(currentBook) &&
    currentBook.description?.indexOf("scanned") > -1
      ? [
          {
            key: "annotation",
            icon: "icon-pen-line",
            label: "Annotation",
            onClick: () => props.handleAnnotationClick(),
          },
        ]
      : []),
    ...(isTextBook
      ? [
          {
            key: "night",
            icon: isNightTheme ? "icon-day" : "icon-night",
            label: isNightTheme ? "Light mode" : "Night mode",
            onClick: () => handleToggleNightTheme(),
          },
        ]
      : []),
    // 朗读用得少，从侧边工具栏收进「更多」
    {
      key: "speech",
      icon: "icon-earphone-line",
      label: "Text to speech",
      onClick: openDialog(handleSpeechDialog, ".speech-dialog-container"),
    },
    {
      key: "fullscreen",
      icon: isFullscreen ? "icon-fullscreen-exit" : "icon-fullscreen-line",
      label: isFullscreen ? "Exit full screen" : "Full screen",
      onClick: () => handleScreen(),
    },
    { key: "exit", icon: "icon-exit", label: "Exit", onClick: handleExit },
  ];

  // 微信读书式日间 / 夜间一键切换
  const handleToggleNightTheme = () => {
    const backgroundColor = isNightTheme ? DAY_BG : NIGHT_BG;
    ConfigService.setReaderConfig("backgroundColor", backgroundColor);
    ConfigService.setReaderConfig("textColor", isNightTheme ? DAY_TEXT : NIGHT_TEXT);
    handleBackgroundColor(backgroundColor);
    renderBookFunc();
  };
  const bookTitle = [currentBook?.name, currentChapter]
    .filter(Boolean)
    .join(" · ");
  const showCustomWindowControls =
    props.isSeparateElectronWindow && !props.isMacOS;
  const showMacWindowControls =
    props.isSeparateElectronWindow && props.isMacOS;

  return (
    <>
      {showMacWindowControls && (
        <div
          className="reader-hover-controls reader-quick-buttons"
          onMouseEnter={props.showQuickButtons}
          onMouseLeave={props.hideQuickButtons}
          style={{
            position: "absolute",
            top: 0,
            left: 15,
            zIndex: 17,
            display: "flex",
            color: ConfigService.getReaderConfig("textColor") || "",
          }}
        >
          <WindowControls t={t} isMacOS isFullscreen={isFullscreen} toggleFullscreen={handleScreen} />
        </div>
      )}
      {!props.isSeparateElectronWindow && (
        <button
          type="button"
          className="reader-exit-button reader-hover-controls"
          aria-label={t("Exit")}
          title={t("Exit")}
          onClick={handleExit}
        >
          <span className="icon-exit" aria-hidden="true" />
        </button>
      )}
      {htmlBook && (
        <div
          style={{
            position: "absolute",
            top: 0,
            left:
              showMacWindowControls ? 125 : props.isSeparateElectronWindow ? 15 : 60,
            zIndex: 9,
            height: 28,
            display: "flex",
            alignItems: "flex-start",
            opacity: props.isNearEdge ? 1 : 0,
            visibility: props.isNearEdge ? "visible" : "hidden",
            transition: "opacity 0.3s ease, visibility 0.3s ease",
            color: ConfigService.getReaderConfig("textColor") || "",
          }}
        >
          <div
            className="reader-setting-icon-container reader-toolbar-bookmark"
            aria-label={t("Bookmark")}
            data-tooltip-id="my-tooltip"
            data-tooltip-content={t("Bookmark")}
            onClick={() => {
              handleAddBookmark();
            }}
          >
            <span
              className="icon-bookmark-line reader-setting-icon"
              style={{ fontSize: 19 }}
            ></span>
          </div>
          <span
            className="reader-top-toolbar-time"
            style={{
              height: 28,
              display: "flex",
              alignItems: "center",
              fontSize: 13,
              lineHeight: "28px",
              whiteSpace: "nowrap",
              opacity: 0.9,
              marginTop: 12,
              marginLeft: 12,
            }}
          >
            <Trans
              i18nKey="Current reading time"
              count={Math.floor(
                Math.abs(Math.floor(props.currentDuration / 60))
              )}
            >
              Current reading time:
              {{
                count: Math.abs(Math.floor(props.currentDuration / 60)),
              }}
              min
            </Trans>
            &nbsp;&nbsp;
            <Trans
              i18nKey="Remaining reading time"
              count={Math.ceil(timeLeft / 60)}
            >
              Remaining reading time:
              {{
                count: `${Math.ceil(timeLeft / 60)}`,
              }}
              min
            </Trans>
          </span>
        </div>
      )}

      {htmlBook && isTextBook && bookTitle && (
        <div
          className={
            "reader-top-title" + (props.isNearEdge ? " visible" : "")
          }
          style={{
            left: isNavLocked ? 300 : 0,
            right: getRightPanelInset(isSettingLocked, isDockedRight, companionInset),
            color: ConfigService.getReaderConfig("textColor") || "",
          }}
        >
          <span className="reader-top-title-text">{bookTitle}</span>
        </div>
      )}
      <div
        className={
          "reader-quick-buttons reader-side-rail" +
          (props.isNearEdge || props.isSideRailShown ? " is-active" : "")
        }
        onMouseEnter={props.showSideRail}
        onMouseLeave={props.hideSideRail}
        style={{
          right:
            (isSettingLocked || isDockedRight || companionInset > 0
              ? getRightPanelInset(isSettingLocked, isDockedRight, companionInset)
              : 0) + 20,
          color: ConfigService.getReaderConfig("textColor") || "",
          ["--rail-bg" as string]: readerBackgroundColor,
        }}
      >
        {/* 伴读是阅读器的核心功能，放在工具栏最上面并用品牌色突出 */}
        {isElectron && (
          <div
            className={
              "reader-setting-icon-container reader-rail-companion" +
              (isCompanionOpen ? " is-on" : "")
            }
            aria-label={t("Reading Companion")}
            data-tooltip-id="my-tooltip"
            data-tooltip-content={t("Reading Companion")}
            data-tooltip-place="left"
            onClick={() => {
              handlePdfTranslationPanel(false);
              handleCompanionPanel(!isCompanionOpen);
            }}
          >
            <span
              className={`icon-companion reader-setting-icon`}
              style={{ fontSize: 19 }}
            ></span>
          </div>
        )}
        <div
          className="reader-setting-icon-container"
          aria-label={t("Content")}
          data-tooltip-id="my-tooltip"
          data-tooltip-content={t("Content")}
          data-tooltip-place="left"
          onClick={() => props.handleEnterReader("left")}
        >
          <span
            className="icon-toc reader-setting-icon"
            style={{ fontSize: 18 }}
          ></span>
        </div>
        {isTextBook && (
          <div
            className="reader-setting-icon-container"
            aria-label={t("Notes")}
            data-tooltip-id="my-tooltip"
            data-tooltip-content={t("Notes")}
            data-tooltip-place="left"
            onClick={() => toggleNavTab("notes")}
          >
            <span
              className="icon-note reader-setting-icon"
              style={{ fontSize: 18 }}
            ></span>
          </div>
        )}
        <div
          className="reader-setting-icon-container"
          aria-label={t("Setting")}
          data-tooltip-id="my-tooltip"
          data-tooltip-content={t("Setting")}
          data-tooltip-place="left"
          onClick={() => props.handleEnterReader("right")}
        >
          <span
            className="icon-text-setting reader-setting-icon"
            style={{ fontSize: 18 }}
          ></span>
        </div>
        <div
          className="reader-setting-icon-container"
          aria-label={t("Reading Assistant")}
          data-tooltip-id="my-tooltip"
          data-tooltip-content={t("Reading Assistant")}
          data-tooltip-place="left"
          onClick={async () => {
            if (!htmlBook) return;
            handleMenuMode("assistant");
            handleOriginalText(await htmlBook.rendition.chapterText());
            handleOpenMenu(true);
          }}
        >
          <span
            className={`icon-ai-chat reader-setting-icon`}
            style={{ fontSize: 19 }}
          ></span>
        </div>
        <div
          ref={moreRef}
          className="reader-setting-icon-container reader-more-container"
          onMouseEnter={() => setIsMoreOpen(true)}
          onMouseLeave={closeMore}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) closeMore();
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape" && isMoreOpen) {
              event.stopPropagation();
              closeMore();
              moreRef.current?.querySelector("button")?.focus();
            }
          }}
        >
          <button
            type="button"
            className="reader-more-trigger"
            aria-label={t("More")}
            aria-expanded={isMoreOpen}
            onClick={() => {
              moreClicked.current = !moreClicked.current;
              setIsMoreOpen(moreClicked.current);
            }}
          >
            <span className="icon-more reader-setting-icon" style={{ fontSize: 19 }} />
          </button>
          {isMoreOpen && (
            <div className="sort-dialog-container reader-more-menu">
              {moreItems.map((item) => (
                <button
                  type="button"
                  key={item.key}
                  className="reader-more-item"
                  onClick={(event) => {
                    event.stopPropagation();
                    closeMore();
                    item.onClick();
                  }}
                >
                  <span
                    className={item.icon + " reader-more-item-icon"}
                  ></span>
                  {t(item.label)}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
      {showCustomWindowControls && (
        <div
          className="reader-quick-buttons reader-hover-controls"
          onMouseEnter={props.showQuickButtons}
          onMouseLeave={props.hideQuickButtons}
          style={{
            position: "absolute",
            top: 0,
            right:
              isSettingLocked || isDockedRight || companionInset > 0
                ? getRightPanelInset(isSettingLocked, isDockedRight, companionInset)
                : 15,
            zIndex: 17,
            display: "flex",
            transition: "right 0.3s cubic-bezier(0.22, 1, 0.36, 1)",
            color: ConfigService.getReaderConfig("textColor") || "",
          }}
        >
          <WindowControls t={t} isFullscreen={isFullscreen} toggleFullscreen={handleScreen} />
        </div>
      )}
    </>
  );
};

export default ReaderTopToolbar;
