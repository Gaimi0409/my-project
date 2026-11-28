const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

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
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, JSON.stringify(store, null, 2), "utf8");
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

async function readQuoteContext(sessionKey, ttlMs = DEFAULT_TTL_MS) {
  if (!sessionKey) return {};
  const store = await readStore();
  for (const key of contextKeys(sessionKey)) {
    const record = store[key];
    if (isFresh(record, ttlMs)) return record;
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

module.exports = {
  readQuoteContext,
  saveQuoteContext,
};
