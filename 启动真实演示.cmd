@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo 需要 Node.js 24 或更新版本。也可以直接打开汇报包里的真实案例回放。
  pause
  exit /b 1
)
node --env-file-if-exists=.env.local tools/live-demo.mjs %*
if errorlevel 1 (
  echo 请检查本机密钥、依赖、Node版本和网络。密钥不要发给其他人或加入压缩包。
  if exist "%~dp0..\06_真实案例回放\打开真实案例.html" start "" "%~dp0..\06_真实案例回放\打开真实案例.html"
)
pause
