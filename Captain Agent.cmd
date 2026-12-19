@echo off
setlocal
cd /d "%~dp0"
chcp 65001 >nul
where node.exe >nul 2>nul
if errorlevel 1 (
  if /i "%~1"=="--startup" exit /b 1
  echo Node.js 24 LTS is required.
  pause
  exit /b 1
)
if /i "%~1"=="--startup" (
  if not exist "node_modules\web-push\package.json" exit /b 1
  node server/main.mjs
  exit /b
)
if not exist "node_modules\web-push\package.json" (
  call npm.cmd ci --omit=dev --ignore-scripts --no-fund --no-audit
  if errorlevel 1 (
    pause
    exit /b 1
  )
)
node server/main.mjs --open
if errorlevel 1 pause
