@echo off
setlocal
echo ================================================
echo   Jarvis - Windows .EXE Builder
echo ================================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo [ERRO] Node.js nao encontrado. Instala Node.js LTS em https://nodejs.org e tenta novamente.
  pause
  exit /b 1
)

node "%~dp0scripts\build-electron.mjs" %*
if errorlevel 1 (
  echo.
  echo [ERRO] O build falhou. Verifica as mensagens acima.
  pause
  exit /b 1
)

echo.
pause
exit /b 0
