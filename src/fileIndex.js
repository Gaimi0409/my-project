const fs = require("node:fs/promises");
const path = require("node:path");
const { SOURCE_ROOT, assertDirectory, resolveInside } = require("./config");

const XLSX_EXTENSION = ".xlsx";
const FILE_INDEX_TTL_MS = Number(process.env.QUOTE_FILE_INDEX_TTL_MS || 2000);

let quoteFileCache = null;

function isFresh(cache) {
  return cache && Date.now() - cache.createdAt <= FILE_INDEX_TTL_MS;
}

async function walkFiles(directory) {
  const entries = await fs.readdir(directory, { withFileTypes: true });
  const files = [];

  for (const entry of entries) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...await walkFiles(fullPath));
    } else if (
      entry.isFile()
      && path.extname(entry.name).toLowerCase() === XLSX_EXTENSION
      && !entry.name.startsWith("~$")
    ) {
      files.push(fullPath);
    }
  }

  return files;
}

function firstPathSegment(relativePath) {
  return relativePath.split(path.sep)[0] || "";
}

const SEARCH_NOISE_WORDS = [
  "报价表",
  "价格表",
  "代发价格表",
  "报价文件",
  "报价单",
  "报价excel",
  "报价",
  "价格",
  "表格",
  "excel",
  "xlsx",
  "文件",
  "底价",
  "最低价",
  "成本价",
  "内部价",
  "扶持价",
  "支持价",
  "客户名称",
  "客户名",
  "客户",
  "产品名称",
  "产品名",
  "产品",
  "帮我",
  "给我",
  "发我",
  "发一下",
  "我要",
  "查询",
  "查",
  "多少",
  "多少钱",
  "什么价",
  "啥价",
];

function normalizeSearchText(value) {
  let text = String(value || "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\.xlsx$/i, " ");
  for (const word of SEARCH_NOISE_WORDS) {
    text = text.replaceAll(word.toLowerCase(), " ");
  }
  return text
    .replace(/&[a-z]+;/g, " ")
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, "")
    .trim();
}

function longestCommonSubstring(a, b) {
  if (!a || !b) return "";
  let previous = new Array(b.length + 1).fill(0);
  let bestLength = 0;
  let bestEnd = 0;

  for (let i = 1; i <= a.length; i += 1) {
    const current = new Array(b.length + 1).fill(0);
    for (let j = 1; j <= b.length; j += 1) {
      if (a[i - 1] !== b[j - 1]) continue;
      current[j] = previous[j - 1] + 1;
      if (current[j] > bestLength) {
        bestLength = current[j];
        bestEnd = i;
      }
    }
    previous = current;
  }

  return a.slice(bestEnd - bestLength, bestEnd);
}

function orderedSubsequenceStats(query, target) {
  let queryIndex = 0;
  let firstTargetIndex = -1;
  let lastTargetIndex = -1;

  for (let targetIndex = 0; targetIndex < target.length && queryIndex < query.length; targetIndex += 1) {
    if (target[targetIndex] !== query[queryIndex]) continue;
    if (firstTargetIndex === -1) firstTargetIndex = targetIndex;
    lastTargetIndex = targetIndex;
    queryIndex += 1;
  }

  const matched = queryIndex;
  return {
    matched,
    complete: matched === query.length && query.length > 0,
    span: firstTargetIndex === -1 ? 0 : lastTargetIndex - firstTargetIndex + 1,
  };
}

function bigrams(value) {
  const chars = [...String(value || "")];
  const parts = [];
  for (let index = 0; index < chars.length - 1; index += 1) {
    parts.push(`${chars[index]}${chars[index + 1]}`);
  }
  return parts;
}

function fuzzyTextScore(query, target) {
  if (!query || !target) return 0;
  if (target === query) return 1800 + query.length * 8;
  if (target.startsWith(query)) return 1500 + query.length * 8;
  if (target.includes(query)) return 1200 + query.length * 8;

  const ordered = orderedSubsequenceStats(query, target);
  if (ordered.complete) {
    const gapPenalty = Math.max(0, ordered.span - query.length) * 4;
    return 1300 + query.length * 8 - gapPenalty;
  }

  const longest = longestCommonSubstring(query, target);
  const longestScore = longest.length >= 2 ? longest.length * 120 : 0;
  const queryBigrams = bigrams(query);
  const matchedBigrams = queryBigrams.filter((part) => target.includes(part)).length;
  const bigramScore = queryBigrams.length ? (matchedBigrams / queryBigrams.length) * 360 : 0;
  const coverageScore = query.length ? (ordered.matched / query.length) * 260 : 0;
  const score = Math.max(longestScore, bigramScore + coverageScore);
  return score >= 180 ? score : 0;
}

function scoreProductMatch(file, query) {
  const normalizedQuery = normalizeSearchText(query);
  if (!normalizedQuery) return 0;

  const normalizedName = normalizeSearchText(file.name);
  const normalizedPath = normalizeSearchText(file.relativePath || "");
  let score = fuzzyTextScore(normalizedQuery, normalizedName);
  const pathScore = fuzzyTextScore(normalizedQuery, normalizedPath);
  if (pathScore > 0) {
    const pathWeight = normalizedPath.includes(normalizedQuery) ? 1 : 0.35;
    score = Math.max(score, pathScore * pathWeight);
  }

  const digits = normalizedQuery.match(/[a-z]*\d+[a-z]*/gi) || [];
  let digitScore = 0;
  for (const part of digits) {
    if (!part) continue;
    if (normalizedName === part) digitScore += 1600 + part.length;
    else if (normalizedName.startsWith(part)) digitScore += 1400 + part.length;
    else if (normalizedName.includes(part)) digitScore += 1100 + part.length;
    else return 0;
  }
  return score + digitScore;
}

async function listQuoteFiles(options = {}) {
  if (!options.refresh && isFresh(quoteFileCache)) return quoteFileCache.files;

  assertDirectory(SOURCE_ROOT, "客户报价");
  const root = resolveInside(SOURCE_ROOT, SOURCE_ROOT);
  const files = await walkFiles(root);
  const indexed = files
    .map((fullPath) => {
      const relativePath = path.relative(root, fullPath);
      return {
        fullPath,
        relativePath,
        name: path.basename(fullPath),
        warehouse: firstPathSegment(relativePath),
      };
    })
    .sort((a, b) => a.relativePath.localeCompare(b.relativePath, "zh-Hans-CN"));
  quoteFileCache = {
    createdAt: Date.now(),
    files: indexed,
  };
  return indexed;
}

async function findQuoteFiles(query, warehouse = "") {
  const files = await listQuoteFiles();
  const normalizedWarehouse = String(warehouse || "").trim();
  return findQuoteFilesInList(
    files.filter((file) => !normalizedWarehouse || file.warehouse === normalizedWarehouse),
    query,
  );
}

function findQuoteFilesInList(files, query) {
  return files
    .map((file) => ({ ...file, score: scoreProductMatch(file, query) }))
    .filter((file) => file.score > 0)
    .sort((a, b) => b.score - a.score || a.relativePath.localeCompare(b.relativePath, "zh-Hans-CN"));
}

module.exports = {
  listQuoteFiles,
  findQuoteFiles,
  findQuoteFilesInList,
  normalizeSearchText,
  scoreProductMatch,
};
