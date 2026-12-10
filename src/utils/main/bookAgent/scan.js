// 受限目录扫描：只接受主进程内存里的授权根，绝不接受模型给出的路径。
// 不跟随符号链接、限制深度与条目数，只返回聚合信息和少量文件名，不读文件内容。
const fs = require("fs");
const path = require("path");

const EXT_WHITELIST = new Set([
  ".epub", ".pdf", ".mobi", ".azw3", ".azw", ".txt", ".md", ".fb2",
  ".djvu", ".cbz", ".cbr", ".cb7", ".cbt", ".docx", ".doc", ".rtf",
  ".html", ".htm", ".xhtml",
]);

// 目录名黑名单：不管用户授权了什么，都不往里走
const SKIP_DIRS = new Set([
  ".git", ".ssh", ".gnupg", ".aws", ".azure", ".kube", ".docker",
  "node_modules", ".venv", "venv", "__pycache__", ".Trash", "Library",
]);

// 文件名黑名单
const SKIP_FILE = [
  /^\.env/i,
  /^id_(rsa|dsa|ecdsa|ed25519)/i,
  /\.(pem|key|p12|pfx|keystore|kdbx|gpg)$/i,
  /^(password|passwd|secret|credential|token|auth)/i,
  /^\.DS_Store$/,
];

const MAX_DEPTH = 4;
const MAX_ENTRIES = 20000;
const MAX_FILES = 1000;
const DEADLINE_MS = 8000;

const isSkippedFile = (name) => SKIP_FILE.some((re) => re.test(name));

/** realpath 后的前缀比较，防止 ../ 与符号链接逃逸 */
const isWithin = (root, target) => {
  const rel = path.relative(root, target);
  return !!rel && !rel.startsWith("..") && !path.isAbsolute(rel);
};

const assertUsableRoot = (root) => {
  if (typeof root !== "string" || !root) throw new TypeError("root required");
  const real = fs.realpathSync(root);
  const stat = fs.lstatSync(real);
  if (!stat.isDirectory()) throw new Error("not a directory");
  return real;
};

/**
 * @param {string} rootPath 已授权的绝对路径
 * @param {{depth?: number}} options
 */
const scanFolder = (rootPath, options = {}) => {
  const root = assertUsableRoot(rootPath);
  // 默认扫完整目录树；调用方可以传更小的深度
  const depth = Math.min(Math.max(options.depth ?? MAX_DEPTH, 0), MAX_DEPTH);
  const startedAt = Date.now();

  const counts = Object.create(null);
  const titles = [];
  let totalFiles = 0;
  let scanned = 0;
  let truncated = false;

  const queue = [{ dir: root, level: 0 }];

  while (queue.length) {
    if (Date.now() - startedAt > DEADLINE_MS) {
      truncated = true;
      break;
    }
    const { dir, level } = queue.shift();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      scanned += 1;
      if (scanned > MAX_ENTRIES) {
        truncated = true;
        break;
      }
      const full = path.join(dir, entry.name);
      // 不跟随符号链接：链接本身就是逃逸的常见来源
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (level >= depth) continue;
        if (SKIP_DIRS.has(entry.name) || entry.name.startsWith(".")) continue;
        if (!isWithin(root, full)) continue;
        queue.push({ dir: full, level: level + 1 });
        continue;
      }
      if (!entry.isFile()) continue;
      if (isSkippedFile(entry.name)) continue;
      const ext = path.extname(entry.name).toLowerCase();
      if (!EXT_WHITELIST.has(ext)) continue;
      totalFiles += 1;
      const extName = ext.slice(1);
      counts[extName] = (counts[extName] || 0) + 1;
      // 书名全部返回：模型要靠整份本地书目判断口味，只给样本等于没读
      const title = path.basename(entry.name, path.extname(entry.name)).trim();
      if (title && !isSkippedFile(title)) titles.push(title);
      if (totalFiles >= MAX_FILES) {
        truncated = true;
        break;
      }
    }
    if (truncated && totalFiles >= MAX_FILES) break;
  }

  return {
    label: path.basename(root) || root,
    totalFiles,
    extensions: counts,
    titles,
    truncated,
  };
};

module.exports = { scanFolder, assertUsableRoot };
