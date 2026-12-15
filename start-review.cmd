@echo off
setlocal
cd /d "%~dp0"
if not exist node_modules\vite\bin\vite.js (
  echo Run npm ci in this folder first.
  pause
  exit /b 1
)
call npm.cmd run review:build -- --open
if errorlevel 1 (
  echo Could not start the local ZB202 preview. Check the message above.
  pause
  exit /b 1
)
