const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { configSummary } = require("../src/config");

function commandOk(command, args = ["--version"]) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    shell: true,
    windowsHide: true,
  });
  return {
    ok: result.status === 0,
    output: `${result.stdout || ""}${result.stderr || ""}`.trim(),
  };
}

function existsDirectory(directory) {
  try {
    return fs.statSync(directory).isDirectory();
  } catch {
    return false;
  }
}

function readFeishuConfig() {
  const configPath = process.env.CC_CONFIG_PATH
    || path.join(process.env.USERPROFILE || "", ".cc-connect", "config.toml");
  try {
    const text = fs.readFileSync(configPath, "utf8");
    return {
      configPath,
      hasAppId: /^\s*app_id\s*=\s*"[^"]+"/m.test(text),
      hasAppSecret: /^\s*app_secret\s*=\s*"[^"]+"/m.test(text),
    };
  } catch {
    return { configPath, hasAppId: false, hasAppSecret: false };
  }
}

function line(ok, label, detail = "") {
  console.log(`${ok ? "[OK]" : "[缺少]"} ${label}${detail ? `：${detail}` : ""}`);
}

function main() {
  const mode = process.argv.includes("--feishu") ? "feishu" : "basic";
  const config = configSummary();
  const node = commandOk("node");
  const npm = commandOk("npm");

  line(node.ok, "Node.js", node.output.split(/\r?\n/)[0] || "未安装");
  line(npm.ok, "npm", npm.output.split(/\r?\n/)[0] || "未安装");
  line(existsDirectory(config.sourceRoot), "客户报价目录", config.sourceRoot);
  line(existsDirectory(config.internalPriceRoot), "内部价格目录", config.internalPriceRoot);
  line(true, "输出目录", config.outputRoot);

  if (mode === "feishu") {
    const ccConnect = commandOk("cc-connect");
    const feishu = readFeishuConfig();
    line(ccConnect.ok, "cc-connect", ccConnect.output.split(/\r?\n/)[0] || "未安装");
    line(feishu.hasAppId && feishu.hasAppSecret, "飞书配置", feishu.configPath);
    line(Boolean(process.env.CC_SESSION_KEY || process.env.CC_HOOK_SESSION_KEY), "当前飞书会话", "从 Feishu 触发时会自动提供；本地手动测试可以忽略");
  }

  console.log("");
  console.log(`项目目录：${config.projectRoot}`);
  console.log(`配置文件：${config.configPath}`);

  const failed = !node.ok
    || !npm.ok
    || !existsDirectory(config.sourceRoot)
    || !existsDirectory(config.internalPriceRoot);
  if (failed) process.exitCode = 1;
}

main();
