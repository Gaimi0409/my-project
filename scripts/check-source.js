const path = require("node:path");
const { verifySource } = require("./source-files");

try {
  const result = verifySource(path.resolve(__dirname, ".."));
  console.log(`Source OK: ${result.files.length} files, ${result.imports} imports, npm scripts and page assets verified.`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
