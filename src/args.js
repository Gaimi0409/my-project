const BOOLEAN_KEYS = new Set([
  "dry-run",
  "dryRun",
  "force-quote",
  "forceQuote",
  "help",
  "json",
  "latest-message",
  "latestMessage",
  "skip-increase",
  "skipIncrease",
]);

function parseArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 1) {
    const item = argv[index];
    if (item.startsWith("--")) {
      const key = item.slice(2);
      const next = argv[index + 1];
      if (BOOLEAN_KEYS.has(key) || next === undefined || next.startsWith("--")) {
        args[key] = true;
      } else {
        args[key] = next;
        index += 1;
      }
    } else if (!args._) {
      args._ = [item];
    } else {
      args._.push(item);
    }
  }
  return args;
}

module.exports = {
  parseArgs,
};
