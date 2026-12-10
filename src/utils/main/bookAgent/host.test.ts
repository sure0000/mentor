import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  classifyError,
  defaultRoots,
  describeGrantedRoots,
  ensureFolderApproval,
  formatFolderDigest,
  isDefaultRoot,
  labelOf,
  resetFolderApprovals,
  resetFolderDigestCache,
  scanGrantedFolders,
  summarize,
} from "./host.js";

describe("formatFolderDigest", () => {
  it("把目录统计和书名写进提示", () => {
    const text = formatFolderDigest([
      {
        label: "Documents",
        totalFiles: 3,
        extensions: { epub: 2, pdf: 1 },
        titles: ["三体", "活着"],
        truncated: true,
      },
    ]);
    expect(text).toContain("Documents");
    expect(text).toContain("epub×2");
    expect(text).toContain("书名：三体、活着");
    expect(text).toContain("已截断");
  });

  it("没有目录时返回空串", () => {
    expect(formatFolderDigest([])).toBe("");
    expect(formatFolderDigest(undefined)).toBe("");
  });
});

describe("scanGrantedFolders", () => {
  let dir = "";

  beforeEach(() => {
    resetFolderDigestCache();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "mentor-digest-"));
    fs.writeFileSync(path.join(dir, "a.epub"), "");
    fs.writeFileSync(path.join(dir, "b.pdf"), "");
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("扫描授权目录，并按签名缓存结果", () => {
    const first = scanGrantedFolders({ "root-1": dir });
    expect(first).toHaveLength(1);
    expect(first[0].totalFiles).toBe(2);

    // 文件删了但缓存还在，短时间内不会重扫
    fs.rmSync(path.join(dir, "a.epub"));
    expect(scanGrantedFolders({ "root-1": dir })[0].totalFiles).toBe(2);

    resetFolderDigestCache();
    expect(scanGrantedFolders({ "root-1": dir })[0].totalFiles).toBe(1);
  });

  it("首次扫描时通知渲染端，命中缓存不再重复通知", () => {
    let emitted: unknown = null;
    scanGrantedFolders({ "root-1": dir }, (folders: unknown) => {
      emitted = folders;
    });
    expect((emitted as { label: string }[] | null)?.[0]?.label).toBe(path.basename(dir));

    emitted = null;
    scanGrantedFolders({ "root-1": dir }, (folders: unknown) => {
      emitted = folders;
    });
    expect(emitted).toBeNull();
  });
});

describe("默认目录免确认", () => {
  beforeEach(() => resetFolderApprovals());

  it("默认目录不弹窗直接放行", async () => {
    const dirs = Object.values(defaultRoots()) as string[];
    if (!dirs.length) return;
    let calls = 0;
    const ask = async () => {
      calls += 1;
      return false;
    };
    expect(await ensureFolderApproval(dirs[0], ask)).toBe(true);
    expect(calls).toBe(0);
  });

  it("新增目录仍然询问", async () => {
    let calls = 0;
    const ask = async () => {
      calls += 1;
      return true;
    };
    expect(await ensureFolderApproval("/tmp/mentor-not-default", ask)).toBe(true);
    expect(calls).toBe(1);
  });

  it("isDefaultRoot 只认默认目录", () => {
    for (const dir of Object.values(defaultRoots()) as string[]) {
      expect(isDefaultRoot(dir)).toBe(true);
    }
    expect(isDefaultRoot("/definitely/not/default")).toBe(false);
    expect(isDefaultRoot("")).toBe(false);
  });
});

describe("ensureFolderApproval", () => {
  beforeEach(() => resetFolderApprovals());

  it("同一目录只询问一次", async () => {
    let calls = 0;
    const ask = async () => {
      calls += 1;
      return true;
    };
    expect(await ensureFolderApproval("/books", ask)).toBe(true);
    expect(await ensureFolderApproval("/books", ask)).toBe(true);
    expect(calls).toBe(1);
  });

  it("拒绝后不缓存，下次仍会询问", async () => {
    let calls = 0;
    const ask = async () => {
      calls += 1;
      return calls > 1;
    };
    expect(await ensureFolderApproval("/books", ask)).toBe(false);
    expect(await ensureFolderApproval("/books", ask)).toBe(true);
    expect(calls).toBe(2);
  });

  it("换目录会重新询问", async () => {
    let calls = 0;
    const ask = async () => {
      calls += 1;
      return true;
    };
    await ensureFolderApproval("/books", ask);
    await ensureFolderApproval("/other", ask);
    expect(calls).toBe(2);
  });
});

