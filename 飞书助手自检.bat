@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

echo.
echo ===== 飞书远程报价助手自检 =====
echo.
call npm run check:feishu
echo.
echo 手动 dry-run 示例：
echo npm run quote-send -- --text "6029底价多少" --dry-run
echo.
pause
