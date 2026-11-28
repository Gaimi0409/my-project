@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

echo.
echo ===== 打包远程报价助手源码（用于代码仓库备份） =====
echo.
call npm test
if errorlevel 1 (
  echo 测试没有通过，已停止打包。
  pause
  exit /b 1
)

call npm run pack:source
if errorlevel 1 (
  echo 打包失败。
  pause
  exit /b 1
)

echo.
echo 已生成：
echo dist\remote-quote-source.zip
echo 本压缩包仅包含源码，不包含业务数据或飞书本机配置。
pause