describe("describeGrantedRoots", () => {
  it("把授权目录的 rootId 写进系统提示，只暴露目录名", () => {
    const text = describeGrantedRoots({ roots: { "root-1": "/Users/me/Books" } });
    expect(text).toContain("rootId=root-1");
    expect(text).toContain("Books");
    expect(text).toContain("scan_folder");
    // 完整路径不应出现在 prompt 里
    expect(text).not.toContain("/Users/me");
  });

  it("多个目录逐条列出", () => {
    const text = describeGrantedRoots({
      roots: { "root-1": "/a/Books", "root-2": "/a/Comics" },
    });
    expect(text).toContain("rootId=root-1");
    expect(text).toContain("rootId=root-2");
  });

  it("没有授权目录时返回空串", () => {
    expect(describeGrantedRoots(undefined)).toBe("");
    expect(describeGrantedRoots({})).toBe("");
    expect(describeGrantedRoots({ roots: {} })).toBe("");
    expect(describeGrantedRoots({ roots: { "root-1": "" } })).toBe("");
    expect(describeGrantedRoots({ roots: "oops" })).toBe("");
  });
});

describe("classifyError", () => {
  it("识别不支持工具调用", () => {
    expect(
      classifyError("400: tools are not supported by this model")
    ).toBe("tool-calling-unsupported");
    expect(
      classifyError('{"error":{"message":"Unsupported parameter: tool_choice"}}')
    ).toBe("tool-calling-unsupported");
    expect(
      classifyError("This endpoint does not support function calling")
    ).toBe("tool-calling-unsupported");
  });

  it("识别鉴权失败", () => {
    expect(classifyError("401 Unauthorized")).toBe("auth");
    expect(classifyError("invalid api key")).toBe("auth");
  });

  it("识别模型不存在", () => {
    expect(classifyError("404 model not found")).toBe("model-not-found");
    expect(classifyError("unknown model: gpt-x")).toBe("model-not-found");
  });

  it("识别限流", () => {
    expect(classifyError("429 Too Many Requests")).toBe("rate-limit");
  });

  it("其余归为普通失败", () => {
    expect(classifyError("socket hang up")).toBe("failed");
    expect(classifyError("")).toBe("failed");
    expect(classifyError(undefined)).toBe("failed");
  });

  it("普通报错里出现 tools 字样也不会被误判", () => {
    expect(classifyError("fetch failed while loading book tools list")).toBe("failed");
  });
});

describe("labelOf", () => {
  it("给每个工具一个可读的中文名", () => {
    expect(labelOf("search_books")).toBe("检索书城");
    expect(labelOf("present_books")).toBe("交付书单");
    expect(labelOf("scan_folder")).toBe("查看本地书目");
  });

  it("未登记的工具回退到原名", () => {
    expect(labelOf("some_new_tool")).toBe("some_new_tool");
  });
});

describe("summarize", () => {
  it("检索结果给出条数", () => {
    expect(summarize("search_books", { books: [{}, {}, {}] })).toBe("找到 3 个候选项");
    expect(summarize("search_books", { books: [] })).toBe("没有找到匹配的书");
  });

  it("书库与笔记同时给出总数和返回条数", () => {
    expect(summarize("library_lookup", { total: 120, books: [{}, {}] })).toBe(
      "书库 120 本，返回 2 条"
    );
    expect(summarize("notes_lookup", { total: 9, notes: [{}] })).toBe(
      "笔记 9 条，返回 1 条"
    );
  });

  it("想读清单区分查看与写入", () => {
    expect(summarize("want_to_read", { action: "list", books: [{}, {}] })).toBe("想读 2 本");
    expect(summarize("want_to_read", { action: "add", added: true })).toBe("已加入想读");
    expect(summarize("want_to_read", { action: "remove", added: false })).toBe(
      "已更新想读清单"
    );
  });

  it("字段缺失时不抛错", () => {
    expect(summarize("search_books", undefined)).toBe("没有找到匹配的书");
    expect(summarize("unknown_tool", {})).toBe("");
  });
});
