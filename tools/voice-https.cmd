@echo off
setlocal
cd /d "%~dp0.."
chcp 65001 >nul
node "tools\voice-https.mjs"
if errorlevel 1 pause
