# 远程报价助手

这是客户报价和 Feishu 远程报价专用项目。它有两个入口：

- Feishu 远程助手：`npm run quote-send -- --text "6029底价多少"`
- 本地网页工具：双击 `启动网页工具.bat`，或运行 `npm start`

## 代码仓库备份

本目录包含完整源码。双击 `打包发布.bat`，或运行 `npm run pack:source`，生成
`dist/remote-quote-source.zip`，用于上传代码仓库。压缩包包含逐文件校验清单。
运行 `npm run check:source` 可检查源码引用、依赖声明和必要文件。
业务 Excel 和飞书本机配置需单独备份，具体恢复要求见 `BACKUP_CHECK.md`。

## 多台电脑共同编辑和同步

GitHub 仓库是 `https://github.com/Gaimi0409/my-project`，默认分支为 `main`。
每台电脑分别克隆仓库，修改后提交并推送，其他电脑拉取后即可取得更新。
多人同时修改时，分别使用分支，通过 Pull Request 合并；同一行的冲突需要人工确认。
具体安装、上传、下载、协作和冲突处理步骤见 [多电脑协作说明](COLLABORATION.md)。

新电脑只做代码编辑时，直接 `git clone` 和 `npm ci` 即可开始，使用
`npm run check:source`、`npm run check:syntax` 核对代码。完整业务测试和报价运行还需
单独准备业务 Excel，并配置自己的 `config.local.json`；这些本机文件不会随 Git 同步。
下方“新电脑怎么用”介绍包含业务数据的整机迁移流程。

## 新电脑怎么用

1. 安装 Node.js LTS，至少 Node 20，建议当前 LTS。
2. 解压 `remote-quote-runner.zip` 到新项目目录，例如 `D:\RemoteQuoteAssistant`。
3. 解压 `remote-quote-data.zip` 到 `D:\`，解压后应看到 `D:\Codex\客户报价` 和 `D:\Codex\内部价格（不外发）`。
4. 如需保留旧电脑历史报价文件，解压 `remote-quote-output-history.zip` 到 `D:\`。
5. 如需继续接 Feishu，解压 `remote-quote-local-state.zip` 到当前 Windows 用户目录，并确认 `~\.cc-connect\config.toml` 里的 `work_dir` 指向新项目目录。这个包含敏感密钥，不要外传。
6. 在项目目录双击 `首次安装.bat`，或运行 `npm ci && npm run check && npm test`。
7. 双击 `启动网页工具.bat` 使用本地网页工具。
8. Feishu 远程使用前，双击 `飞书助手自检.bat`，或运行 `npm run check:feishu`。

更完整的迁移交接说明见 `MIGRATION_FOR_NEW_CODEX.md`。

## 开机自动启动

在管理员 PowerShell 中运行一次：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File D:\RemoteQuoteAssistant\scripts\install-auto-start.ps1
```

安装后，电脑启动或用户登录 30 秒后自动检查并启动网页服务，无需打开终端。
另有每分钟运行一次、无到期时间的检查任务，网页服务停止后会自动重新启动。
任务使用安装时的 Windows 账户在后台运行，不保存密码；业务数据应保存在本机磁盘。
原有计划任务会备份到 `logs\autostart-backup-*`。电脑关机、休眠时，本机网站仍无法访问。

本机地址为 `http://localhost:3220`，同一局域网其他设备使用服务器电脑的局域网 IP 和端口 3220。

## 数据目录

默认目录是：

- 报价源文件：`D:\Codex\客户报价`
- 内部底价：`D:\Codex\内部价格（不外发）`
- 生成输出：`D:\Codex\客户报价输出`

如果新电脑路径不同，复制 `config.example.json` 为 `config.local.json`，然后修改里面的路径。

也可以用环境变量覆盖：

- `QUOTE_DATA_ROOT`
- `QUOTE_SOURCE_ROOT`
- `QUOTE_OUTPUT_ROOT`
- `QUOTE_INTERNAL_PRICE_ROOT`

## 整理报价表后刷新数据

本机正式报价源以 `config.local.json` 或默认的 `D:\Codex\客户报价` 为准。
将新增或整理好的 Excel 保存到对应仓库子目录；其他位置的同名文件不会自动覆盖正式源。
普通查询会在最多约 2 秒的报价文件索引缓存后重新扫描，内部价格查询按文件变更重新读取。
网页右上角的刷新按钮会立即重建报价文件索引和内部价格缓存，并重新加载仓库和当前查询。

也可以在项目目录执行：

```powershell
npm run refresh:data
```

需要同时清理过期会话和已经改名、移走的旧文件引用时，执行：

```powershell
npm run refresh:data -- --contexts
```

清理前会在会话缓存旁保存 `.bak-*` 备份；保留仍然有效的会话。每次读取会话时也会检查
源文件是否仍然存在，失效的文件选择不会继续用于发送报价。价格缓存采用原子替换写入，
以修改时间、文件大小和状态变更时间检查源文件，刷新时会直接从原表重建。
这些操作不会改写源 Excel、报价规则或飞书登录配置。换了数据根目录时，修改本机配置后
需要重启服务；只在原目录内新增、改名或更新表格时，刷新即可。

报价识别支持“成本（带标）”等带括号备注的成本表头。只有编码、批发裸装价，或同时
列有多种包装价格且没有明确成本列的表格，需要先确定计价列；程序不会将这些列猜作成本。

## 常用命令

```powershell
npm run check
npm test
npm start
npm run quote-send -- --text "6029底价多少" --dry-run
npm run pack:release
```

开发或迁移验收生成的报价文件必须放到测试输出目录，避免污染真实报价输出：

```powershell
$env:QUOTE_OUTPUT_ROOT = "D:\Codex\客户报价输出\测试"
npm run quote-send -- --text "星优619涨10%打95折报价表" --dry-run
```

## Feishu 配置

Feishu 发送依赖 cc-connect 和 `~\.cc-connect\config.toml` 里的 `app_id`、`app_secret`。

在 Feishu 群里触发时，`CC_SESSION_KEY` 会由 cc-connect 自动提供；本地手动 dry-run 不需要这个变量。

## 交付包

如需进行包含业务数据的整机迁移，运行 `npm run pack:release` 后会生成：

- `dist\remote-quote-runner.zip`：代码、脚本、配置模板、测试和文档。
- `dist\remote-quote-data.zip`：运行必需业务 Excel 数据，解压到 `D:\` 后得到 `D:\Codex`。
- `dist\remote-quote-output-history.zip`：旧电脑历史报价输出记录。
- `dist\remote-quote-local-state.zip`：Feishu/cc-connect 本机状态，包含敏感配置，需私下保存。
- `dist\remote-quote-node-modules.zip`：备用依赖包。
- `dist\remote-quote-cc-connect.zip`：备用 cc-connect 全局包。
- `dist\MIGRATION_MANIFEST.json`：压缩包大小和 sha256 校验信息。

`node_modules`、输出文件、日志和打包目录不会进入代码包；它们会按用途进入单独的备用包或历史包。
