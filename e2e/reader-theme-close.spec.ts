import { _electron, expect, test } from "@playwright/test";
import path from "node:path";

test("shared colors and closing only the current reader", async ({}, testInfo) => {
  const app = await _electron.launch({
    args: [path.resolve("e2e/fixtures/isolated-electron.cjs")],
    env: { ...process.env, ELECTRON_IS_DEV: "0", MENTOR_TEST_PROFILE: testInfo.outputPath("profile") },
  });
  try {
    const shelf = await app.firstWindow();
    await shelf.locator(".manager").waitFor();
    const configure = (settings: Record<string, string>) => shelf.evaluate((fields) => {
      localStorage.readerConfig = JSON.stringify({ ...JSON.parse(localStorage.readerConfig), ...fields });
    }, settings);
    await configure({ lang: "en", appSkin: "light", backgroundColor: "rgba(28,29,33,1)",
      textColor: "rgba(178,180,186,1)", themeColor: "#008F91" });
    await shelf.reload();
    await expect(shelf.locator(".manager")).toHaveCSS("background-color", "rgb(28, 29, 33)");
    await expect(shelf.locator(".manager")).toHaveCSS("--brand", "rgb(0, 143, 145)");

    await shelf.evaluate(async () => {
      const api = window.electronAPI;
      const storagePath = api.sendSync("storage-location");
      const dir = api.path.join(storagePath, "book");
      api.fs.mkdirSync(dir, { recursive: true });
      for (const key of ["101", "102"]) {
        const data = { key, name: "Example " + key, author: "Tester", description: "", md5: key,
          cover: "", format: "TXT", publisher: "", size: 512, page: 1, path: "", charset: "utf-8",
          published: "", modified: "", identifier: "", language: "en", subject: "", rights: "", isbn: "", layout: "" };
        await api.invoke("database-command", { storagePath, dbName: "books", statement: "saveStatement",
          statementType: "string", executeType: "run", data });
        api.fs.writeFileSync(api.path.join(dir, key + ".txt"), new TextEncoder().encode("Chapter 1\nAn example paragraph. ".repeat(24)));
      }
      localStorage.seperateStyleBooks = '["102"]';
      localStorage.seperateStyleConfig = '{"102":{"backgroundColor":"#d3e8d4","textColor":"#283e2c"}}';
    });
    const open = async (key: string, inTab = false) => {
      const url = shelf.url().split("#")[0] + "#/txt/" + key + "?title=Example&file=" + key;
      const page = inTab ? shelf.context().waitForEvent("page") : app.waitForEvent("window");
      await shelf.evaluate(({ url, inTab }) =>
        window.electronAPI.invoke(inTab ? "new-tab" : "open-book", { url }), { url, inTab });
      const reader = await page;
      await expect(reader.locator(".reader-toolbar-bookmark")).toBeAttached();
      return reader;
    };

    const first = await open("101");
    await expect(first.locator("html")).toHaveAttribute("data-theme", "dark");
    const paragraph = first.frameLocator("#kookit-iframe").locator("p").first();
    await expect(paragraph).toHaveCSS("color", "rgb(178, 180, 186)");
    await first.mouse.move(30, 24);
    await first.getByRole("button", { name: "More" }).hover();
    await first.getByRole("button", { name: "Light mode" }).click();
    await expect(shelf.locator(".manager")).toHaveCSS("background-color", "rgb(255, 255, 255)");
    await expect(paragraph).toHaveCSS("color", "rgb(31, 33, 38)");

    // The second book has its own paper; neither window should inherit its color.
    const second = await open("102");
    await expect(second.locator("html")).toHaveCSS("--shelf-bg", "#d3e8d4");
    await expect(shelf.locator(".manager")).toHaveCSS("background-color", "rgb(255, 255, 255)");
    await configure({ isOpenInMain: "yes", backgroundColor: "#f6efde" });
    await expect(first.locator("html")).toHaveCSS("--shelf-bg", "#f6efde");
    await expect(second.locator("html")).toHaveCSS("--shelf-bg", "#d3e8d4");

    await first.bringToFront();
    await first.mouse.move(400, 300);
    await expect(first.locator(".reader-hover-controls")).toHaveCSS("opacity", "0");
    await expect(first.locator(".reader-side-rail")).toHaveCSS("opacity", "0");
    await first.mouse.move(30, 24);
    await expect(first.locator(".reader-hover-controls")).toHaveCSS("opacity", "1");
    // A DOM click bypasses macOS drag hit-testing. No native drag rectangle
    // may overlap even part of a window button.
    expect(await first.locator(".reader-window-control").evaluateAll(buttons => {
      const drag = [...document.querySelectorAll("*")].filter(el =>
        getComputedStyle(el).getPropertyValue("app-region") === "drag" &&
        getComputedStyle(el).visibility !== "hidden").map(el => el.getBoundingClientRect());
      return drag.length > 0 && buttons.every(button => {
        const r = button.getBoundingClientRect();
        return drag.every(d => d.right <= r.left || d.left >= r.right || d.bottom <= r.top || d.top >= r.bottom);
      });
    })).toBe(true);
    await Promise.all([first.waitForEvent("close"), first.getByRole("button", { name: "Close", exact: true }).click()]);
    const secondWindow = await app.browserWindow(second);
    await second.mouse.move(30, 24);
    await second.getByRole("button", { name: "More" }).hover();
    await second.locator(".reader-more-menu").getByRole("button", { name: "Full screen", exact: true }).click();
    await expect.poll(() => secondWindow.evaluate(win => win.isFullScreen())).toBe(true);
    await expect(second.getByRole("button", { name: "Minimize" })).toBeHidden();
    await second.mouse.move(30, 24);
    await second.getByRole("button", { name: "More" }).hover();
    await second.locator(".reader-more-menu").getByRole("button", { name: "Exit full screen", exact: true }).click();
    await expect.poll(() => secondWindow.evaluate(win => win.isFullScreen())).toBe(false);
    await second.getByRole("button", { name: "More" }).press("Enter");
    await Promise.all([second.waitForEvent("close"), second.getByRole("button", { name: "Exit", exact: true }).click()]);

    const tab = await open("101", true);
    await configure({ isOpenInMain: "no" });
    await tab.mouse.move(400, 300);
    await expect(tab.locator(".viewer")).not.toHaveClass(/quick-buttons-shown/);
    await expect(tab.locator(".reader-exit-button")).toHaveCSS("opacity", "0");
    await tab.mouse.move(30, 24);
    await expect(tab.locator(".reader-exit-button")).toHaveCSS("opacity", "1");
    await Promise.all([tab.waitForEvent("close"), tab.getByRole("button", { name: "Exit", exact: true }).click()]);
    await expect(shelf.locator(".manager")).toBeVisible();
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);

    // Simulate an early native close, before the reader can acknowledge a flush.
    const loading = app.waitForEvent("window");
    await shelf.evaluate(() => window.electronAPI.invoke("open-book", { url: "about:blank" }));
    const blank = await loading;
    await Promise.all([
      blank.waitForEvent("close", { timeout: 6500 }),
      (await app.browserWindow(blank)).evaluate(win => win.close()),
    ]);
    await expect(shelf.locator(".manager")).toBeVisible();
  } finally {
    await app.close();
  }
});
