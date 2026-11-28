# 源码备份说明

本目录已从实际运行项目 `D:\RemoteQuoteAssistant` 收集完整源码，供代码仓库备份使用。
实际运行目录与本源码备份目录相互独立；后续修改正式运行代码后，需要重新同步再备份。

## 包含内容

- `src/`：网页服务、报价生成、Excel XML 处理、产品检索、底价查询和飞书发送。
- `public/`：网页 HTML、JavaScript 和样式。
- `scripts/`：源码核对、打包、安装恢复、自检和 Windows 开机启动脚本。
- `test/`：回归测试；部分集成测试依赖本机业务数据。
- `package.json`、`package-lock.json`：运行命令、依赖版本及锁定校验信息。
- `config.example.json`：本机配置模板。
- `.gitignore`、`.gitattributes`、批处理入口、使用和迁移说明。

## 上传代码仓库

直接上传本目录中的源码文件；或者上传 `dist/remote-quote-source.zip`。
压缩包包含逐文件 SHA-256 清单 `SOURCE_MANIFEST.json`，旁边的 `.sha256` 文件用于核对整个压缩包。

重新打包：

```powershell
npm.cmd ci
npm.cmd run check:source
npm.cmd run pack:source
```

`pack:source` 会检查必要文件、本地模块引用、依赖声明、npm 入口和页面资源，并校验压缩后的每个文件。
缺少必要文件时会报错停止。

## 恢复运行所需的外部数据

源码备份不包含下列内容，它们不是缺失代码，恢复业务运行时需要单独准备：

- `D:\Codex\客户报价`：产品报价源 Excel。
- `D:\Codex\内部价格（不外发）`：内部价格源 Excel。
- `D:\Codex\客户报价输出`：历史生成报价，可选恢复。
- `config.local.json` / `.env`：可从模板重新配置本机数据路径。
- `%USERPROFILE%\.cc-connect`：飞书凭据、上下文和会话；仅使用网页时不需要。
- `output/operator-settings.json`：使用人员名称设置，可重新填写。

在另一台 Windows 电脑恢复时安装 Node.js 20 或以上版本，运行 `npm.cmd ci`，恢复业务数据，
复制 `config.example.json` 为 `config.local.json` 并修改路径，再运行 `npm.cmd run check` 和 `npm.cmd test`。
双击 `启动网页工具.bat` 启动网页；开机启动需在新电脑重新运行 `scripts/install-auto-start.ps1`。

原有 `npm.cmd run pack:release` 是整机迁移打包，会另行收集本机业务数据和飞书配置；代码仓库备份使用 `pack:source`。

## 本次核对修复

- 补齐此前为空的仓库目录，保留全部应用源码、测试和启动脚本。
- 增加源码打包与文件完整性检查，补齐 Git 忽略和换行规则。
- 首次安装改用 `npm ci`，按锁文件安装依赖。
- 图片公式回归测试改用合成样本，不再依赖已改名的产品文件。
- 颜色选择测试按客户名、产品型号和所选颜色核对，不依赖文件名中的连字符。
- 修复“这两个文件客户名字改成可乐”被误识别成产品的情况。

## 2026年11月28日验收结果

- 实际运行项目的 39 个原始代码和文档文件全部收录，补充后共 45 个源码文件。
- 全新安装成功：`npm.cmd ci` 按锁文件安装 77 个依赖包。
- `npm.cmd run check:source` 通过：100 处模块引用、必要文件、npm 入口和页面资源检查正常。
- JavaScript 25 个文件、PowerShell 4 个文件语法检查通过。
- `npm.cmd test`：28 项通过，0 项失败、0 项跳过；集成测试使用本机业务数据。
- 压缩包已全新解压，逐文件 SHA-256 核对通过，解压后重新安装依赖和环境自检通过。
- 从解压目录独立启动服务，页面、静态资源、配置、产品搜索、内部价格检索、报价生成、下载和预览均通过。
- 测试报价仅写入 `D:\Codex\客户报价输出\测试`。
- 已确认压缩包没有依赖目录、日志、人员设置、业务 Excel、`.env` 或 `config.local.json`。
- 本次更改位于源码备份目录，正式运行项目仍在 `D:\RemoteQuoteAssistant`。
