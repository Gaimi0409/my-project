# 多电脑协作与代码同步

本项目的代码仓库：<https://github.com/Gaimi0409/my-project>，默认分支为 `main`。
每台电脑保存独立的 Git 工作副本，通过 GitHub 交换提交。保存文件后需要提交和推送，
其他电脑拉取后才会更新。多人可以同时编辑，同一处内容产生冲突时需要人工合并。

## 新电脑第一次准备

安装 Git 和符合 `package.json` 要求的 Node.js（至少 20，建议安装当前受支持的 LTS）。
在自己选定的父目录打开终端，运行：

```powershell
git clone https://github.com/Gaimi0409/my-project.git
cd my-project
npm ci
npm run check:source
npm run check:syntax
```

使用 Git 克隆可以持续同步提交；解压 Release 压缩包适合恢复源码，解压目录没有 Git
历史和远程连接，需要持续协作时优先使用克隆目录。

首次提交前，在每台电脑设置自己的提交署名：

```powershell
git config user.name "你的署名"
git config user.email "你的 GitHub 提交邮箱"
```

提交署名用于记录作者，推送权限由 GitHub 登录账号决定。第一次推送时完成 GitHub
登录即可；需要隐藏邮箱时使用 GitHub 设置中自己的 noreply 邮箱。

同一位使用者在不同电脑上，可以分别登录自己的 `Gaimi0409` 账号。不同成员应使用各自
账号，由仓库所有者在 GitHub 的 Settings → Collaborators 中邀请，接受邀请后才能直接
推送分支。当前公开仓库允许其他人读取和克隆，写入仍需授权。

如果使用 GitHub Desktop，对应操作是 Clone repository → Fetch origin / Pull origin →
Commit → Push origin；多人协作仍按下面的分支和 Pull Request 流程操作。

## 自己在多台电脑之间轮流工作

开始修改前，在项目目录运行：

```powershell
git status
git switch main
git pull --ff-only
```

先确认当前修改已经提交或妥善保存，再切换分支和拉取。完成修改后：

```powershell
npm run check:source
npm run check:syntax
git status
git add .
git diff --cached --stat
git diff --cached
git commit -m "说明这次修改了什么"
git push origin main
```

配置好业务数据的电脑还应运行 `npm test`。提交前检查暂存内容，确认只含预期的源码
修改。离开电脑 A 前推送成功，电脑 B 开始修改前拉取，即可接着工作。

如果推送提示远程已有新提交，先确认本机修改已提交，然后运行 `git pull --rebase`，
处理提示后再次推送。不要用强制推送覆盖另一台电脑的工作。

## 多个人或多台电脑同时修改

每个独立修改使用一个分支；分支名应唯一，例如：

```powershell
git switch main
git pull --ff-only
git switch -c codex/pc-a-quote-layout
```

修改、检查并提交后，将自己的分支上传：

```powershell
git add .
git diff --cached
git commit -m "改进报价页面布局"
git push -u origin codex/pc-a-quote-layout
```

在 GitHub 为这个分支创建 Pull Request，目标选择 `main`，检查变更后合并。
其他成员在各自独立的分支上工作，例如 `codex/pc-b-product-search`，避免同时直接推送
`main`。合并成功后，每台电脑在工作区干净时切回 `main`，执行 `git pull --ff-only`。

正在开发的分支需要合入其他人的新代码时，先提交当前修改，再运行：

```powershell
git fetch origin
git merge origin/main
```

如果出现冲突，用编辑器确认每个冲突块应保留的内容，删除 `<<<<<<<`、`=======`、
`>>>>>>>` 标记，然后运行检查、`git add <已解决的文件>`、`git commit` 和 `git push`。
暂时无法判断内容时可执行 `git merge --abort`，回到本次合并前，再与协作者确认。
如果冲突来自 `git pull --rebase`，相应使用 `git rebase --continue` 或
`git rebase --abort`。

