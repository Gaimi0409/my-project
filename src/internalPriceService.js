const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const JSZip = require("jszip");
const { INTERNAL_PRICE_ROOT, assertDirectory, resolveInside } = require("./config");
const {
  columnNumberToName,
  compactHeader,
  decodeXml,
  normalizeWorksheetTarget,
  parseAttributes,
  parseRelationships,
  parseWorkbookSheets,
  splitCellRef,
} = require("./xlsxCommon");

const XLSX_EXTENSION = ".xlsx";
const DISK_CACHE_VERSION = 3;
const cache = new Map();
let rowsCache = null;

function diskCachePath() {
  return process.env.INTERNAL_PRICE_CACHE_PATH || path.join(os.homedir(), ".cc-connect", "internal-price-cache.json");
}

async function walkXlsxFiles(directory) {
  let entries = [];
  try {
    entries = await fs.readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }

  const files = [];
  for (const entry of entries) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...await walkXlsxFiles(fullPath));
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

async function readSharedStrings(zip) {
  const file = zip.file("xl/sharedStrings.xml");
  if (!file) return [];
  const xml = await file.async("string");
  const strings = [];
  for (const match of xml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)) {
    strings.push(decodeXml([...match[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((part) => part[1]).join("")));
  }
  return strings;
}

function getCellText(cellXml, sharedStrings) {
  const attributes = parseAttributes(cellXml.match(/^<c\b([^>]*)/i)?.[1] || "");
  const valueMatch = cellXml.match(/<v>([\s\S]*?)<\/v>/);
  const inlineMatch = cellXml.match(/<is>[\s\S]*?<t[^>]*>([\s\S]*?)<\/t>[\s\S]*?<\/is>/);

  if (attributes.t === "s" && valueMatch) return sharedStrings[Number(valueMatch[1])] || "";
  if (attributes.t === "inlineStr" && inlineMatch) return decodeXml(inlineMatch[1]);
  if (attributes.t === "str" && valueMatch) return decodeXml(valueMatch[1]);
  return valueMatch ? decodeXml(valueMatch[1]) : "";
}

function parseRows(sheetXml, sharedStrings) {
  const rows = [];
  for (const rowMatch of sheetXml.matchAll(/<row\b[^>]*\/>|<row\b[^>]*>[\s\S]*?<\/row>/g)) {
    const rowXml = rowMatch[0];
    const rowAttributes = parseAttributes(rowXml.match(/^<row\b([^>]*)/i)?.[1] || "");
    const rowNumber = Number(rowAttributes.r);
    if (!Number.isFinite(rowNumber)) continue;

    const values = new Map();
    for (const cellMatch of rowXml.matchAll(/<c\b[^>]*\/>|<c\b[^>]*>[\s\S]*?<\/c>/g)) {
      const ref = cellMatch[0].match(/\sr="([A-Z]+\d+)"/i)?.[1];
      const parsed = splitCellRef(ref);
      if (!parsed) continue;
      values.set(parsed.columnNumber, getCellText(cellMatch[0], sharedStrings).trim());
    }
    rows.push({ rowNumber, values });
  }
  return rows;
}

function findColumn(headers, predicate) {
  for (const [columnNumber, header] of headers) {
    if (predicate(header)) return columnNumber;
  }
  return null;
}

function findHeader(rows) {
  for (const row of rows) {
    const headers = new Map();
    for (const [columnNumber, value] of row.values) {
      headers.set(columnNumber, compactHeader(value));
    }

    const searchColumn = findColumn(headers, (header) => header === "搜索列");
    const bottomColumn = findColumn(headers, (header) => header.includes("底价"));
    const costColumn = findColumn(headers, (header) => (
      header.includes("成本")
      || header.includes("人民币价格")
      || header.includes("RMB/个")
    ));

    if (!searchColumn || !bottomColumn || !costColumn) continue;

    return {
      rowNumber: row.rowNumber,
      searchColumn,
      bottomColumn,
      costColumn,
      itemNoColumn: findColumn(headers, (header) => /货号|ItemNo/i.test(header)),
      skuColumn: findColumn(headers, (header) => /SKU|名称|规格|ItemName/i.test(header)),
      codeColumn: findColumn(headers, (header) => /编码|code/i.test(header)),
      colorColumn: findColumn(headers, (header) => /颜色|Color/i.test(header)),
      raisedPriceColumn: findColumn(headers, (header) => /涨价|上调|4月1号|4\.1/i.test(header)),
    };
  }
  return null;
}

function inferWarehouse(filePath) {
  const relativePath = path.relative(INTERNAL_PRICE_ROOT, filePath);
  const segments = relativePath.split(path.sep).filter(Boolean);
  const source = segments.length > 1 ? segments[0] : path.basename(filePath, path.extname(filePath));
  const match = source.match(/([^\\/\s（(]*仓)/);
  return match?.[1] || source;
}

function normalizeForSearch(value) {
  return String(value || "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/&[a-z]+;/g, " ")
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, "")
    .trim();
}

function numericParts(value) {
  return String(value || "").match(/[a-z]*\d+(?:-\d+)?[a-z]*/gi) || [];
}

function parseNumber(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  const text = String(value || "").normalize("NFKC").replace(/,/g, "").trim();
  if (!text) return null;
  const numeric = Number(text);
  return Number.isFinite(numeric) ? numeric : null;
}

function roundPrice(value) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function formatNumber(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return "";
  const rounded = roundPrice(numeric);
  return Number.isInteger(rounded) ? String(rounded) : String(rounded).replace(/\.?0+$/, "");
}

function formatPriceRange(values) {
  const sorted = values.filter(Number.isFinite).map(roundPrice).sort((a, b) => a - b);
  if (sorted.length === 0) return "";
  if (sorted.length === 1 || sorted[0] === sorted[sorted.length - 1]) return formatNumber(sorted[0]);
  return `${formatNumber(sorted[0])}-${formatNumber(sorted[sorted.length - 1])}`;
}

function selectedRangeValue(values, options = {}) {
  const selected = parseNumber(options.bottomPriceValue);
  if (selected === null) return null;
  const numericValues = values.filter(Number.isFinite).map(roundPrice);
  if (numericValues.length === 0) return null;
  const rounded = roundPrice(selected);
  const min = Math.min(...numericValues);
  const max = Math.max(...numericValues);
  return rounded >= min && rounded <= max ? rounded : null;
}

function interpretBottomRule(rawRule, basePrice, options = {}) {
  const rule = String(rawRule || "").normalize("NFKC").trim();
  const base = Number(basePrice);
  const rebatePercent = Number(options.rebatePercent);

  if (!rule) return { text: Number.isFinite(base) ? formatNumber(base) : "", rule };

  const plainNumber = parseNumber(rule);
  if (plainNumber !== null && !/^[+-]/.test(rule)) {
    return { text: formatNumber(plainNumber), values: [plainNumber], rule };
  }

  const literalRange = rule.match(/^(\d+(?:\.\d+)?)\s*[\/~\-至到]\s*(\d+(?:\.\d+)?)$/);
  if (literalRange) {
    const values = [Number(literalRange[1]), Number(literalRange[2])];
    const selected = selectedRangeValue(values, options);
    if (selected !== null) return { text: formatNumber(selected), values: [selected], rangeValues: values, rule };
    return { text: formatPriceRange(values), values, rule };
  }

  if (!Number.isFinite(base)) return { text: "", rule };

  if (/标价即底价|成本即底价|同成本|按成本/.test(rule)) {
    return { text: formatNumber(base), values: [base], rule };
  }

  const signedOffset = rule.match(/^([+-])\s*(\d+(?:\.\d+)?)$/);
  if (signedOffset) {
    const offset = Number(signedOffset[2]) * (signedOffset[1] === "-" ? -1 : 1);
    const value = base + offset;
    return { text: formatNumber(value), values: [value], rule };
  }

  const minusOffset = rule.match(/(?:减|少|优惠|便宜|低|降)\s*(\d+(?:\.\d+)?)/)
    || rule.match(/(\d+(?:\.\d+)?)\s*(?:元|块)?\s*(?:便宜|优惠|少|减|低|降)/);
  if (minusOffset) {
    const value = base - Number(minusOffset[1]);
    return { text: formatNumber(value), values: [value], rule };
  }

  const rebate = rule.match(/返点\s*(\d+(?:\.\d+)?)\s*%?(?:\s*[\/~\-至到]\s*(\d+(?:\.\d+)?)\s*%?)?/);
  if (rebate) {
    if (Number.isFinite(rebatePercent)) {
      const value = base * (1 - rebatePercent / 100);
      return { text: formatNumber(value), values: [value], rule };
    }
    const points = [Number(rebate[1])];
    if (rebate[2] !== undefined) points.push(Number(rebate[2]));
    const values = points.map((point) => base * (1 - point / 100));
    const selected = selectedRangeValue(values, options);
    if (selected !== null) return { text: formatNumber(selected), values: [selected], rangeValues: values, rule };
    return { text: formatPriceRange(values), values, rule };
  }

  const fold = rule.match(/^(\d+(?:\.\d+)?)\s*折$/);
  if (fold) {
    const number = Number(fold[1]);
    const rate = number <= 10 ? number / 10 : number / 100;
    const value = base * rate;
    return { text: formatNumber(value), values: [value], rule };
  }

  return { text: "", rule };
}

function rowValue(row, columnNumber) {
  return columnNumber ? row.values.get(columnNumber) || "" : "";
}

function scoreInternalMatch(row, query) {
  const normalizedQuery = normalizeForSearch(query);
  if (!normalizedQuery) return 0;

  const fields = [
    row.searchText,
    row.groupSearchText,
    row.itemNo,
    row.sku,
    row.code,
    row.color,
    row.sheetName,
  ].filter(Boolean);
  const normalizedFields = fields.map(normalizeForSearch).filter(Boolean);
  const combined = normalizedFields.join("");

  let score = 0;
  for (const field of normalizedFields) {
    if (field === normalizedQuery) score = Math.max(score, 1200 + normalizedQuery.length);
    else if (field.startsWith(normalizedQuery)) score = Math.max(score, 900 + normalizedQuery.length);
    else if (field.includes(normalizedQuery)) score = Math.max(score, 650 + normalizedQuery.length);
  }

  if (combined.includes(normalizedQuery)) score = Math.max(score, 450 + normalizedQuery.length);

  const queryParts = numericParts(normalizedQuery);
  for (const part of queryParts) {
    const normalizedPart = normalizeForSearch(part);
    if (normalizedPart.length < 2) continue;
    for (const field of normalizedFields) {
      if (field === normalizedPart) score = Math.max(score, 700 + normalizedPart.length);
      else if (field.startsWith(normalizedPart)) score = Math.max(score, 560 + normalizedPart.length);
      else if (field.includes(normalizedPart)) score = Math.max(score, 420 + normalizedPart.length);
    }
  }

  return score;
}

function buildInternalRows(filePath, sheet, rows, header) {
  const warehouse = inferWarehouse(filePath);
  const relativePath = path.relative(INTERNAL_PRICE_ROOT, filePath);
  const items = [];
  let currentGroupSearch = "";

  for (const row of rows) {
    if (row.rowNumber <= header.rowNumber) continue;

    const searchText = rowValue(row, header.searchColumn);
    if (searchText) currentGroupSearch = searchText;

    const cost = parseNumber(rowValue(row, header.costColumn));
    const bottomRule = rowValue(row, header.bottomColumn);
    const itemNo = rowValue(row, header.itemNoColumn);
    const sku = rowValue(row, header.skuColumn);
    const code = rowValue(row, header.codeColumn);
    const color = rowValue(row, header.colorColumn);
    const raisedPrice = parseNumber(rowValue(row, header.raisedPriceColumn));

    if (!searchText && !currentGroupSearch && !itemNo && !sku && !code) continue;
    if (!bottomRule && cost === null) continue;

    const bottom = interpretBottomRule(bottomRule, cost);
    items.push({
      warehouse,
      sheetName: sheet.name,
      filePath,
      relativePath,
      rowNumber: row.rowNumber,
      cell: `${columnNumberToName(header.bottomColumn)}${row.rowNumber}`,
      searchText,
      groupSearchText: currentGroupSearch,
      itemNo,
      sku,
      code,
      color,
      cost,
      costText: cost === null ? rowValue(row, header.costColumn) : formatNumber(cost),
      raisedPrice,
      raisedPriceText: raisedPrice === null ? rowValue(row, header.raisedPriceColumn) : formatNumber(raisedPrice),
      bottomRule,
      bottomText: bottom.text,
      bottomValues: bottom.values,
      bottomRangeValues: bottom.rangeValues,
    });
  }

  return items;
}

function basePriceForQuote(row, options = {}) {
  const increasePercent = Number(options.increasePercent);
  if (!Number.isFinite(increasePercent) || increasePercent === 0) return row.cost;
  if (Number.isFinite(row.raisedPrice)) return row.raisedPrice;
  if (Number.isFinite(row.cost)) return row.cost * (1 + increasePercent / 100);
  return row.cost;
}

function rowWithRebatePercent(row, rebatePercent, options = {}) {
  const numeric = Number(rebatePercent);
  if (!Number.isFinite(numeric) && parseNumber(options.bottomPriceValue) === null) return row;
  const bottom = interpretBottomRule(row.bottomRule, basePriceForQuote(row, options), {
    rebatePercent: numeric,
    bottomPriceValue: options.bottomPriceValue,
  });
  return {
    ...row,
    bottomText: bottom.text,
    bottomValues: bottom.values,
    bottomRangeValues: bottom.rangeValues,
  };
}

async function readInternalWorkbook(filePath, options = {}) {
  const stat = await fs.stat(filePath);
  const cacheKey = `${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}`;
  const cached = cache.get(filePath);
  if (!options.refresh && cached?.cacheKey === cacheKey) return cached.items;

  const zip = await JSZip.loadAsync(await fs.readFile(filePath));
  const workbookXml = await zip.file("xl/workbook.xml").async("string");
  const relationshipsXml = await zip.file("xl/_rels/workbook.xml.rels").async("string");
  const sharedStrings = await readSharedStrings(zip);
  const relationships = parseRelationships(relationshipsXml);
  const sheets = parseWorkbookSheets(workbookXml);
  const items = [];

  for (const sheet of sheets) {
    const target = relationships.get(sheet.relationshipId);
    if (!target) continue;
    const sheetPath = normalizeWorksheetTarget(target);
    const sheetFile = zip.file(sheetPath);
    if (!sheetFile) continue;

    const sheetXml = await sheetFile.async("string");
    const rows = parseRows(sheetXml, sharedStrings);
    const header = findHeader(rows);
    if (!header) continue;
    items.push(...buildInternalRows(filePath, sheet, rows, header));
  }

  cache.set(filePath, { cacheKey, items });
  return items;
}

async function listInternalPriceFiles() {
  assertDirectory(INTERNAL_PRICE_ROOT, "内部价格");
  const root = resolveInside(INTERNAL_PRICE_ROOT, INTERNAL_PRICE_ROOT);
  const files = await walkXlsxFiles(root);
  return files.sort((a, b) => a.localeCompare(b, "zh-Hans-CN"));
}

async function listInternalPriceFileStats() {
  const files = await listInternalPriceFiles();
  return Promise.all(files.map(async (fullPath) => {
    const stat = await fs.stat(fullPath);
    return {
      fullPath,
      mtimeMs: stat.mtimeMs,
      ctimeMs: stat.ctimeMs,
      size: stat.size,
    };
  }));
}

function sameFileStats(left = [], right = []) {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index].fullPath !== right[index].fullPath) return false;
    if (left[index].mtimeMs !== right[index].mtimeMs) return false;
    if (left[index].ctimeMs !== right[index].ctimeMs) return false;
    if (left[index].size !== right[index].size) return false;
  }
  return true;
}

