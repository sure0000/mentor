// 书城书目卡片：分类浏览、想读书架和 AI 荐书共用同一套卡片与封面逻辑。
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { DoubanBook } from "../../utils/request/douban";
import type { StoreSourceId } from "../../utils/storage/wantToRead";

export const StoreCover = ({ src, title }: { src: string; title: string }) => {
  const [isFailed, setIsFailed] = useState(false);
  useEffect(() => setIsFailed(false), [src]);
  if (!src || isFailed) {
    return <div className="book-store-cover-placeholder">{title}</div>;
  }
  return (
    <img
      src={src}
      alt=""
      loading="lazy"
      className="book-store-cover-img"
      onError={() => setIsFailed(true)}
    />
  );
};

// 五星展示：按评分制换算成 0~5 颗星，按半星取整
export const RatingStars = ({ rating, max }: { rating: number; max: number }) => {
  const percent = Math.round((rating * 10) / max) * 10;
  return (
    <span className="book-store-stars">
      <span className="book-store-stars-fill" style={{ width: percent + "%" }}>
        ★★★★★
      </span>
      ☆☆☆☆☆
    </span>
  );
};

export type StoreBookItem = DoubanBook & { sourceId: StoreSourceId };

export const StoreBookCard = ({
  book,
  ratingMax,
  transTitle,
  onOpen,
  reason,
}: {
  book: StoreBookItem;
  ratingMax: number;
  transTitle?: string;
  onOpen: () => void;
  /** AI 荐书时显示推荐理由 */
  reason?: string;
}) => {
  const { t } = useTranslation();
  return (
    <div className="book-store-card" onClick={onOpen}>
      <div className="book-store-cover">
        <StoreCover src={book.coverUrl} title={book.title} />
      </div>
      <div className="book-store-card-title" title={book.title}>
        {book.title}
      </div>
      {transTitle && (
        <div className="book-store-card-trans" title={transTitle}>
          {transTitle}
        </div>
      )}
      <div className="book-store-card-author" title={book.abstract}>
        {book.abstract}
      </div>
      {reason && (
        <div className="book-store-ai-reason" title={reason}>
          {reason}
        </div>
      )}
      <div className="book-store-card-rating">
        {book.rating !== null ? (
          <>
            <RatingStars rating={book.rating} max={ratingMax} />
            <span className="book-store-rating-value">{book.rating.toFixed(1)}</span>
          </>
        ) : (
          <span className="book-store-rating is-empty">
            {t("Not enough ratings")}
          </span>
        )}
      </div>
    </div>
  );
};
