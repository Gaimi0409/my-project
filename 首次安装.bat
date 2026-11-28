@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

echo.
echo ===== 远程报价助手：首次安装 =====
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo [缺少] 没有找到 Node.js。请先安装 Node.js 20 LTS，然后重新双击本文件。
  echo 下载地址：https://nodejs.org/
  pause
  exit /b 1
)

where npm >nul 2>nul
if errorlevel 1 (
  echo [缺少] 没有找到 npm。请重新安装 Node.js 20 LTS。
  pause
  exit /b 1
)

if not exist "config.local.json" (
  copy "config.example.json" "config.local.json" >nul
  echo 已创建 config.local.json，默认使用 D:\Codex 下的数据目录。
)

echo.
echo 正在安装依赖，请稍等...
call npm ci
if errorlevel 1 (
  echo.
  echo 安装依赖失败。请检查网络，或把错误截图发给维护人员。
  pause
  exit /b 1
)

echo.
call npm run check
if errorlevel 1 (
  echo.
  echo 自检发现问题。通常是数据包还没有解压到 D:\Codex，或 config.local.json 路径不对。
  pause
  exit /b 1
)

echo.
echo 安装完成。现在可以双击“启动网页工具.bat”。
pause
