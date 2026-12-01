import { useTranslation } from "react-i18next";
import { useAppStore } from "../../../store/useAppStore";
import { requestAuthor } from "../../../utils/aiReading/guideNav";
import { authorFeatures } from "../../../utils/aiReading/authorDebateService";

/**
 * v3 I-C：核心观点旁的「问作者」「交锋」入口。按书籍类型决定显示哪些（工具书都不显示）。
 * className 沿用调用处的按钮样式（面板里是 ai-rc-action，书页注脚卡片里是 ai-note-card-action）。
 */
const AuthorActions = (props: {
  claim: string;
  docIndex: number;
  chapterTitle: string;
  className: string;
  onOpen?: () => void;
}) => {
  const { t } = useTranslation();
  const currentBook = useAppStore((s) => s.book.currentBook);
  if (!currentBook?.key || !props.claim) return null;
  const features = authorFeatures(currentBook);
  const open = (mode: "ask" | "debate") => {
    requestAuthor({ claim: props.claim, docIndex: props.docIndex, chapterTitle: props.chapterTitle, mode });
    props.onOpen?.();
  };
  return (
    <>
      {features.ask && (
        <span className={props.className} onClick={() => open("ask")}>
          {t("Ask the author")}
        </span>
      )}
      {features.debate && (
        <span className={props.className} onClick={() => open("debate")}>
          {t("Counterpoints")}
        </span>
      )}
    </>
  );
};

export default AuthorActions;
