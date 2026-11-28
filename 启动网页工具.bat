@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

if not exist "node_modules" (
  echo 还没有安装依赖，先自动执行首次安装...
  call "%~dp0首次安装.bat"
  if errorlevel 1 exit /b 1
)

echo.
echo ===== 启动客户报价网页工具 =====
echo 浏览器访问地址会在下方显示。关闭这个窗口，网页工具也会停止。
echo.
call npm start
pause
