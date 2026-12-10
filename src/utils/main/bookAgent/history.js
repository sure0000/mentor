// 浏览器历史：只输出域名与访问次数，不返回 URL 路径与搜索词。
// 各浏览器独占数据库文件，统一复制到临时目录再以只读方式打开，查完即删。
const fs = require("fs");
const os = require("os");
const path = require("path");

const DAY_MS = 24 * 60 * 60 * 1000;
// WebKit/Chromium 时间戳：1601-01-01 起算的微秒
const WEBKIT_EPOCH_OFFSET_MS = 11644473600000;

const home = () => os.homedir();

const chromiumRoots = () => {
  switch (process.platform) {
    case "darwin":
      return {
        base: path.join(home(), "Library", "Application Support"),
        profiles: ["Default", "Profile 1", "Profile 2", "Profile 3"],
      };
    case "win32":
      return {
        base: process.env.LOCALAPPDATA || path.join(home(), "AppData", "Local"),
        profiles: ["Default", "Profile 1", "Profile 2"],
      };
    default:
      return {
        base: process.env.XDG_CONFIG_HOME || path.join(home(), ".config"),
        profiles: ["Default", "Profile 1"],
      };
  }
};

const CANDIDATES = () => {
  const { base, profiles } = chromiumRoots();
  const list = [];
  const browsers = [
    ["Chrome", path.join("Google", "Chrome")],
    ["Edge", path.join("Microsoft Edge")],
    ["Brave", path.join("BraveSoftware", "Brave-Browser")],
    ["Chromium", path.join("Chromium")],
    ["Arc", path.join("Arc", "User Data")],
  ];
  for (const [name, rel] of browsers) {
    for (const profile of profiles) {
      list.push({
        name,
        kind: "chromium",
        file: path.join(base, rel, profile, "History"),
      });
    }
  }
  if (process.platform === "darwin") {
    list.push({
      name: "Safari",
      kind: "safari",
      file: path.join(home(), "Library", "Safari", "History.db"),
    });
  }
  return list;
};

const firefoxCandidates = () => {
  const roots =
    process.platform === "darwin"
      ? [path.join(home(), "Library", "Application Support", "Firefox", "Profiles")]
      : process.platform === "win32"
        ? [path.join(process.env.APPDATA || "", "Mozilla", "Firefox", "Profiles")]
        : [path.join(home(), ".mozilla", "firefox")];
  const out = [];
  for (const root of roots) {
    try {
      for (const entry of fs.readdirSync(root)) {
        out.push({
          name: "Firefox",
          kind: "firefox",
          file: path.join(root, entry, "places.sqlite"),
        });
      }
    } catch {
      // 没装或没权限，跳过
    }
  }
  return out;
};

const domainOf = (url) => {
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
    if (!host || host === "localhost" || /^\d+\.\d+\.\d+\.\d+$/.test(host)) return "";
    return host;
  } catch {
    return "";
  }
};

const copyDatabase = (source) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mentor-history-"));
  const target = path.join(tmp, "history.db");
  fs.copyFileSync(source, target);
  for (const suffix of ["-wal", "-shm"]) {
    const side = source + suffix;
    if (fs.existsSync(side)) {
      try {
        fs.copyFileSync(side, target + suffix);
      } catch {
        // sidecar 复制失败不影响主库读取
      }
    }
  }
  return { dir: tmp, file: target };
};

const rowsToDomains = (rows, days) => {
  const since = Date.now() - days * DAY_MS;
  const counts = new Map();
  for (const row of rows) {
    if (!row || !row.url) continue;
    if (row.time && row.time < since) continue;
    const domain = domainOf(row.url);
    if (!domain) continue;
    const visits = Number(row.visits) > 0 ? Number(row.visits) : 1;
    counts.set(domain, (counts.get(domain) || 0) + visits);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([domain, visits]) => ({ domain, visits }));
};

const readFrom = (dbPath, kind, days) => {
  const Database = require("better-sqlite3");
  const { dir, file } = copyDatabase(dbPath);
  try {
    const db = new Database(file, { readonly: true, fileMustExist: true });
    try {
      if (kind === "chrome" || kind === "chromium") {
        const cutoff = (Date.now() + WEBKIT_EPOCH_OFFSET_MS) * 1000;
        const rows = db
          .prepare(
            "SELECT url, visit_count AS visits, last_visit_time AS time FROM urls WHERE last_visit_time > ? ORDER BY last_visit_time DESC LIMIT 5000"
          )
          .all(cutoff - days * DAY_MS * 1000);
        return rowsToDomains(
          rows.map((r) => ({
            url: r.url,
            visits: r.visits,
            time: r.time ? Math.round(r.time / 1000 - WEBKIT_EPOCH_OFFSET_MS) : 0,
          })),
          days
        );
      }
      if (kind === "firefox") {
        const cutoff = (Date.now() - days * DAY_MS) * 1000;
        const rows = db
          .prepare(
            "SELECT url, visit_count AS visits, last_visit_date AS time FROM moz_places WHERE last_visit_date > ? ORDER BY last_visit_date DESC LIMIT 5000"
          )
          .all(cutoff);
        return rowsToDomains(
          rows.map((r) => ({
            url: r.url,
            visits: r.visits,
            time: r.time ? Math.round(r.time / 1000) : 0,
          })),
          days
        );
      }
      // safari：history_items 没有可靠的时间列，按整体访问次数排序
      const rows = db
        .prepare("SELECT url, visit_count AS visits FROM history_items ORDER BY visit_count DESC LIMIT 5000")
        .all();
      return rowsToDomains(rows, 3650);
    } finally {
      db.close();
    }
  } finally {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // 清理失败不影响结果
    }
  }
};

/**
 * @param {{days?: number, topN?: number}} options
 * @returns {{available: boolean, days?: number, topDomains?: {domain: string, visits: number}[], reason?: string}}
 */
const readBrowserHistory = (options = {}) => {
  const days = Math.min(Math.max(Math.round(options.days ?? 30), 1), 365);
  const topN = Math.min(Math.max(Math.round(options.topN ?? 20), 3), 50);

  let candidates = [];
  try {
    candidates = [...CANDIDATES(), ...firefoxCandidates()].filter((c) =>
      fs.existsSync(c.file)
    );
  } catch {
    candidates = [];
  }
  if (!candidates.length) return { available: false, reason: "no-browser-data" };

  const merged = new Map();
  let read = 0;
  let permissionDenied = false;

  for (const candidate of candidates) {
    try {
      const domains = readFrom(candidate.file, candidate.kind, days);
      read += 1;
      for (const item of domains) {
        merged.set(item.domain, (merged.get(item.domain) || 0) + item.visits);
      }
      if (merged.size >= 200) break;
    } catch (error) {
      if (error && (error.code === "EACCES" || error.code === "EPERM")) {
        permissionDenied = true;
      }
    }
  }

  if (!read) {
    return {
      available: false,
      reason: permissionDenied ? "permission-denied" : "unreadable",
    };
  }

  return {
    available: true,
    days,
    topDomains: [...merged.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, topN)
      .map(([domain, visits]) => ({ domain, visits })),
  };
};

module.exports = { readBrowserHistory, domainOf };
