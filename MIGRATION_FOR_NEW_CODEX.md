# 给新电脑 Codex 的迁移交接说明

你正在接手“远程报价助手 / Remote Quote Business Assistant”。这是一个本地 Node.js 项目，用于根据本机 Excel 数据查询底价、生成客户报价表，并通过 cc-connect/Feishu 回到原会话发送卡片或附件。

请把迁移当成生产恢复处理：不要猜价格，不要改业务逻辑，不要把密钥打印到聊天里。只有在安装、恢复、检查都通过后，才告诉用户可以格式化旧电脑。

## 迁移包

用户应给你一个包含这些文件的目录，通常来自旧电脑项目的 `dist`：

- `remote-quote-runner.zip`：项目代码、脚本、测试、文档、`package-lock.json`。
- `remote-quote-data.zip`：运行必需业务数据。解压到 `D:\` 后应出现 `D:\Codex\客户报价` 和 `D:\Codex\内部价格（不外发）`。
- `remote-quote-local-state.zip`：敏感包，含旧电脑 `~\.cc-connect` 里的 Feishu/cc-connect 配置、报价上下文和缓存。里面可能有 `app_secret`，不要截图、不要粘贴、不要提交到仓库。
- `remote-quote-output-history.zip`：历史生成报价文件。运行不强依赖，但旧电脑格式化前建议保留。
- `remote-quote-node-modules.zip`：备用依赖包。正常优先 `npm ci`，网络/npm 源失败时再用它。
- `remote-quote-cc-connect.zip`：备用 cc-connect 全局包。正常优先 `npm install -g cc-connect@1.3.3-beta.2`，网络失败时再用它。
- `MIGRATION_MANIFEST.json`：每个 zip 的大小和 sha256，用于核对复制是否完整。

## 新电脑必须有的环境

- Windows，建议有 `D:` 盘。默认业务数据路径是 `D:\Codex`。
- Node.js LTS，至少 Node 20；截至 2026-06，官方 LTS 是 Node 24（Krypton），可以装当前 LTS。下载入口：https://nodejs.org/
- npm 随 Node 一起安装。
- 如果要接 Feishu 远程消息，需要安装 cc-connect，并恢复 `~\.cc-connect\config.toml`。
- Excel 软件本身不是运行必需；项目直接改 `.xlsx` zip/XML。

## 推荐恢复方式

在 PowerShell 里进入迁移包目录，然后运行：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\restore-migration.ps1 -PackageDir . -ProjectDir D:\RemoteQuoteAssistant -DataDriveRoot D:\
```

