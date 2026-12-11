@echo off
chcp 65001 >nul
setlocal
set "NODE_USE_ENV_PROXY=1"
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo 请先安装 Node.js 24 或更新版本，再运行此文件。
  pause
  exit /b 1
)
node -e "process.exit(Number(process.versions.node.split('.')[0]) >= 24 ? 0 : 1)"
if errorlevel 1 (
  echo 当前 Node.js 版本过低，需要 24 或更新版本。
  pause
  exit /b 1
)
if not exist "node_modules\ajv-formats\package.json" (
  echo 正在安装项目所需依赖，首次安装需要联网。
  call npm.cmd ci
  if errorlevel 1 (
    echo 依赖安装失败，请检查网络后重试。
    pause
    exit /b 1
  )
)
echo.
echo 服务启动后，请在浏览器打开 http://localhost:3000
echo 真实 AI 需要在 .env.local 中填写 DEEPSEEK_API_KEY 并重启。
echo 关闭此窗口可停止服务。
echo.
call npm.cmd start
pause