async function readRowsDiskCache(fileStats) {
  try {
    const payload = JSON.parse(await fs.readFile(diskCachePath(), "utf8"));
    if (payload.version !== DISK_CACHE_VERSION) return null;
    if (payload.root !== INTERNAL_PRICE_ROOT) return null;
    if (!sameFileStats(payload.files, fileStats)) return null;
    return Array.isArray(payload.rows) ? payload.rows : null;
  } catch {
    return null;
  }
}

async function writeRowsDiskCache(fileStats, rows) {
  const filePath = diskCachePath();
  const temporaryPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(temporaryPath, JSON.stringify({
      version: DISK_CACHE_VERSION,
      root: INTERNAL_PRICE_ROOT,
      files: fileStats,
      rows,
      updatedAt: new Date().toISOString(),
    }), "utf8");
    await fs.rename(temporaryPath, filePath);
  } catch {
    // Cache writes are best-effort; quote replies should not fail because of them.
    await fs.unlink(temporaryPath).catch(() => {});
  }
}

async function listInternalPriceRows(options = {}) {
  const fileStats = await listInternalPriceFileStats();
  if (!options.refresh && rowsCache && sameFileStats(rowsCache.files, fileStats)) return rowsCache.rows;

  const diskRows = options.refresh ? null : await readRowsDiskCache(fileStats);
  if (diskRows) {
    rowsCache = { files: fileStats, rows: diskRows };
    return diskRows;
  }

  const currentFiles = new Set(fileStats.map((file) => file.fullPath));
  for (const filePath of cache.keys()) {
    if (!currentFiles.has(filePath)) cache.delete(filePath);
  }
  const groups = await Promise.all(fileStats.map((file) => readInternalWorkbook(file.fullPath, options)));
  const rows = groups.flat();
  rowsCache = { files: fileStats, rows };
  await writeRowsDiskCache(fileStats, rows);
  return rows;
}

