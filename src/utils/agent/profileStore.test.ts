import { beforeEach, describe, expect, it } from "vitest";
import { emptyProfile } from "./profile";
import {
  clearProfile,
  folderFromScan,
  loadProfile,
  mergeFolderScan,
  removeFolderProfile,
  saveProfile,
} from "./profileStore";

beforeEach(() => clearProfile());

describe("profileStore", () => {
  it("保存后能读回", () => {
    const profile = emptyProfile();
    saveProfile(profile);
    expect(loadProfile()?.generatedAt).toBe(profile.generatedAt);
  });

  it("把扫描结果并进画像，同名目录覆盖", () => {
    saveProfile(emptyProfile());
    mergeFolderScan({
      label: "Books",
      totalFiles: 3,
      extensions: { epub: 3 },
      titles: ["三体", "三体 II", "活着"],
      truncated: false,
    });
    const first = loadProfile();
    expect(first?.folders).toHaveLength(1);
    expect(first?.folders?.[0]?.label).toBe("Books");
    expect(first?.folders?.[0]?.topTerms).toContain("三体");

    mergeFolderScan({
      label: "Books",
      totalFiles: 1,
      extensions: { pdf: 1 },
      titles: ["边城"],
      truncated: true,
    });
    const second = loadProfile();
    expect(second?.folders).toHaveLength(1);
    expect(second?.folders?.[0]?.totalFiles).toBe(1);
    expect(second?.folders?.[0]?.truncated).toBe(true);
  });

  it("移除目录时同步删掉画像条目", () => {
    saveProfile(emptyProfile());
    mergeFolderScan({ label: "Books", totalFiles: 1, titles: ["三体"] });
    removeFolderProfile("Books");
    expect(loadProfile()?.folders).toEqual([]);
  });

  it("没有画像时扫描结果不会凭空创建画像", () => {
    expect(mergeFolderScan({ label: "Books", titles: ["三体"] })).toBeNull();
    expect(loadProfile()).toBeNull();
  });

  it("非法输入返回 null", () => {
    expect(folderFromScan(null)).toBeNull();
    expect(folderFromScan({ titles: ["x"] })).toBeNull();
    expect(folderFromScan({ label: "   " })).toBeNull();
  });
});
