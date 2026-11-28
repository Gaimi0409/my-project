const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { SOURCE_ROOT, resolveInside } = require("./config");

const DEFAULT_TTL_MS = 2 * 60 * 60 * 1000;

function contextPath() {
  return process.env.QUOTE_CONTEXT_PATH || path.join(os.homedir(), ".cc-connect", "quote-context.json");
}

async function readStore() {
  try {
    return JSON.parse(await fs.readFile(contextPath(), "utf8"));
  } catch {
    return {};
  }
}

async function writeStore(store) {
  const filePath = contextPath();
  const temporaryPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  try {
    await fs.writeFile(temporaryPath, JSON.stringify(store, null, 2), "utf8");
    await fs.rename(temporaryPath, filePath);
  } finally {
    await fs.unlink(temporaryPath).catch(() => {});
  }
}

function cleanProducts(products) {
  const seen = new Set();
  const cleaned = [];
  for (const value of (products || []).flat().filter(Boolean)) {
    const product = String(value).trim();
    const key = product.toLowerCase();
    if (!product || seen.has(key)) continue;
    seen.add(key);
    cleaned.push(product);
  }
  return cleaned;
}

function contextKeys(sessionKey) {
  const key = String(sessionKey || "").trim();
  if (!key) return [];

  const keys = [key];
  const parts = key.split(":");
  if (parts.length >= 3 && parts[0] === "feishu" && parts[1]) {
    keys.push(`feishu:${parts[1]}`);
  }
  return [...new Set(keys)];
}

function isFresh(record, ttlMs) {
  if (!record) return false;
  const updatedAt = Date.parse(record.updatedAt || "");
  return Number.isFinite(updatedAt) && Date.now() - updatedAt <= ttlMs;
}

async function hasMissingSourceFiles(record) {
  for (const key of ["lastSourceFiles", "fileOptions", "sourceOptions"]) {
    for (const file of Array.isArray(record?.[key]) ? record[key] : []) {
      if (!file?.fullPath) continue;
      try {
        const fullPath = resolveInside(SOURCE_ROOT, file.fullPath);
        if (!(await fs.stat(fullPath)).isFile()) return true;
      } catch {
        return true;
      }
    }
  }
  return false;
}

async function readQuoteContext(sessionKey, ttlMs = DEFAULT_TTL_MS) {
  if (!sessionKey) return {};
  const store = await readStore();
  for (const key of contextKeys(sessionKey)) {
    const record = store[key];
    if (isFresh(record, ttlMs) && !await hasMissingSourceFiles(record)) return record;
  }
  return {};
}

async function saveQuoteContext(sessionKey, patch) {
  if (!sessionKey) return;
  const products = cleanProducts(patch.products);
  if (!products.length) return;

  const store = await readStore();
  const updatedAt = new Date().toISOString();
  for (const key of contextKeys(sessionKey)) {
    const existing = store[key] || {};
    store[key] = {
      ...existing,
      ...patch,
      products,
      product: products[0],
      updatedAt,
    };
  }

  const entries = Object.entries(store)
    .sort((a, b) => String(b[1].updatedAt || "").localeCompare(String(a[1].updatedAt || "")))
    .slice(0, 200);
  await writeStore(Object.fromEntries(entries));
}

async function pruneQuoteContexts(ttlMs = DEFAULT_TTL_MS) {
  const filePath = contextPath();
  let original;
  try {
    original = await fs.readFile(filePath, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return { removed: 0, kept: 0 };
    throw error;
  }
  const store = JSON.parse(original.replace(/^\uFEFF/, ""));
  if (!store || typeof store !== "object" || Array.isArray(store)) {
    throw new Error("会话缓存格式不正确，已保留原文件。");
  }
  const kept = {};
  let removed = 0;
  for (const [key, record] of Object.entries(store)) {
    if (!isFresh(record, ttlMs) || await hasMissingSourceFiles(record)) removed += 1;
    else kept[key] = record;
  }
  if (!removed) return { removed: 0, kept: Object.keys(kept).length };
  if (await fs.readFile(filePath, "utf8") !== original) {
    throw new Error("会话缓存正在使用，未修改，请稍后重试。");
  }
  const backupPath = `${filePath}.bak-${new Date().toISOString().replace(/[:.]/g, "-")}-${randomUUID()}`;
  await fs.writeFile(backupPath, original, { encoding: "utf8", flag: "wx" });
  await writeStore(kept);
  return { removed, kept: Object.keys(kept).length, backupPath };
}

module.exports = {
  pruneQuoteContexts,
  readQuoteContext,
  saveQuoteContext,
};