async function searchInternalPrices(query, options = {}) {
  const warehouse = String(options.warehouse || "").trim();
  const limit = Number(options.limit || 80);
  const normalizedQuery = normalizeForSearch(query);
  const rows = await listInternalPriceRows();
  let matches = rows
    .filter((row) => !warehouse || row.warehouse === warehouse)
    .map((row) => ({ ...row, score: scoreInternalMatch(row, query) }))
    .filter((row) => row.score > 0)
    .sort((a, b) => (
      b.score - a.score
      || a.warehouse.localeCompare(b.warehouse, "zh-Hans-CN")
      || a.sheetName.localeCompare(b.sheetName, "zh-Hans-CN")
      || a.rowNumber - b.rowNumber
    ));

  if (/\d/.test(normalizedQuery) && matches.length > 0) {
    const top = matches[0];
    const topGroup = normalizeForSearch(top.groupSearchText || top.searchText);
    const groupScores = new Map();
    for (const match of matches) {
      const group = normalizeForSearch(match.groupSearchText || match.searchText);
      if (!group) continue;
      groupScores.set(group, Math.max(groupScores.get(group) || 0, match.score));
    }
    const tiedTopGroups = [...groupScores.values()].filter((score) => score === top.score).length;
    if (topGroup && (top.score >= 1100 || tiedTopGroups === 1)) {
      matches = matches.filter((match) => normalizeForSearch(match.groupSearchText || match.searchText) === topGroup);
    }
  }

  return {
    query: String(query || "").trim(),
    matches: matches.slice(0, limit).map((row) => rowWithRebatePercent(row, options.rebatePercent, options)),
    total: matches.length,
    limit,
  };
}

