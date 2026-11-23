@echo off
set NODE_NO_WARNINGS=1
title Live2D Stage Editor
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js was not found on this PC.
  echo Install Node.js LTS from https://nodejs.org then open Setup.bat again.
  pause
  exit /b 1
)

if not exist "node_modules" (
  echo Installing required packages ^(first run only, may take a minute^)...
  call npm install --no-audit --no-fund --loglevel=error --no-progress >nul 2>".setup-install.log"
  if errorlevel 1 (
    echo.
    echo Package installation failed. Check your internet connection and try again.
    if exist ".setup-install.log" (
      type ".setup-install.log"
      del /q ".setup-install.log" >nul 2>nul
    )
    pause
    exit /b 1
  )
  if exist ".setup-install.log" del /q ".setup-install.log" >nul 2>nul
  echo Ready.
  echo.
)

title Live2D Stage Editor
echo Starting Live2D Stage Editor ^(keep this window open while editing^)...
node scripts/setup-studio.mjs --open
pause
