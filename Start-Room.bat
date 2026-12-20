@echo off
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo  Node.js is not installed yet.
  echo  Download the free LTS installer from: https://nodejs.org
  echo  Install it, then double-click Start-Room.bat again.
  echo.
  pause
  exit /b 1
)

set "ROOM_PORT=3456"
if exist ".env" (
  for /f "usebackq tokens=1,* delims==" %%A in (".env") do (
    if /I "%%A"=="PORT" set "ROOM_PORT=%%B"
  )
)

echo.
echo  Starting your private CodedAI Room on http://localhost:%ROOM_PORT% ...
echo  Keep this window open while chatting. Close it when you're done.
echo.

node src/server.mjs --open
pause