function rebateRangeFromRule(rule) {
  const match = String(rule || "").normalize("NFKC").match(/返点\s*(\d+(?:\.\d+)?)\s*%?\s*[\/~\-至到]\s*(\d+(?:\.\d+)?)\s*%?/);
  if (!match) return null;
  const min = Number(match[1]);
  const max = Number(match[2]);
  if (!Number.isFinite(min) || !Number.isFinite(max)) return null;
  return {
    min: Math.min(min, max),
    max: Math.max(min, max),
  };
}

function ambiguousRebateRange(result) {
  const ranges = [];
  for (const row of result?.matches || []) {
    const range = rebateRangeFromRule(row.bottomRule);
    if (!range) continue;
    ranges.push(range);
  }
  if (!ranges.length) return null;
  return ranges.reduce((merged, range) => ({
    min: Math.min(merged.min, range.min),
    max: Math.max(merged.max, range.max),
  }));
}

function compactSku(row) {
  const parts = [];
  if (row.itemNo) parts.push(row.itemNo);
  if (row.sku) parts.push(row.sku);
  else if (row.code) parts.push(row.code);
  if (!row.sku && row.color) parts.push(row.color);
  return parts.join(" ");
}

function formatInternalPriceReport(result, options = {}) {
  const maxRows = Number(options.maxRows || result.limit || 40);
  const query = result.query || "";
  const rows = result.matches.slice(0, maxRows);
  if (rows.length === 0) {
    return `没有在内部价格里找到“${query}”。请补充更准确的产品货号或关键词。`;
  }

  const lines = [`底价参考：${query || rows[0].groupSearchText || rows[0].searchText}（${result.total}个SKU）`];
  let currentGroup = "";

  for (const row of rows) {
    const group = `${row.warehouse} · ${row.sheetName}`;
    if (group !== currentGroup) {
      lines.push("");
      lines.push(group);
      currentGroup = group;
    }

    const skuText = compactSku(row) || row.groupSearchText || row.searchText || `第${row.rowNumber}行`;
    const bottomText = row.bottomText || row.bottomRule || "未填写";
    const ruleText = row.bottomRule && row.bottomRule !== bottomText ? `（${row.bottomRule}）` : "";
    lines.push(`- ${skuText}｜底价${bottomText}${ruleText}｜成本${row.costText || "-"}`);
  }

  if (result.total > rows.length) {
    lines.push("");
    lines.push(`还有 ${result.total - rows.length} 个SKU未展示，可输入更具体的货号或关键词。`);
  }

  return lines.join("\n");
}

module.exports = {
  ambiguousRebateRange,
  formatInternalPriceReport,
  interpretBottomRule,
  listInternalPriceFiles,
  listInternalPriceRows,
  searchInternalPrices,
};
