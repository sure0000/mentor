// AI 伴读：把索引里的文档合并成读者眼中的「章」。
// PDF 等格式按页切分文档，同一章的每一页都继承该章标题；不合并时章节下拉里同一章会重复出现几十次。
import type { IndexChapter } from "./indexText";

export interface ChapterGroup {
  /** 第一页的 docIndex，作为这一章的标识 */
  key: number;
  title: string;
  /** 这一章包含的文档（按阅读顺序） */
  docIndexes: number[];
}

/** 相邻且标题相同的文档合并为一章；不相邻的同名章节（如每章末尾的「习题」）保持独立 */
export const groupChapters = (
  chapters: Pick<IndexChapter, "docIndex" | "title">[]
): ChapterGroup[] => {
  const groups: ChapterGroup[] = [];
  for (const c of chapters) {
    const last = groups[groups.length - 1];
    if (last && last.title === c.title) {
      last.docIndexes.push(c.docIndex);
    } else {
      groups.push({ key: c.docIndex, title: c.title, docIndexes: [c.docIndex] });
    }
  }
  return groups;
};

/** docIndex 所在的章；不在任何一章里（如封面等被过滤掉的文档）时为 null */
export const findGroup = (groups: ChapterGroup[], docIndex: number) =>
  groups.find((g) => g.docIndexes.includes(docIndex)) || null;
