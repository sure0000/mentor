import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useAppStore } from "../../../store/useAppStore";
import type { BookIndex, IndexChapter } from "../../../utils/aiReading/indexText";
import type { ArgNode, ArgumentTree } from "../../../utils/aiReading/argumentTree";
import { countNodes } from "../../../utils/aiReading/argumentTree";
import {
  generateArgumentTree,
  isArgumentTreeRunning,
  loadArgumentTree,
} from "../../../utils/aiReading/argumentTreeService";
import { getCompanionSource } from "../../../utils/aiReading/bookProfileService";
import { hasAiBackend } from "../../../utils/aiReading/chapterPointsService";
import { ROLE_LABEL_KEYS } from "../readingCompanion/labels";
import { errorText } from "../chapterCompanion/component";
import "./argumentTree.css";

interface Props {
  index: BookIndex;
  chapter: IndexChapter;
  /** 本章原文标注更新时变化，触发重新组装 */
  marksVersion: number;
  onJump: (quote: string) => void;
}

/**
 * AI 伴读 v3 I-B：本章论证树（主张 → 理由 → 证据）。
 * 原文模式由段落角色组装（无调用）；知识模式点一下生成（一次短调用）。
 * 能在原文中定位的节点可点击跳转，定位不到的只显示文字。用嵌套列表 + CSS 连线，不引入图形库。
 */
const ArgumentTreeView = ({ index, chapter, marksVersion, onJump }: Props) => {
  const { t } = useTranslation();
  const currentBook = useAppStore((s) => s.book.currentBook);
  const [tree, setTree] = useState<ArgumentTree | null>(null);
  const [isRunning, setIsRunning] = useState(false);
  const [error, setError] = useState("");
  const [collapsed, setCollapsed] = useState<Set<number>>(new Set());
  /** 面板正在显示的章：生成完成时已换章就不更新 */
  const shownDoc = useRef(chapter.docIndex);
  shownDoc.current = chapter.docIndex;

  useEffect(() => {
    let alive = true;
    setTree(loadArgumentTree(index.bookKey, chapter));
    setError("");
    setCollapsed(new Set());
    const running = isArgumentTreeRunning(index.bookKey, chapter.docIndex);
    setIsRunning(running);
    // 面板关闭重开时接上进行中的生成
    if (running) {
      generateArgumentTree({ bookTitle: currentBook?.name || "", index, chapter })
        .then((tr) => alive && setTree(tr))
        .catch((e) => alive && setError(errorText(t, e)))
        .finally(() => alive && setIsRunning(false));
    }
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index.bookKey, chapter.docIndex, marksVersion]);

  const isKnowledge = getCompanionSource(index) === "knowledge";
  // 原文模式且还没有标注：论证骨架随「生成本章伴读」一起出现，这里不单独提供
  if (!tree && !isKnowledge) return null;

  const generate = () => {
    if (isRunning) return;
    if (!hasAiBackend()) {
      setError(t("AI_GUIDE_NO_SERVICE"));
      return;
    }
    const docIndex = chapter.docIndex;
    setIsRunning(true);
    setError("");
    generateArgumentTree({ bookTitle: currentBook?.name || "", index, chapter })
      .then((tr) => shownDoc.current === docIndex && setTree(tr))
      .catch((e) => shownDoc.current === docIndex && setError(errorText(t, e)))
      .finally(() => shownDoc.current === docIndex && setIsRunning(false));
  };

  const toggle = (i: number) => {
    const next = new Set(collapsed);
    if (next.has(i)) next.delete(i);
    else next.add(i);
    setCollapsed(next);
  };

  const renderNode = (node: ArgNode, key: string, claimIndex: number) => (
    <li key={key} className={"ai-tree-node ai-tree-node-" + node.kind}>
      {node.kind === "claim" && node.children.length > 0 && (
        <span
          className={"ai-tree-toggle" + (collapsed.has(claimIndex) ? " ai-tree-toggle-closed" : "")}
          onClick={() => toggle(claimIndex)}
        >
          ▾
        </span>
      )}
      <div
        className={"ai-tree-text" + (node.quote ? " ai-tree-text-link" : "")}
        title={node.quote ? t("Jump to this passage") : t("Not located in the original text")}
        onClick={() => node.quote && onJump(node.quote)}
      >
        <span className={"ai-tree-badge ai-tree-badge-" + node.kind}>{t(ROLE_LABEL_KEYS[node.kind])}</span>
        {node.text}
      </div>
      {node.children.length > 0 && !(node.kind === "claim" && collapsed.has(claimIndex)) && (
        <ul className="ai-tree-children">
          {node.children.map((c, i) => renderNode(c, key + "-" + i, claimIndex))}
        </ul>
      )}
    </li>
  );

  const counts = tree ? countNodes(tree.nodes) : null;

  return (
    <div className="ai-points-section">
      <div className="ai-points-label">
        {t("Argument tree")}{" "}
        {tree?.source === "knowledge" && <span className="ai-knowledge-badge">{t("From model knowledge")}</span>}
      </div>
      {!tree && !isRunning && (
        <div className="ai-guide-hint">
          {t("AI_ARGUMENT_TREE_HINT")}{" "}
          <span className="ai-guide-link" onClick={generate}>
            {t("Draw the argument tree")}
          </span>
        </div>
      )}
      {isRunning && (
        <div className="ai-guide-hint">
          <span className="icon-loading ai-guide-spin"></span> {t("Working out the structure...")}
        </div>
      )}
      {error && <div className="ai-points-error">{error}</div>}
      {tree && (
        <>
          {tree.thesis && <div className="ai-tree-thesis">{tree.thesis}</div>}
          <ul className="ai-tree">
            {tree.nodes.map((n, i) => renderNode(n, String(i), i))}
          </ul>
          <div className="ai-points-footer">
            <span className="ai-guide-hint">
              {t("AI_ARGUMENT_TREE_LOCATED", { located: counts?.located || 0, total: counts?.total || 0 })}
            </span>
            {tree.source === "knowledge" && !isRunning && (
              <span className="ai-guide-link" onClick={generate}>
                {t("Regenerate")}
              </span>
            )}
          </div>
        </>
      )}
    </div>
  );
};

export default ArgumentTreeView;
