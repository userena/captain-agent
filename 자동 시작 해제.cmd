@echo off
setlocal DisableDelayedExpansion
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File "%~dp0tools\startup.ps1" -Action Disable
set "captainExit=%errorlevel%"
pause
exit /b %captainExit%
