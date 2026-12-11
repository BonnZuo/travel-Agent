@echo off
chcp 65001 >nul
set "NODE_USE_ENV_PROXY=1"
cd /d "%~dp0"
echo 即将先做本地核对，再执行最多15次真实模型操作，使用本机已配置账户的额度。
node --env-file-if-exists=.env --env-file-if-exists=.env.local tools/midterm-check.mjs --live
echo.
echo 已结束。请保留报告路径，后续结果核对和材料更新可继续交给助理。
pause
