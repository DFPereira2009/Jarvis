@echo off
setlocal
echo ================================================
echo   Jarvis - Windows .EXE Builder
echo ================================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js 22 LTS or newer was not found.
  echo         Install Node.js 22 LTS from https://nodejs.org and try again.
  pause
  exit /b 1
)

node "%~dp0scripts\build-electron.mjs" %*
if errorlevel 1 (
  echo.
  echo [ERROR] Build failed. Review the output above.
  pause
  exit /b 1
)

echo.
echo Artifacts ready in electron\dist-installer\
pause
exit /b 0
