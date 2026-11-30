// 划词翻译结果缓存：同一服务 + 源语言 + 目标语言 + 原文命中时直接显示，不再请求 AI。
// 只放内存（随应用退出清空），容量有限，按最近使用淘汰。

export class LruCache<V> {
  private map = new Map<string, V>();
  constructor(private limit: number) {}

  get(key: string): V | undefined {
    const value = this.map.get(key);
    if (value === undefined) return undefined;
    // 重新插入以标记为最近使用
    this.map.delete(key);
    this.map.set(key, value);
    return value;
  }

  set(key: string, value: V) {
    this.map.delete(key);
    this.map.set(key, value);
    while (this.map.size > this.limit) {
      const oldest = this.map.keys().next().value;
      if (oldest === undefined) break;
      this.map.delete(oldest);
    }
  }

  get size() {
    return this.map.size;
  }
}

export const makeTransKey = (
  service: string,
  from: string,
  to: string,
  text: string
) => [service, from || "", to || "", text.trim()].join("\u0001");

export const popupTransCache = new LruCache<string>(300);
