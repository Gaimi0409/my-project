const path = require("node:path");
const { parseArgs } = require("./args");
const { createQuote, searchProducts } = require("./quoteService");
const { formatInternalPriceReport, searchInternalPrices } = require("./internalPriceService");

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const args = parseArgs(rest);

  if (command === "search") {
    const product = args.product || args.p || args._?.[0] || "";
    const files = await searchProducts(product, args.warehouse || "");
    console.log(JSON.stringify({ files }, null, 2));
    return;
  }

  if (command === "internal-price" || command === "bottom-price") {
    const product = args.product || args.p || args._?.[0] || "";
    if (!product) throw new Error("请输入产品编号或关键词。");
    const result = await searchInternalPrices(product, {
      warehouse: args.warehouse || "",
      limit: args.limit || 80,
    });
    if (args.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(formatInternalPriceReport(result, { maxRows: args.maxRows || args.limit || 40 }));
    }
    return;
  }

  if (command === "quote") {
    const quote = await createQuote({
      product: args.product || args.p || args._?.[0],
      customerName: args.customer || args.customerName,
      warehouse: args.warehouse,
      increasePercent: args.increase || args.increasePercent,
      discountPercent: args.discount || args.discountPercent,
      skipIncrease: args.skipIncrease || args["skip-increase"],
      outputHeader: args.header || args.outputHeader,
      sourcePath: args.sourcePath,
    });
    console.log(JSON.stringify({
      outputPath: quote.outputPath,
      sourcePath: quote.source.fullPath,
      outputFileName: path.basename(quote.outputPath),
      formulaPreview: quote.formulaPreview,
      changedSheets: quote.changedSheets,
    }, null, 2));
    return;
  }

  console.log(`Usage:
  node src/cli.js search --product 619
  node src/cli.js internal-price --product 619
  node src/cli.js quote --product 619 --customer 王总 --increase 10 --discount 92
  node src/cli.js quote --product 6035 --customer 阿阳 --skip-increase --discount 95`);
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
