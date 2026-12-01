import { describe, expect, it, vi } from "vitest";
vi.mock("../../assets/lib/kookit-extra-browser.min", () => ({
  ConfigService: {},
  KookitConfig: { StyleKeys: ["fontSize", "margin", "pdfReaderMode", "isAllowScript"] },
}));

import { cloudPreferenceConfig, preferenceSyncRecords } from "./readerPreferences";

const stamp = (time: number) => ({ operation: "update", time });
const font = "config.readerConfig.browser.fontSize";
const bookStyle = "config.objectConfig.seperateStyleConfig.book-a";

describe("reader preference sync", () => {
  it("includes portable settings and independent book layout, without device paths or credentials", () => {
    const config = cloudPreferenceConfig({
      readerConfig: JSON.stringify({
        fontSize: "24", pdfFitPage: "no", shortcutConfig: "{}", lang: "ja",
        storageLocation: "/private", customTtsConfig: "private", isAllowScript: "yes",
      }),
      seperateStyleBooks: '["book-a"]',
      seperateStyleConfig: '{"book-a":{"margin":"12","isAllowScript":"yes"}}',
    });
    expect(JSON.parse(config.readerConfig)).toEqual({ fontSize: "24", pdfFitPage: "no", shortcutConfig: "{}", lang: "ja" });
    expect(JSON.parse(config.seperateStyleBooks)).toEqual(["book-a"]);
    expect(JSON.parse(config.seperateStyleConfig)).toEqual({ "book-a": { margin: "12" } });
  });

  it("ignores legacy timestamps without a value and preserves unrelated library records", () => {
    const other = "database.sqlite.notes.note-a";
    expect(preferenceSyncRecords({}, { [font]: stamp(50), [bookStyle]: stamp(9), [other]: stamp(9) }))
      .toEqual({ [other]: stamp(9) });
    const deletion = { operation: "delete", time: 25 };
    expect(preferenceSyncRecords({ readerConfig: '{"fontSize":""}' }, { [font]: stamp(20), [bookStyle]: deletion }))
      .toEqual({ [font]: stamp(20), [bookStyle]: deletion });
  });

  it("gives cloud values precedence over unedited defaults, but retains actual edits", () => {
    const local = { readerConfig: '{"fontSize":"18"}' };
    expect(preferenceSyncRecords(local, {})).toEqual({ [font]: stamp(1) });
    expect(preferenceSyncRecords(local, {}, { [font]: stamp(1) })).toEqual({});
    expect(preferenceSyncRecords(local, { [font]: stamp(21) }, { [font]: stamp(20) }))
      .toEqual({ [font]: stamp(21) });
  });
});
