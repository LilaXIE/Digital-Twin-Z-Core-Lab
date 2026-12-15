@echo off
setlocal
cd /d "%~dp0"
if not exist node_modules\vite\bin\vite.js (
  echo Run npm ci in the project folder first.
  pause
  exit /b 1
)
call npm.cmd run build
if errorlevel 1 goto fail
call npm.cmd run check:twin-build
if errorlevel 1 goto fail
node scripts\review-local.mjs --built --candidate --open
if errorlevel 1 goto fail
exit /b 0
:fail
echo Could not open the local ZB202 candidate. See details above.
pause
exit /b 1
