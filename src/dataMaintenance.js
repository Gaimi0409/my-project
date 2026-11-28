const { SOURCE_ROOT, INTERNAL_PRICE_ROOT } = require("./config");
const { listQuoteFiles } = require("./fileIndex");
const { listInternalPriceFiles, listInternalPriceRows } = require("./internalPriceService");

let pendingRefresh = null;

async function rebuildDataIndexes() {
  const [files, rows, internalFiles] = await Promise.all([
    listQuoteFiles({ refresh: true }),
    listInternalPriceRows({ refresh: true }),
    listInternalPriceFiles(),
  ]);
  const warehouses = {};
  for (const file of files) {
    warehouses[file.warehouse] ||= { quoteFiles: 0, internalPriceRows: 0 };
    warehouses[file.warehouse].quoteFiles += 1;
  }
  for (const row of rows) {
    warehouses[row.warehouse] ||= { quoteFiles: 0, internalPriceRows: 0 };
    warehouses[row.warehouse].internalPriceRows += 1;
  }
  return {
    refreshedAt: new Date().toISOString(),
    sourceRoot: SOURCE_ROOT,
    internalPriceRoot: INTERNAL_PRICE_ROOT,
    quoteFiles: files.length,
    internalPriceFiles: internalFiles.length,
    internalPriceRows: rows.length,
    warehouses,
  };
}

async function refreshData() {
  if (pendingRefresh) return pendingRefresh;
  pendingRefresh = rebuildDataIndexes();
  try {
    return await pendingRefresh;
  } finally {
    pendingRefresh = null;
  }
}

module.exports = { refreshData };
