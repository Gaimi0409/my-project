const fs = require("node:fs/promises");
const path = require("node:path");
const { PROJECT_ROOT } = require("./config");

const SETTINGS_PATH = path.join(PROJECT_ROOT, "output", "operator-settings.json");

function normalizeClientAddress(value) {
  return String(value || "")
    .replace(/^::ffff:/, "")
    .replace(/^::1$/, "127.0.0.1")
    .trim();
}

function clientKeyFromRequest(req) {
  const forwarded = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  return normalizeClientAddress(forwarded || req.socket?.remoteAddress || req.ip || "");
}

function cleanOperatorName(value) {
  return String(value || "").trim().replace(/\s+/g, " ").slice(0, 80);
}

async function readStore() {
  try {
    return JSON.parse(await fs.readFile(SETTINGS_PATH, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return {};
    return {};
  }
}

async function writeStore(store) {
  await fs.mkdir(path.dirname(SETTINGS_PATH), { recursive: true });
  await fs.writeFile(SETTINGS_PATH, JSON.stringify(store, null, 2), "utf8");
}

async function getOperatorNameForRequest(req) {
  const clientKey = clientKeyFromRequest(req);
  if (!clientKey) return "";
  const store = await readStore();
  return cleanOperatorName(store[clientKey]?.operatorName);
}

async function saveOperatorNameForRequest(req, operatorName) {
  const clientKey = clientKeyFromRequest(req);
  const cleanName = cleanOperatorName(operatorName);
  if (!clientKey || !cleanName) return "";

  const store = await readStore();
  store[clientKey] = {
    operatorName: cleanName,
    updatedAt: new Date().toISOString(),
  };
  await writeStore(store);
  return cleanName;
}

module.exports = {
  cleanOperatorName,
  clientKeyFromRequest,
  getOperatorNameForRequest,
  saveOperatorNameForRequest,
};
