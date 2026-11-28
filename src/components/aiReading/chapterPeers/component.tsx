import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  PEER_CATEGORIES,
  PeerCategory,
  peerPointsForChapter,
} from "../../../utils/aiReading/peerSummary";
import { loadPeerSummary } from "../../../utils/aiReading/peerSummaryService";
import "../chapterPreview/chapterPreview.css";
import "../peerSummaryCard/peerSummaryCard.css";

interface ChapterPeersProps {
  bookKey: string;
  docIndex: number;
}

const LABEL_KEYS: Record<PeerCategory, string> = {
  gains: "Shared takeaways",
  difficulties: "Common difficulties",
  controversies: "Main controversies",
  misreadings: "Common misreadings",
};

/**
 * AI 伴读 v2 E3：本章的读者视角（来自 E1 的归纳中对应到本章的条目）。
 * 默认折叠：读者可能想先独立形成自己的理解，看完再对照别人。只读缓存，不调用 AI。
 */
const ChapterPeers = ({ bookKey, docIndex }: ChapterPeersProps) => {
  const { t } = useTranslation();
  const [isOpen, setIsOpen] = useState(false);
  const summary = loadPeerSummary(bookKey);
  const groups = PEER_CATEGORIES.map((k) => ({
    k,
    points: peerPointsForChapter(summary, docIndex, k),
  })).filter((g) => g.points.length > 0);
  if (!groups.length) return null;
  const total = groups.reduce((n, g) => n + g.points.length, 0);

  return (
    <div className="ai-points-section ai-peer-card">
      <div
        className="ai-points-label ai-peer-head"
        onClick={() => setIsOpen(!isOpen)}
      >
        <span>
          {isOpen ? "▾" : "▸"} {t("What other readers say about this chapter")}{" "}
          ({total})
        </span>
        <span className="ai-peer-badge">{t("Reader opinions")}</span>
      </div>
      {isOpen &&
        groups.map(({ k, points }) => (
          <div key={k} className={"ai-peer-group ai-peer-" + k}>
            <div className="ai-preview-label">{t(LABEL_KEYS[k])}</div>
            {points.map((p, i) => (
              <div key={i} className="ai-peer-point">
                <div>{p.point}</div>
                {p.examples.map((e, j) => (
                  <div key={j} className="ai-peer-example">
                    “{e}”
                  </div>
                ))}
              </div>
            ))}
          </div>
        ))}
    </div>
  );
};

export default ChapterPeers;
