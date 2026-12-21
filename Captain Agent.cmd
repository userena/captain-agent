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
set "needs_install="
if not exist "node_modules\web-push\package.json" set "needs_install=1"
if not exist "node_modules\dns-packet\package.json" set "needs_install=1"
if /i "%~1"=="--startup" (
  if defined needs_install exit /b 1
  node server/main.mjs
  exit /b
)
if defined needs_install (
  call npm.cmd ci --omit=dev --ignore-scripts --no-fund --no-audit
  if errorlevel 1 (
    pause
    exit /b 1
  )
)
node server/main.mjs --open
if errorlevel 1 pause
