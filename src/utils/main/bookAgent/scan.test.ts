import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { scanFolder } from "./scan.js";

let root = "";

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "mentor-scan-"));
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

const touch = (relative: string, content = "") => {
  const full = path.join(root, relative);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
};

describe("scanFolder", () => {
  it("只统计白名单扩展名并返回书名样本", () => {
    touch("万历十五年.epub");
    touch("notes.txt");
    touch("cover.jpg");
    const summary = scanFolder(root, { depth: 1 });
    expect(summary.totalFiles).toBe(2);
    expect(summary.extensions.epub).toBe(1);
    expect(summary.extensions.txt).toBe(1);
    expect(summary).not.toHaveProperty("extensions.jpg");
    expect(summary.titles).toContain("万历十五年");
  });

  it("返回全部书名，不只样本", () => {
    for (let i = 0; i < 30; i += 1) touch(`book-${i}.epub`);
    const summary = scanFolder(root, { depth: 1 });
    expect(summary.totalFiles).toBe(30);
    expect(summary.titles).toHaveLength(30);
    expect(summary.titles).toContain("book-29");
  });

  it("跳过隐藏目录与敏感文件", () => {
    touch(".ssh/id_rsa");
    touch(".env");
    touch("secret.token.epub");
    touch("正常.md");
    const summary = scanFolder(root, { depth: 2 });
    expect(summary.totalFiles).toBe(1);
    expect(summary.titles).toEqual(["正常"]);
  });

  it("不跟随符号链接", () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "mentor-outside-"));
    fs.writeFileSync(path.join(outside, "secret.epub"), "x");
    try {
      fs.symlinkSync(outside, path.join(root, "link"));
      const summary = scanFolder(root, { depth: 2 });
      expect(summary.totalFiles).toBe(0);
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it("默认遍历所有子目录", () => {
    touch("a.epub");
    touch("s1/b.epub");
    touch("s1/s2/c.epub");
    touch("s1/s2/s3/d.epub");
    expect(scanFolder(root).totalFiles).toBe(4);
  });

  it("遵守深度上限", () => {
    touch("a.epub");
    touch("sub/b.epub");
    touch("sub/deep/c.epub");
    expect(scanFolder(root, { depth: 0 }).totalFiles).toBe(1);
    expect(scanFolder(root, { depth: 1 }).totalFiles).toBe(2);
    expect(scanFolder(root, { depth: 2 }).totalFiles).toBe(3);
  });

  it("拒绝不存在的目录", () => {
    expect(() => scanFolder(path.join(root, "missing"), { depth: 1 })).toThrow();
  });
});
