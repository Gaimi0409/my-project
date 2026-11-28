const fs = require("node:fs/promises");
const path = require("node:path");
const { OUTPUT_ROOT, SOURCE_ROOT, resolveInside } = require("./config");
const { findQuoteFiles, listQuoteFiles } = require("./fileIndex");
const { searchInternalPrices } = require("./internalPriceService");
const { createQuotedWorkbook, inspectWorkbook } = require("./xlsxXml");
const { percentText, supportPercentFromDiscount } = require("./priceText");

function dateFolderName(date = new Date()) {
  return `${date.getMonth() + 1}月${date.getDate()}日`;
}

function sanitizeFilePart(value) {
  return String(value || "")
    .trim()
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
    .replace(/\s+/g, " ")
    .slice(0, 80) || "报价";
}

async function fileExists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function uniqueOutputPath(outputFolder, baseName) {
  const cleanBaseName = sanitizeFilePart(baseName);
  for (let index = 0; index < 1000; index += 1) {
    const suffix = index === 0 ? "" : `（${index}）`;
    const outputName = `${cleanBaseName}${suffix}.xlsx`;
    const outputPath = resolveInside(OUTPUT_ROOT, path.join(outputFolder, outputName));
    if (!await fileExists(outputPath)) return { outputName, outputPath };
  }
  throw new Error("同名报价表太多，请稍后再试或调整文件名。");
}

function parsePercent(value, fieldName) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) throw new Error(`${fieldName}必须是数字。`);
  if (numeric < 0 || numeric > 1000) throw new Error(`${fieldName}超出合理范围。`);
  return numeric / 100;
}

function customerFacingText(value) {
  return String(value || "").replace(/底价/g, "扶持价");
}

function removeZeroSupportText(value) {
  const cleaned = String(value || "")
    .replace(/[（(]\s*扶持\s*0(?:\.0+)?\s*%?\s*[）)]/g, "")
    .replace(/扶持\s*0(?:\.0+)?\s*%?/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned || "报价";
}

function defaultHeader(discountPercent, increasePercent = 10, effectiveDate = "10月15日") {
  const support = supportPercentFromDiscount(discountPercent);
  const supportText = Number.isFinite(support) && support > 0 ? `扶持${percentText(support)}%` : "";
  const increase = Number(increasePercent);
  const increaseText = Number.isFinite(increase) && increase !== 0
    ? `${effectiveDate}涨价${percentText(increase)}%`
    : "";
  if (increaseText && supportText) return `${increaseText}（${supportText}）`;
  return increaseText || supportText || "报价";
}

function bottomPriceHeader(increasePercent = 10, effectiveDate = "10月15日") {
  const increase = Number(increasePercent);
  const increaseText = Number.isFinite(increase) && increase !== 0
    ? `${effectiveDate}涨价${percentText(increase)}%`
    : "";
  return increaseText ? `${increaseText}（扶持价）` : "扶持价";
}

async function getWarehouses() {
  const entries = await fs.readdir(SOURCE_ROOT, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b, "zh-Hans-CN"));
}

async function searchProducts(query, warehouse = "") {
  return findQuoteFiles(query, warehouse);
}

async function createQuote(request) {
  const product = String(request.product || "").trim();
  const warehouse = String(request.warehouse || "").trim();
  const customerName = String(request.customerName || "").trim();
  const operatorName = String(request.operatorName || request.staffName || request.creatorName || "").trim();
  if (!product) throw new Error("请输入产品编号或关键词。");

  const increasePercent = request.increasePercent === undefined ? 10 : Number(request.increasePercent);
  const rawDiscountPercent = request.discountPercent === undefined || request.discountPercent === ""
    ? 100
    : request.discountPercent;
  const discountPercent = Number(rawDiscountPercent);
  const skipIncrease = request.skipIncrease === true || request.skipIncrease === "true" || request.skipIncrease === "1";
  const bottomPriceMode = request.bottomPriceMode === true || request.bottomPriceMode === "true" || request.bottomPriceMode === "1";
  const effectiveIncreasePercent = skipIncrease ? 0 : increasePercent;
  const effectiveDate = String(request.effectiveDate || "10月15日").trim();
  const defaultOutputHeader = bottomPriceMode
    ? bottomPriceHeader(effectiveIncreasePercent, effectiveDate)
    : defaultHeader(discountPercent, effectiveIncreasePercent, effectiveDate);
  const requestedHeader = customerFacingText(request.outputHeader || defaultOutputHeader);
  const outputHeader = removeZeroSupportText(requestedHeader);

  const increaseRate = parsePercent(effectiveIncreasePercent, "成本上涨比例");
  const discountRate = parsePercent(discountPercent, "客户折扣");
  let bottomPriceRows = [];
  if (bottomPriceMode) {
    const bottomResult = await searchInternalPrices(product, {
      warehouse,
      limit: 300,
      rebatePercent: request.rebatePercent,
      bottomPriceValue: request.bottomPriceValue,
    });
    bottomPriceRows = bottomResult.matches || [];
    if (bottomPriceRows.length === 0) throw new Error(`没有在内部底价里找到“${product}”，无法生成底价报价表。`);
  }
  const matches = await findQuoteFiles(product, warehouse);
  if (matches.length === 0) throw new Error(`没有找到包含“${product}”的报价表。`);

  const selected = request.sourcePath
    ? matches.find((file) => file.fullPath === request.sourcePath)
    : matches[0];
  if (!selected) throw new Error("选择的源文件不在匹配结果中。");

  resolveInside(SOURCE_ROOT, selected.fullPath);

  const createdAt = new Date();
  const operatorFolder = operatorName
    ? `${sanitizeFilePart(customerFacingText(operatorName))}的报价`
    : "";
  const outputFolder = operatorFolder
    ? path.join(OUTPUT_ROOT, operatorFolder, dateFolderName(createdAt))
    : path.join(OUTPUT_ROOT, dateFolderName(createdAt));
  const sourceBase = customerFacingText(path.basename(selected.name, path.extname(selected.name)));
  const customerPrefix = customerName ? `【${sanitizeFilePart(customerFacingText(customerName))}】` : "";
  const outputBaseName = `${customerPrefix}${sanitizeFilePart(sourceBase)}_${sanitizeFilePart(outputHeader)}`;
  const { outputName, outputPath } = await uniqueOutputPath(outputFolder, outputBaseName);

  const result = await createQuotedWorkbook({
    sourcePath: selected.fullPath,
    outputPath,
    outputHeader,
    customerName,
    increaseRate,
    discountRate,
    bottomPriceRows,
    bottomPriceMode,
  });

  return {
    ...result,
    source: selected,
    outputFileName: outputName,
    formulaPreview: `=成本*${increaseRate}+成本*${discountRate}`,
    outputHeader,
    operatorName,
    increasePercent: effectiveIncreasePercent,
    discountPercent,
    bottomPriceMode,
    skipIncrease,
  };
}

async function inspectProduct(filePath) {
  resolveInside(SOURCE_ROOT, filePath);
  return inspectWorkbook(filePath);
}

module.exports = {
  createQuote,
  bottomPriceHeader,
  defaultHeader,
  getWarehouses,
  inspectProduct,
  listQuoteFiles,
  searchProducts,
};
