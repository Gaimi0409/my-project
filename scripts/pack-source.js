const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const JSZip = require("jszip");
const { verifySource } = require("./source-files");

function sha256(bytes) {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

async function main() {
  const root = path.resolve(__dirname, "..");
  const { files } = verifySource(root);
  const zip = new JSZip();
  const inventory = [];
  for (const file of files) {
    const bytes = fs.readFileSync(path.join(root, file));
    zip.file(file, bytes);
    inventory.push({ file, bytes: bytes.length, sha256: sha256(bytes) });
  }
  const manifest = {
    generatedAt: new Date().toISOString(),
    purpose: "Source repository backup; business data and local credentials are stored separately.",
    files: inventory,
  };
  zip.file("SOURCE_MANIFEST.json", `${JSON.stringify(manifest, null, 2)}\n`);
  const bytes = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
  const restored = await JSZip.loadAsync(bytes, { checkCRC32: true });
  for (const entry of inventory) {
    const actual = await restored.file(entry.file).async("nodebuffer");
    if (sha256(actual) !== entry.sha256) throw new Error(`压缩包文件校验失败：${entry.file}`);
  }
  const dist = path.join(root, "dist");
  fs.mkdirSync(dist, { recursive: true });
  const target = path.join(dist, "remote-quote-source.zip");
  fs.writeFileSync(target, bytes);
  fs.writeFileSync(path.join(dist, "remote-quote-source.zip.sha256"), `${sha256(bytes)}  remote-quote-source.zip\n`, "utf8");
  console.log(`Source archive verified: ${files.length} files (${bytes.length} bytes).`);
  console.log(target);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
