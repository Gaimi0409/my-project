const fs = require("node:fs");
const JSZip = require("jszip");

async function main() {
  const file = process.argv[2];
  if (!file) throw new Error("Missing xlsx path.");
  const zip = await JSZip.loadAsync(fs.readFileSync(file));
  const xml = await zip.file("xl/worksheets/sheet1.xml").async("string");
  const cells = [...xml.matchAll(/<c r="K(\d+)"[^>]*>([\s\S]*?)<\/c>/g)]
    .slice(0, 12)
    .map((match) => ({ cell: `K${match[1]}`, xml: match[2] }));
  console.log(JSON.stringify(cells, null, 2));
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
