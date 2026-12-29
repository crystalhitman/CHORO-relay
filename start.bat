@echo off
chcp 65001 >nul
cd /d "%~dp0"
title Choro Relay
set "PATH=%PATH%;%ProgramFiles%\nodejs;%ProgramFiles%\Tailscale"
node check.mjs >nul 2>nul
if not errorlevel 1 goto node_ok
echo [1/2] Node.js
winget install --id OpenJS.NodeJS.LTS -e --accept-source-agreements --accept-package-agreements
node check.mjs >nul 2>nul
if errorlevel 1 goto failed
:node_ok
where tailscale >nul 2>nul
if not errorlevel 1 goto run
echo [2/2] Tailscale
winget install --id Tailscale.Tailscale -e --accept-source-agreements --accept-package-agreements
where tailscale >nul 2>nul
if errorlevel 1 goto failed
:run
node --no-warnings start.mjs
pause
exit /b
:failed
echo.
echo Install did not finish. Restart the computer and open start.bat again.
pause
