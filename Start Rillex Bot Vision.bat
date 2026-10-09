@echo off
setlocal
title Rillex Bot Vision

rem A desktop shortcut starts in a different folder; config, data and node_modules
rem are all resolved relative to the project, so move there first.
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 20 or newer is required. Install it from https://nodejs.org and run this again.
  pause
  exit /b 1
)

if not exist "node_modules\" (
  echo First run: installing dependencies. This takes a few minutes.
  call npm install
  if errorlevel 1 goto failed
  call npx playwright install chromium
  if errorlevel 1 goto failed
)

node tools\launch.js
if errorlevel 1 goto failed
exit /b 0

:failed
echo.
echo Rillex Bot Vision stopped with an error. Read the messages above.
pause
exit /b 1
