// 由 Lucide 线性图标生成 src/assets/styles/icons.css，覆盖 icomoon 字体图标。
// 类名保持不变（.icon-xxx）；品牌图标（github/google/microsoft 等，Lucide 已不再提供）未映射，仍走 icomoon 字体。
// 用法：node scripts/generate-icons.mjs <lucide-static>/icons
import fs from "node:fs";
import path from "node:path";

const STROKE_WIDTH = "1.75";

// icomoon 类名 -> Lucide 图标名
const ICON_MAP = {
  account: "circle-user-round",
  add: "plus",
  "address-book": "book-user",
  "ai-assist": "sparkles",
  "ai-chat": "bot-message-square",
  archive: "archive",
  audio: "audio-lines",
  backup: "database-backup",
  "book-read": "book-check",
  bookmark: "bookmark",
  "bookmark-line": "bookmark",
  bookshelf: "library",
  "bookshelf-line": "library",
  browser: "globe",
  brush: "brush",
  chart: "chart-no-axes-column",
  check: "check",
  clock: "clock",
  clockwise: "rotate-cw",
  close: "x",
  cloud: "cloud-download",
  collapse: "list-collapse",
  collect: "star",
  "collection-add": "layers-plus",
  companion: "file-text-sparkles",
  "convert-text": "scan-text",
  copy: "copy",
  "copy-line": "copy",
  counterclockwise: "rotate-ccw",
  cover: "gallery-vertical-end",
  crop: "crop",
  "daily-average": "calendar-clock",
  database: "database",
  day: "sun",
  desktop: "monitor",
  detail: "info",
  dict: "book-a",
  digest: "quote",
  drag: "grip-vertical",
  dropdown: "chevron-down",
  earphone: "headphones",
  "earphone-line": "headphones",
  edit: "square-pen",
  "edit-line": "square-pen",
  email: "mail",
  english: "languages",
  "eraser-line": "eraser",
  exit: "arrow-left",
  exit1: "log-out",
  explain: "circle-question-mark",
  export: "file-down",
  eye: "eye",
  feedback: "message-square-text",
  folder: "folder",
  "folder-move": "folder-input",
  "folder-open": "folder-open",
  font: "type",
  ftp: "folder-up",
  fullscreen: "maximize",
  "fullscreen-exit": "minimize",
  "fullscreen-line": "maximize",
  grid: "layout-grid",
  heart: "heart",
  highlight: "highlighter",
  "highlight-line": "highlighter",
  home: "house",
  "home-line": "house",
  idea: "lightbulb",
  "idea-line": "lightbulb",
  image: "image",
  import: "import",
  internet: "globe",
  keyboard: "keyboard",
  "light-bulb": "lightbulb",
  list: "list",
  loading: "loader-circle",
  local: "hard-drive",
  lock: "lock",
  love: "heart",
  menu: "menu",
  message: "message-circle",
  minus: "minus",
  more: "ellipsis",
  move: "move",
  night: "moon",
  note: "notebook-pen",
  "page-width": "move-horizontal",
  palette: "palette",
  "panel-left-open": "panel-left-open",
  "panel-right-open": "panel-right-open",
  "pen-line": "pen-line",
  "pencil-ruler": "pencil-ruler",
  phone: "smartphone",
  pin: "pin",
  plugin: "puzzle",
  popup: "app-window",
  reading: "book-open",
  "reading-mode": "glasses",
  "reading-time": "hourglass",
  recent: "history",
  report: "flag",
  restore: "archive-restore",
  s3compatible: "server-cog",
  save: "save",
  scroll: "scroll-text",
  scroll1: "scroll-text",
  search: "search",
  "search-book": "book-search",
  select: "list-checks",
  selected: "circle-check",
  send: "send",
  setting: "settings",
  sftp: "folder-lock",
  share: "share-2",
  shelf: "library-big",
  sidebar: "panel-right",
  "single-page": "rectangle-vertical",
  smb: "network",
  sort: "arrow-down-wide-narrow",
  "sort-desc": "arrow-down-wide-narrow",
  speaker: "volume-2",
  stack: "layers",
  "star-line": "star",
  streak: "flame",
  success: "circle-check",
  sync: "refresh-cw",
  "text-setting": "a-large-small",
  toc: "table-of-contents",
  trans: "languages",
  translation: "languages",
  trash: "trash-2",
  "trash-line": "trash-2",
  "two-page": "book-open",
  undock: "picture-in-picture-2",
  ungroup: "ungroup",
  unlock: "lock-open",
  unpin: "pin-off",
  user: "user",
  "want-read": "book-marked",
  webdav: "cloud-cog",
  "zoom-in": "zoom-in",
  "zoom-out": "zoom-out",
};