Git 会合并兼容的修改，同一行的不同改法需要确认。这套流程不会自动实时同步每次按键，
也没有安装自动提交、自动覆盖或强制推送的脚本。

## 每台电脑独立保存的运行资料

代码、页面、测试、依赖声明和锁文件随 Git 同步。下面这些文件按 `.gitignore` 保留在
各自电脑，不会进入代码提交：

| 内容 | 每台电脑的准备方式 |
| --- | --- |
| `node_modules/` | 在克隆目录运行 `npm ci` |
| `config.local.json`、`.env` | 按本机路径和环境填写 |
| 产品报价 Excel、内部价格 Excel | 从业务资料备份中单独取得 |
| 飞书/cc-connect 凭据 | 在本机独立配置，保管好密钥 |
| 日志、生成的报价、使用人员设置 | 保存在各自运行目录，不随代码同步 |
| `dist/` 和迁移压缩包 | 需要时本机生成，敏感迁移包仅私下保存 |

需要运行报价功能时，复制 `config.example.json` 为 `config.local.json`，修改路径，
恢复业务 Excel，然后运行 `npm run check`、`npm test` 和 `npm start`。
默认业务路径为 `D:\Codex`，其他盘符可以通过本机配置覆盖。
完整回归测试使用真实业务数据；只克隆代码、没有业务数据时，部分测试会失败，
此时先使用源码和语法检查。测试输出必须使用 `D:\Codex\客户报价输出\测试`。

Windows 的 `.bat`、PowerShell 开机启动和恢复脚本在 Windows 上运行；代码文件本身
可以在不同系统上共同编辑。换电脑后需要重新配置本机的开机启动任务。

不要在不同电脑之间复制 `.git` 目录、`node_modules` 或他人的登录凭据。每台电脑独立
克隆和登录，可以避免本地状态互相覆盖。仓库里的 `.gitattributes` 会统一代码及脚本的
换行格式，`package-lock.json` 用于锁定依赖。

## 当前电脑的仓库与运行目录

本机 Git 仓库位于 `D:\Backup\Documents\远程报价`；原有网页实际运行项目位于
`D:\RemoteQuoteAssistant`。这两个目录独立，推送或拉取仓库后，需要把确认过的版本
部署到实际运行目录并重启服务，网页才会使用新代码。本次协作检查不切换运行目录。

跨电脑代码同步不负责业务数据共享、网页持续托管或自动部署。这些需要另外配置。
建议以后都在各自克隆的仓库内开发，通过提交记录确定要部署的版本。

## 2026年11月28日检查

仓库默认分支为 `main`，当前账号具备拉取和推送权限。检查包含从 GitHub 全新克隆、
按锁文件安装依赖、源码与语法检查，以及在两个独立本地副本间验证提交、推送、拉取
和冲突提示。模拟协作使用独立的本地测试远程，不向正式仓库上传模拟提交。

- 全新 GitHub 克隆完成 `npm ci` 和 28 项回归测试，全部通过；使用本机已有业务数据。
- 双向同步通过，落后副本的推送被拒绝，同一行并发修改会报告冲突，可以中止合并。
- 本机配置、依赖、输出、日志、压缩包和业务 Excel 的忽略规则检查通过。
- 新增本说明后源码共 46 个文件，100 处模块引用及必要入口检查通过。
- 尚未在另一台实体电脑上登录和运行；该电脑的网络、GitHub 登录和业务数据需就地确认。
- 同次 `npm audit` 报告现有间接依赖共 3 项漏洞：`body-parser`（高）、`proxy-addr`
  （严重）、`qs`（中）。本次未改依赖版本，应另行升级并回归验证。

GitHub 官方操作参考：

- 克隆仓库：<https://docs.github.com/en/repositories/creating-and-managing-repositories/cloning-a-repository>
- 仓库协作者：<https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/managing-repository-settings/inviting-collaborators-to-a-personal-repository>
- Pull Request：<https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/proposing-changes-to-your-work-with-pull-requests/creating-a-pull-request>
