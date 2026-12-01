import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ConfigService } from "../../../assets/lib/kookit-extra-browser.min";
import { useAppStore } from "../../../store/useAppStore";
import { throttle } from "../../../utils/common";
import ReadingCompanion from "../readingCompanion";
import "./companionPanel.css";

const WIDTH_KEY = "aiCompanionPanelWidth";
const DEFAULT_WIDTH = 380;
const MIN_WIDTH = 320;
/** 至少给书页留出的宽度 */
const MIN_READER_WIDTH = 360;

const clampWidth = (w: number) =>
  Math.round(Math.max(MIN_WIDTH, Math.min(w, window.innerWidth - MIN_READER_WIDTH)));

const loadWidth = () => {
  const saved = parseInt(ConfigService.getReaderConfig(WIDTH_KEY) || "");
  return Number.isFinite(saved) ? saved : DEFAULT_WIDTH;
};

/** 伴读面板宽度写到根节点，供浮动卡片（预读卡、没看懂等）让位 */
const applyWidthVar = (w: number | null) => {
  const root = document.documentElement.style;
  if (w === null) root.removeProperty("--companion-width");
  else root.setProperty("--companion-width", `${w}px`);
};

/** AI 伴读：阅读器右侧独立一栏，与正文并排（正文按 companionInset 让位重排）；左边缘可拖动调整宽度 */
const CompanionPanel = () => {
  const { t } = useTranslation();
  const isCompanionOpen = useAppStore((s) => s.reader.isCompanionOpen);
  const handleCompanionPanel = useAppStore((s) => s.handleCompanionPanel);
  const handleCompanionInset = useAppStore((s) => s.handleCompanionInset);
  const [width, setWidth] = useState(() => clampWidth(loadWidth()));
  const [isDragging, setIsDragging] = useState(false);
  const widthRef = useRef(width);
  widthRef.current = width;

  useEffect(() => {
    applyWidthVar(isCompanionOpen ? width : null);
  }, [isCompanionOpen, width]);
  useEffect(() => () => applyWidthVar(null), []);
  // 正文让位：拖动过程中不重排（每次重排都要重新渲染书页），松开后按最终宽度重排一次
  useEffect(() => {
    if (isDragging) return;
    handleCompanionInset(isCompanionOpen ? width : 0);
  }, [isCompanionOpen, width, isDragging, handleCompanionInset]);
  useEffect(() => () => handleCompanionInset(0), [handleCompanionInset]);

  // 拖动：mousemove 节流（AGENTS.md），宽度没变不 setState；松开时保存
  useEffect(() => {
    if (!isDragging) return;
    const onMove = throttle((e: MouseEvent) => {
      const next = clampWidth(window.innerWidth - e.clientX);
      if (next !== widthRef.current) setWidth(next);
    }, 16);
    const onUp = (e: MouseEvent) => {
      // 节流可能吞掉最后一次移动：按松开位置定最终宽度
      const next = clampWidth(window.innerWidth - e.clientX);
      setWidth(next);
      setIsDragging(false);
      ConfigService.setReaderConfig(WIDTH_KEY, String(next));
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    document.body.classList.add("companion-resizing");
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      document.body.classList.remove("companion-resizing");
    };
  }, [isDragging]);

  if (!isCompanionOpen) return null;
  return (
    <div className="companion-panel" style={{ width }}>
      <div
        className={"companion-panel-resizer" + (isDragging ? " companion-panel-resizer-active" : "")}
        title={t("Drag to resize, double-click to reset")}
        onMouseDown={(e) => {
          e.preventDefault();
          setIsDragging(true);
        }}
        onDoubleClick={() => {
          const w = clampWidth(DEFAULT_WIDTH);
          setWidth(w);
          ConfigService.setReaderConfig(WIDTH_KEY, String(w));
        }}
      ></div>
      <div className="companion-panel-header">
        <span className="companion-panel-heading">
          <span className="icon-companion companion-panel-mark"></span>
          <span className="companion-panel-title">{t("Reading Companion")}</span>
        </span>
        <span
          className="icon-close companion-panel-close"
          aria-label={t("Close")}
          onClick={() => handleCompanionPanel(false)}
        ></span>
      </div>
      <div className="companion-panel-body">
        <ReadingCompanion />
      </div>
    </div>
  );
};

export default CompanionPanel;