// 品牌图标：不来自 Lucide，直接内联 SVG。伴读沿用 Mentor 标志（书本 + 星芒）
const CUSTOM_ICONS = {
  companion: `<svg xmlns='http://www.w3.org/2000/svg' width='24' height='24' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='${STROKE_WIDTH}' stroke-linecap='round' stroke-linejoin='round'><path d='M12 1.2c.55 1.6 1.1 2.2 2.8 2.8-1.7.6-2.25 1.2-2.8 2.8-.55-1.6-1.1-2.2-2.8-2.8 1.7-.6 2.25-1.2 2.8-2.8z' fill='black' stroke='none'/><g transform='translate(2.64 5.12) scale(0.78)' stroke-width='${(parseFloat(STROKE_WIDTH) / 0.78).toFixed(3)}'><path d='M12 7v14'/><path d='M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z'/></g></svg>`,
};

const iconsDir = process.argv[2];
if (!iconsDir) {
  console.error("usage: node scripts/generate-icons.mjs <lucide-static>/icons");
  process.exit(1);
}

const toDataUri = (svg) => {
  const cleaned = svg
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/\s*class="[^"]*"/, "")
    .replace(/stroke-width="[^"]*"/, `stroke-width="${STROKE_WIDTH}"`)
    .replace(/stroke="currentColor"/, 'stroke="black"')
    .replace(/\s+/g, " ")
    .replace(/> </g, "><")
    .replace(/"/g, "'")
    .trim();
  // 仅转义 data URI 中必须转义的字符，保持产物可读
  const encoded = cleaned.replace(/[%#<>]/g, (c) =>
    encodeURIComponent(c)
  );
  return `url("data:image/svg+xml,${encoded}")`;
};

const rules = Object.entries(ICON_MAP).map(([cls, name]) => {
  const svg =
    CUSTOM_ICONS[cls] ??
    fs.readFileSync(path.join(iconsDir, `${name}.svg`), "utf8");
  const uri = toDataUri(svg);
  return `.icon-${cls}:before {\n  -webkit-mask-image: ${uri};\n  mask-image: ${uri};\n}`;
});

const selectors = Object.keys(ICON_MAP)
  .map((cls) => `.icon-${cls}:before`)
  .join(",\n");

const css = `/*
 * 自动生成，请勿手改：node scripts/generate-icons.mjs <lucide-static>/icons
 * Icons from Lucide (https://lucide.dev), ISC License,
 * Copyright (c) Lucide Contributors 2022; portions (c) Cole Bemis 2013-2022 (Feather, MIT).
 */
${selectors} {
  content: "";
  display: inline-block;
  width: 1em;
  height: 1em;
  vertical-align: -0.125em;
  background-color: currentColor;
  -webkit-mask-repeat: no-repeat;
  mask-repeat: no-repeat;
  -webkit-mask-position: center;
  mask-position: center;
  -webkit-mask-size: contain;
  mask-size: contain;
}

${rules.join("\n")}
`;

const out = path.resolve("src/assets/styles/icons.css");
fs.writeFileSync(out, css);
console.log(`wrote ${Object.keys(ICON_MAP).length} icons to ${out}`);
