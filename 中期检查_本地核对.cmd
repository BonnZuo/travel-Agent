@echo off
chcp 65001 >nul
cd /d "%~dp0"
node --env-file-if-exists=.env --env-file-if-exists=.env.local tools/midterm-check.mjs
echo.
echo 核对已结束。请查看上方报告路径；未配置密钥时不会调用真实 AI。
pause
