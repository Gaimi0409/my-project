const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { spawnSync } = require("node:child_process");
const { configSummary } = require("../src/config");
const { SOURCE_ROOTS } = require("./source-files");

const PROJECT_ROOT = path.resolve(__dirname, "..");
const DIST_ROOT = path.join(PROJECT_ROOT, "dist");
const RUNNER_STAGING = path.join(DIST_ROOT, "remote-quote-runner");
const DATA_STAGING = path.join(DIST_ROOT, "remote-quote-data");
const OUTPUT_HISTORY_STAGING = path.join(DIST_ROOT, "remote-quote-output-history");
const LOCAL_STATE_STAGING = path.join(DIST_ROOT, "remote-quote-local-state");
const NODE_MODULES_STAGING = path.join(DIST_ROOT, "remote-quote-node-modules");
const CC_CONNECT_STAGING = path.join(DIST_ROOT, "remote-quote-cc-connect");

const RUNNER_FILES = SOURCE_ROOTS;

const EXTRA_CODEX_DIRS = [
  "台州仓",
  "codex更新工具",
];

function removeIfExists(target) {
  fs.rmSync(target, { recursive: true, force: true });
}

function shouldSkipCopiedEntry(entry) {
  return entry.startsWith("~$");
}

function copyItem(source, target) {
  if (shouldSkipCopiedEntry(path.basename(source))) return;
  const stat = fs.statSync(source);
  if (stat.isDirectory()) {
    fs.mkdirSync(target, { recursive: true });
    for (const entry of fs.readdirSync(source)) {
      if (
        shouldSkipCopiedEntry(entry)
        || entry === "node_modules"
        || entry === ".git"
        || entry === "dist"
        || entry === "output"
        || entry === "logs"
      ) {
        continue;
      }
      copyItem(path.join(source, entry), path.join(target, entry));
    }
    return;
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(source, target);
}

function copyRunner() {
  fs.mkdirSync(RUNNER_STAGING, { recursive: true });
  for (const item of RUNNER_FILES) {
    const source = path.join(PROJECT_ROOT, item);
    if (!fs.existsSync(source)) throw new Error(`缺少必需源码：${item}`);
    copyItem(source, path.join(RUNNER_STAGING, item));
  }
}

function copyData() {
  const config = configSummary();
  const codexRoot = path.join(DATA_STAGING, "Codex");
  const entries = [
    [config.sourceRoot, "客户报价"],
    [config.internalPriceRoot, "内部价格（不外发）"],
  ];
  for (const [source, name] of entries) {
    if (!fs.existsSync(source)) {
      console.warn(`跳过不存在的数据目录：${source}`);
      continue;
    }
    copyItem(source, path.join(codexRoot, name));
  }

  for (const name of EXTRA_CODEX_DIRS) {
    const source = path.join(config.dataRoot, name);
    if (!fs.existsSync(source)) continue;
    copyItem(source, path.join(codexRoot, name));
  }

  fs.mkdirSync(path.join(codexRoot, "客户报价输出"), { recursive: true });
}

function copyOutputHistory() {
  const config = configSummary();
  if (!fs.existsSync(config.outputRoot)) {
    console.warn(`跳过不存在的历史输出目录：${config.outputRoot}`);
    return false;
  }

  copyItem(config.outputRoot, path.join(OUTPUT_HISTORY_STAGING, "Codex", "客户报价输出"));
  return true;
}

function copyLocalState() {
  const home = process.env.USERPROFILE || process.env.HOME || "";
  const stateRoot = path.join(home, ".cc-connect");
  if (!home || !fs.existsSync(stateRoot)) {
    console.warn("跳过本机 Feishu/cc-connect 状态备份：没有找到 ~/.cc-connect");
    return false;
  }

  const targetRoot = path.join(LOCAL_STATE_STAGING, ".cc-connect");
  const files = [
    "config.toml",
    "quote-context.json",
    "internal-price-cache.json",
    "start-hidden.vbs",
  ];

  for (const file of files) {
    const source = path.join(stateRoot, file);
    if (fs.existsSync(source)) copyItem(source, path.join(targetRoot, file));
  }

  const sessionsRoot = path.join(stateRoot, "sessions");
  if (fs.existsSync(sessionsRoot)) {
    const targetSessions = path.join(targetRoot, "sessions");
    fs.mkdirSync(targetSessions, { recursive: true });
    for (const entry of fs.readdirSync(sessionsRoot)) {
      if (!/^remote-quote/i.test(entry)) continue;
      copyItem(path.join(sessionsRoot, entry), path.join(targetSessions, entry));
    }
  }

  fs.writeFileSync(
    path.join(LOCAL_STATE_STAGING, "README-SENSITIVE.txt"),
    [
      "这个包包含旧电脑的 Feishu/cc-connect 本机配置和报价上下文。",
      "config.toml 里可能包含 app_secret，请不要截图、上传公开仓库或粘贴到聊天里。",
      "恢复时把 .cc-connect 文件夹复制到新电脑当前 Windows 用户目录下，例如 C:\\Users\\用户名\\.cc-connect。",
      "",
    ].join("\r\n"),
    "utf8",
  );

  return true;
}

function copyNodeModules() {
  const source = path.join(PROJECT_ROOT, "node_modules");
  if (!fs.existsSync(source)) {
    console.warn("跳过 node_modules 备用包：当前项目还没有安装依赖");
    return false;
  }

  copyItem(source, path.join(NODE_MODULES_STAGING, "node_modules"));
  return true;
}

function copyCcConnectPackage() {
  const appData = process.env.APPDATA || "";
  const npmRoot = path.join(appData, "npm");
  const packageRoot = path.join(npmRoot, "node_modules", "cc-connect");
  if (!appData || !fs.existsSync(packageRoot)) {
    console.warn("跳过 cc-connect 备用包：没有找到全局 cc-connect");
    return false;
  }

  copyItem(packageRoot, path.join(CC_CONNECT_STAGING, "npm", "node_modules", "cc-connect"));
  for (const file of ["cc-connect", "cc-connect.cmd", "cc-connect.ps1"]) {
    const source = path.join(npmRoot, file);
    if (fs.existsSync(source)) copyItem(source, path.join(CC_CONNECT_STAGING, "npm", file));
  }
  return true;
}

function zipFolder(source, output) {
  removeIfExists(output);
  if (!fs.existsSync(source)) return false;
  const command = [
    "$ErrorActionPreference = 'Stop'",
    `Compress-Archive -Path '${source.replace(/'/g, "''")}\\*' -DestinationPath '${output.replace(/'/g, "''")}' -Force`,
  ].join("; ");
  const result = spawnSync("powershell", ["-NoProfile", "-Command", command], {
    encoding: "utf8",
    windowsHide: true,
  });
  if (result.status !== 0) {
    throw new Error((result.stderr || result.stdout || "压缩失败").trim());
  }
  return true;
}

function fileInfo(filePath) {
  if (!fs.existsSync(filePath)) return null;
  const buffer = fs.readFileSync(filePath);
  return {
    file: path.relative(DIST_ROOT, filePath).replace(/\\/g, "/"),
    bytes: buffer.length,
    sha256: crypto.createHash("sha256").update(buffer).digest("hex"),
  };
}

function writeManifest(zipFiles) {
  const config = configSummary();
  const manifest = {
    generatedAt: new Date().toISOString(),
    projectRoot: PROJECT_ROOT,
    dataRoot: config.dataRoot,
    node: process.version,
    packages: zipFiles.map(fileInfo).filter(Boolean),
    notes: [
      "remote-quote-runner.zip：项目代码、脚本、测试、文档和 package-lock。",
      "remote-quote-data.zip：运行必需业务数据，解压到 D:\\ 后应得到 D:\\Codex。",
      "remote-quote-output-history.zip：旧电脑历史报价输出记录，运行不强依赖，但格式化旧电脑前建议保留。",
      "remote-quote-local-state.zip：Feishu/cc-connect 本机配置和报价上下文，包含敏感密钥，请私下保存。",
      "remote-quote-node-modules.zip：项目 node_modules 备用包，网络安装失败时使用。",
      "remote-quote-cc-connect.zip：全局 cc-connect 备用包，网络安装失败时使用。",
    ],
  };
  fs.writeFileSync(
    path.join(DIST_ROOT, "MIGRATION_MANIFEST.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
    "utf8",
  );
}

function cleanupStaging() {
  for (const directory of [
    RUNNER_STAGING,
    DATA_STAGING,
    OUTPUT_HISTORY_STAGING,
    LOCAL_STATE_STAGING,
    NODE_MODULES_STAGING,
    CC_CONNECT_STAGING,
  ]) {
    removeIfExists(directory);
  }
}

function main() {
  fs.mkdirSync(DIST_ROOT, { recursive: true });
  removeIfExists(RUNNER_STAGING);
  removeIfExists(DATA_STAGING);
  removeIfExists(OUTPUT_HISTORY_STAGING);
  removeIfExists(LOCAL_STATE_STAGING);
  removeIfExists(NODE_MODULES_STAGING);
  removeIfExists(CC_CONNECT_STAGING);

  copyRunner();
  copyData();
  const hasOutputHistory = copyOutputHistory();
  const hasLocalState = copyLocalState();
  const hasNodeModules = copyNodeModules();
  const hasCcConnect = copyCcConnectPackage();

  const runnerZip = path.join(DIST_ROOT, "remote-quote-runner.zip");
  const dataZip = path.join(DIST_ROOT, "remote-quote-data.zip");
  const outputHistoryZip = path.join(DIST_ROOT, "remote-quote-output-history.zip");
  const localStateZip = path.join(DIST_ROOT, "remote-quote-local-state.zip");
  const nodeModulesZip = path.join(DIST_ROOT, "remote-quote-node-modules.zip");
  const ccConnectZip = path.join(DIST_ROOT, "remote-quote-cc-connect.zip");

  zipFolder(RUNNER_STAGING, runnerZip);
  zipFolder(DATA_STAGING, dataZip);
  if (hasOutputHistory) zipFolder(OUTPUT_HISTORY_STAGING, outputHistoryZip);
  if (hasLocalState) zipFolder(LOCAL_STATE_STAGING, localStateZip);
  if (hasNodeModules) zipFolder(NODE_MODULES_STAGING, nodeModulesZip);
  if (hasCcConnect) zipFolder(CC_CONNECT_STAGING, ccConnectZip);

  writeManifest([
    runnerZip,
    dataZip,
    hasOutputHistory ? outputHistoryZip : "",
    hasLocalState ? localStateZip : "",
    hasNodeModules ? nodeModulesZip : "",
    hasCcConnect ? ccConnectZip : "",
  ].filter(Boolean));
  cleanupStaging();

  console.log("打包完成：");
  console.log(runnerZip);
  console.log(dataZip);
  if (hasOutputHistory) console.log(outputHistoryZip);
  if (hasLocalState) console.log(localStateZip);
  if (hasNodeModules) console.log(nodeModulesZip);
  if (hasCcConnect) console.log(ccConnectZip);
  console.log(path.join(DIST_ROOT, "MIGRATION_MANIFEST.json"));
}

main();
