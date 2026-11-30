// 全文 / 段落翻译的分批与并发工具（纯逻辑，便于单测）

export interface ChunkOptions {
  maxItems: number;
  maxChars: number;
  /** 首批更小：LLM 要等整批 JSON 返回才能显示，首批越小，当前页译文出现越快 */
  firstMaxItems?: number;
  firstMaxChars?: number;
}

/** 按条数与字符数把文本切成批次；单条超长时独占一批 */
export const chunkTexts = (texts: string[], options: ChunkOptions): string[][] => {
  const batches: string[][] = [];
  let batch: string[] = [];
  let size = 0;
  const limits = () =>
    batches.length === 0
      ? {
          items: options.firstMaxItems ?? options.maxItems,
          chars: options.firstMaxChars ?? options.maxChars,
        }
      : { items: options.maxItems, chars: options.maxChars };
  for (const text of texts) {
    const { items, chars } = limits();
    if (batch.length && (batch.length >= items || size + text.length > chars)) {
      batches.push(batch);
      batch = [];
      size = 0;
    }
    batch.push(text);
    size += text.length;
  }
  if (batch.length) batches.push(batch);
  return batches;
};

/**
 * 以最多 limit 个并发按顺序处理 items（先开始的先处理）。
 * shouldContinue 返回 false 后不再启动新任务；单个任务失败不影响其他任务。
 */
export const runPool = async <T,>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<unknown>,
  shouldContinue: () => boolean = () => true
): Promise<void> => {
  let next = 0;
  const lane = async () => {
    while (next < items.length && shouldContinue()) {
      const index = next++;
      try {
        await worker(items[index], index);
      } catch (error) {
        console.error("Translation batch failed:", error);
      }
    }
  };
  const lanes = Math.max(1, Math.min(limit, items.length));
  await Promise.all(Array.from({ length: lanes }, lane));
};
