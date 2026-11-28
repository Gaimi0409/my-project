const { refreshData } = require("../src/dataMaintenance");
const { pruneQuoteContexts } = require("../src/conversationContext");

async function main() {
  const summary = await refreshData();
  if (process.argv.includes("--contexts")) {
    summary.contexts = await pruneQuoteContexts();
  }
  console.log(JSON.stringify(summary, null, 2));
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
