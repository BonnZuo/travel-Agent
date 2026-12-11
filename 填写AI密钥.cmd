@echo off
chcp 65001 >nul
cd /d "%~dp0"
if not exist ".env.local" (
  echo 请将 .env.example 复制为 .env.local 后填写 DEEPSEEK_API_KEY。
  pause
  exit /b 1
)
echo 请只在打开的本机配置文件中填写 DEEPSEEK_API_KEY，保存后告诉助理继续。
notepad.exe ".env.local"
