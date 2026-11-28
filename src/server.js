const express = require("express");
const path = require("node:path");
const fs = require("node:fs/promises");
const os = require("node:os");
const {
  createQuote,
  defaultHeader,
  getWarehouses,
  inspectProduct,
  listQuoteFiles,
  searchProducts,
} = require("./quoteService");
const { formatInternalPriceReport, searchInternalPrices } = require("./internalPriceService");
const { INTERNAL_PRICE_ROOT, OUTPUT_ROOT, SOURCE_ROOT, resolveInside } = require("./config");
const { getOperatorNameForRequest, saveOperatorNameForRequest } = require("./operatorSettings");
const { refreshData } = require("./dataMaintenance");

const PORT = Number(process.env.PORT || 3220);
const app = express();

app.use(express.json({ limit: "1mb" }));
app.use((req, res, next) => {
  if (
    req.path === "/" ||
    req.path === "/index.html" ||
    req.path === "/app.js" ||
    req.path.startsWith("/api/")
  ) {
    res.setHeader("Cache-Control", "no-store");
  }
  next();
});
app.use(express.static(path.join(__dirname, "..", "public")));

function asyncHandler(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function localNetworkUrls(port) {
  const urls = [`http://localhost:${port}`];
  const interfaces = os.networkInterfaces();
  for (const values of Object.values(interfaces)) {
    for (const item of values || []) {
      if (item.family === "IPv4" && !item.internal) urls.push(`http://${item.address}:${port}`);
    }
  }
  return urls;
}

app.get("/api/config", asyncHandler(async (req, res) => {
  res.json({
    sourceRoot: SOURCE_ROOT,
    outputRoot: OUTPUT_ROOT,
    internalPriceRoot: INTERNAL_PRICE_ROOT,
    warehouses: await getWarehouses(),
    defaultHeader: defaultHeader(100, 10, "4月1日"),
  });
}));

app.post("/api/data/refresh", asyncHandler(async (req, res) => {
  res.json({ ok: true, ...await refreshData() });
}));

app.get("/api/operator-settings", asyncHandler(async (req, res) => {
  res.json({
    operatorName: await getOperatorNameForRequest(req),
  });
}));

app.post("/api/operator-settings", asyncHandler(async (req, res) => {
  const operatorName = await saveOperatorNameForRequest(req, req.body?.operatorName);
  res.json({ ok: true, operatorName });
}));

app.get("/api/products", asyncHandler(async (req, res) => {
  const query = String(req.query.q || "");
  const warehouse = String(req.query.warehouse || "");
  const files = query ? await searchProducts(query, warehouse) : await listQuoteFiles();
  res.json({ files: files.slice(0, 50) });
}));

app.get("/api/internal-prices", asyncHandler(async (req, res) => {
  const query = String(req.query.q || "");
  const warehouse = String(req.query.warehouse || "");
  if (!query) {
    res.json({ query, matches: [], total: 0, report: "" });
    return;
  }
  const result = await searchInternalPrices(query, {
    warehouse,
    limit: Number(req.query.limit || 80),
    bottomPriceValue: req.query.bottomPriceValue,
  });
  res.json({
    ...result,
    report: formatInternalPriceReport(result, { maxRows: Number(req.query.maxRows || 40) }),
  });
}));

app.get("/api/inspect", asyncHandler(async (req, res) => {
  const filePath = String(req.query.path || "");
  if (!filePath) throw new Error("缺少文件路径。");
  res.json({ sheets: await inspectProduct(filePath) });
}));

app.post("/api/quote", asyncHandler(async (req, res) => {
  const quote = await createQuote(req.body || {});
  const relativeOutput = path.relative(OUTPUT_ROOT, quote.outputPath);
  res.json({
    ok: true,
    ...quote,
    outputRelativePath: relativeOutput,
    fileUrl: `/api/file/${encodeURIComponent(relativeOutput).replace(/%5C/g, "/")}`,
    downloadUrl: `/download/${encodeURIComponent(relativeOutput).replace(/%5C/g, "/")}`,
  });
}));

app.get("/download/*path", asyncHandler(async (req, res) => {
  const relative = Array.isArray(req.params.path) ? req.params.path.join("/") : req.params.path;
  const outputPath = resolveInside(OUTPUT_ROOT, path.join(OUTPUT_ROOT, relative));
  await fs.access(outputPath);
  res.download(outputPath);
}));

app.get("/api/file/*path", asyncHandler(async (req, res) => {
  const relative = Array.isArray(req.params.path) ? req.params.path.join("/") : req.params.path;
  const outputPath = resolveInside(OUTPUT_ROOT, path.join(OUTPUT_ROOT, relative));
  await fs.access(outputPath);
  res.sendFile(outputPath);
}));

app.use((error, req, res, next) => {
  console.error(error);
  res.status(400).json({
    ok: false,
    message: error.message || "处理失败。",
  });
});

if (require.main === module) {
  app.listen(PORT, "0.0.0.0", () => {
    console.log("客户报价助手已启动");
    console.log(`源目录只读: ${SOURCE_ROOT}`);
    console.log(`输出目录: ${OUTPUT_ROOT}`);
    console.log("访问地址:");
    for (const url of localNetworkUrls(PORT)) console.log(`  ${url}`);
  });
}

module.exports = app;