如果 `scripts\restore-migration.ps1` 不在包目录根部，先解压 `remote-quote-runner.zip` 到 `D:\RemoteQuoteAssistant`，再运行：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File D:\RemoteQuoteAssistant\scripts\restore-migration.ps1 -PackageDir <迁移包目录> -ProjectDir D:\RemoteQuoteAssistant -DataDriveRoot D:\
```

脚本会做这些事：

1. 检查 `node` 和 `npm`。
2. 解压代码到 `D:\RemoteQuoteAssistant`。
3. 解压业务数据到 `D:\Codex`。
4. 可选恢复历史输出到 `D:\Codex\客户报价输出`，恢复前会备份同名目录。
5. 安装项目依赖，优先 `npm ci`。
6. 恢复敏感的 `~\.cc-connect` 状态，并把 `config.toml` 里的 `work_dir` 更新为新项目目录。
7. 安装或确认全局 `cc-connect`。
8. 运行 `npm run check` 和 `npm test`。

如果新电脑没有 D 盘，不要硬改代码。把数据解压到一个稳定目录，例如 `E:\Codex`，然后在项目根目录复制 `config.example.json` 为 `config.local.json` 并改成：

```json
{
  "dataRoot": "E:\\Codex",
  "sourceRoot": "E:\\Codex\\客户报价",
  "outputRoot": "E:\\Codex\\客户报价输出",
  "internalPriceRoot": "E:\\Codex\\内部价格（不外发）"
}
```

## 手动恢复步骤

如果不用脚本：

1. 安装 Node.js LTS，确认：

```powershell
node --version
npm --version
```

2. 解压 `remote-quote-runner.zip` 到项目目录，例如 `D:\RemoteQuoteAssistant`。
3. 解压 `remote-quote-data.zip` 到 `D:\`，确认：

```powershell
Test-Path D:\Codex\客户报价
Test-Path 'D:\Codex\内部价格（不外发）'
```

4. 进入项目目录安装依赖：

```powershell
cd /d D:\RemoteQuoteAssistant
npm ci
```

如果 `npm ci` 因网络失败，解压 `remote-quote-node-modules.zip` 到项目根目录，让项目里出现 `node_modules`。

5. 如果不存在 `config.local.json`：

```powershell
copy config.example.json config.local.json
```

6. 恢复 Feishu 配置：解压 `remote-quote-local-state.zip` 到当前 Windows 用户目录，例如 `C:\Users\<用户名>`，让它生成 `C:\Users\<用户名>\.cc-connect\config.toml`。如果该目录已经存在，先备份。

7. 打开 `~\.cc-connect\config.toml`，把 `projects.agent.options.work_dir` 改成新项目目录，例如：

```toml
work_dir = "D:/RemoteQuoteAssistant"
```

不要把 `app_secret` 发到聊天里。

8. 安装 cc-connect：

```powershell
npm install -g cc-connect@1.3.3-beta.2
```

如果网络失败，再解压 `remote-quote-cc-connect.zip` 到 `%APPDATA%`，让 `%APPDATA%\npm\cc-connect.cmd` 和 `%APPDATA%\npm\node_modules\cc-connect` 存在。

PowerShell 有时会因为执行策略拦截 `cc-connect.ps1`，这不代表没装成功。可以用：

```powershell
cc-connect.cmd --version
```

## 必跑验收

在项目根目录运行：

```powershell
npm run check
npm test
$env:QUOTE_CONTEXT_PATH = "$env:TEMP\remote-quote-migration-context.json"
$env:QUOTE_OUTPUT_ROOT = "D:\Codex\客户报价输出\测试"
npm run quote-send -- --text "6029底价多少" --dry-run
npm run quote-send -- --text "星优619涨10%打95折报价表" --dry-run
```

注意：开发/验收生成的报价文件必须写到 `D:\Codex\客户报价输出\测试`，不要污染真实输出根目录。

网页工具验收：

```powershell
npm start
```

打开 `http://localhost:3220/api/config`，应返回 JSON，且路径指向当前数据目录。再打开 `http://localhost:3220`，确认页面不是空白，产品搜索和报价生成能正常返回。

Feishu 验收：

```powershell
npm run check:feishu
```

它会检查 Node、npm、数据目录、cc-connect、`~\.cc-connect\config.toml` 里的 `app_id/app_secret`。本地手动运行时 `当前飞书会话` 缺少是正常的，因为 `CC_SESSION_KEY` 只有 Feishu 触发时才会自动带上。

## 常见问题处理

- `客户报价目录不存在` 或 `内部价格目录不存在`：数据包没有解压到 `D:\Codex`，或 `config.local.json` 路径不对。
- `npm ci` 失败：先看网络和 npm 源；应急时使用 `remote-quote-node-modules.zip`。
- `cc-connect` 被 PowerShell execution policy 拦截：改用 `cc-connect.cmd`，或让项目代码通过 `%APPDATA%\npm\node_modules\cc-connect\run.js` fallback。
- Feishu 能自检但发不出去：确认 `~\.cc-connect\config.toml` 里的 `work_dir` 是新项目路径，确认 Feishu 机器人权限、群里是否 @ 了助手，以及 cc-connect 服务是否在新电脑上运行。
- 底价/报价查不到：先跑 `npm run check`；再确认 `D:\Codex\客户报价` 和 `D:\Codex\内部价格（不外发）` 文件数量是否和旧电脑包清单接近。
- 宽泛关键词返回多个文件让用户选择，这是业务规则，不是故障。
- 报价输出文件名和客户列不能出现“底价”，应使用“扶持价”，这是业务规则。

## 不要做的事

- 不要猜产品价格、底价、报价文件内容。
- 不要把 `app_secret`、Feishu token、配置文件全文贴出来。
- 不要把测试生成文件放到 `D:\Codex\客户报价输出` 根目录；测试必须放 `D:\Codex\客户报价输出\测试`。
- 不要删除旧电脑数据，直到新电脑完成上面的验收并且用户确认 Feishu 端真实可用。
