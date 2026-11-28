const fs = require("node:fs");
const path = require("node:path");

const PROJECT_ROOT = path.resolve(__dirname, "..");
const DEFAULT_DATA_ROOT = "D:\\Codex";

function loadDotEnv(filePath) {
  if (!fs.existsSync(filePath)) return;
  const text = fs.readFileSync(filePath, "utf8");
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const match = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(trimmed);
    if (!match) continue;
    const key = match[1];
    if (process.env[key] !== undefined) continue;
    let value = match[2].trim();
    if (
      (value.startsWith("\"") && value.endsWith("\""))
      || (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    process.env[key] = value;
  }
}

function loadJsonConfig(filePath) {
  try {
    if (!fs.existsSync(filePath)) return {};
    return JSON.parse(fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, ""));
  } catch (error) {
    throw new Error(`配置文件格式不正确：${path.basename(filePath)}。${error.message}`);
  }
}

loadDotEnv(path.join(PROJECT_ROOT, ".env"));

const CONFIG_PATH = process.env.QUOTE_CONFIG_PATH || path.join(PROJECT_ROOT, "config.local.json");
const localConfig = loadJsonConfig(CONFIG_PATH);

function configuredPath(envKey, jsonKey, fallback) {
  return path.resolve(process.env[envKey] || localConfig[jsonKey] || fallback);
}

const DATA_ROOT = configuredPath("QUOTE_DATA_ROOT", "dataRoot", DEFAULT_DATA_ROOT);
const SOURCE_ROOT = configuredPath("QUOTE_SOURCE_ROOT", "sourceRoot", path.join(DATA_ROOT, "客户报价"));
const OUTPUT_ROOT = configuredPath("QUOTE_OUTPUT_ROOT", "outputRoot", path.join(DATA_ROOT, "客户报价输出"));
const INTERNAL_PRICE_ROOT = configuredPath(
  "QUOTE_INTERNAL_PRICE_ROOT",
  "internalPriceRoot",
  path.join(DATA_ROOT, "内部价格（不外发）"),
);

function resolveInside(root, target) {
  const rootPath = path.resolve(root);
  const targetPath = path.resolve(target);
  const relative = path.relative(rootPath, targetPath);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error("文件路径超出允许目录，请重新选择文件。");
  }
  return targetPath;
}

function assertDirectory(directory, label) {
  if (!fs.existsSync(directory)) {
    throw new Error(`${label}目录不存在。请确认数据包已解压到 D:\\Codex，或在 config.local.json 里填写正确路径。`);
  }
  if (!fs.statSync(directory).isDirectory()) {
    throw new Error(`${label}路径不是文件夹，请检查 config.local.json。`);
  }
}

function configSummary() {
  return {
    projectRoot: PROJECT_ROOT,
    configPath: CONFIG_PATH,
    dataRoot: DATA_ROOT,
    sourceRoot: SOURCE_ROOT,
    outputRoot: OUTPUT_ROOT,
    internalPriceRoot: INTERNAL_PRICE_ROOT,
  };
}

module.exports = {
  CONFIG_PATH,
  DATA_ROOT,
  INTERNAL_PRICE_ROOT,
  PROJECT_ROOT,
  SOURCE_ROOT,
  OUTPUT_ROOT,
  assertDirectory,
  configSummary,
  resolveInside,
};
