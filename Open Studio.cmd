@echo off
where node.exe >nul 2>nul
if errorlevel 1 (
  echo PPTimystic needs Node.js 22.13+ on the desktop PATH. Ask your installer for help.
  pause
  exit /b 1
)
node.exe "%~dp0scripts\launch-studio.mjs"
