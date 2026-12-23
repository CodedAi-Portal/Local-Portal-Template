@echo off
setlocal EnableDelayedExpansion
cd /d "%~dp0"

echo.
echo  =========================================================
echo   CodedAI Local Room — Create a Fresh Separate Room
echo  =========================================================
echo.
echo  This copies a clean blank room into a new folder beside
echo  this one (never copying your private data/, workspace/,
echo  or .env from this folder).
echo.

set /p "ROOM_FOLDER=New folder name (e.g. my-second-room): "
if "%ROOM_FOLDER%"=="" (
  echo Cancelled.
  pause
  exit /b 1
)

set /p "ROOM_PORT=Port number [default 3457]: "
if "%ROOM_PORT%"=="" set "ROOM_PORT=3457"

for %%I in ("..") do set "PARENT_DIR=%%~fI"
set "TARGET_DIR=%PARENT_DIR%\%ROOM_FOLDER%"

if exist "%TARGET_DIR%" (
  echo.
  echo  A folder already exists at: "%TARGET_DIR%"
  echo  Choose a different name and try again.
  pause
  exit /b 1
)

mkdir "%TARGET_DIR%"
xcopy "src" "%TARGET_DIR%\src" /E /I /Q >nul
xcopy "public" "%TARGET_DIR%\public" /E /I /Q >nul
copy /Y "package.json" "%TARGET_DIR%\" >nul
copy /Y ".gitignore" "%TARGET_DIR%\" >nul
copy /Y ".env.example" "%TARGET_DIR%\" >nul
copy /Y "Start-Room.bat" "%TARGET_DIR%\" >nul
copy /Y "start.command" "%TARGET_DIR%\" >nul
copy /Y "Create-New-Room.bat" "%TARGET_DIR%\" >nul
copy /Y "Update-Room.bat" "%TARGET_DIR%\" >nul
copy /Y "update.command" "%TARGET_DIR%\" >nul
copy /Y "README.md" "%TARGET_DIR%\" >nul

(
  echo PORT=%ROOM_PORT%
  echo # Uncomment below ONLY if you want phone/Wi-Fi access (set a PIN in Settings first):
  echo # ALLOW_LAN=1
) > "%TARGET_DIR%\.env"

echo.
echo  Done! Created your fresh room at:
echo    "%TARGET_DIR%"
echo  Configured for: http://localhost:%ROOM_PORT%
echo.

set "MAKE_SC=Y"
set /p "MAKE_SC=Create a Desktop shortcut for '%ROOM_FOLDER%' too? [Y/n]: "
if /I not "%MAKE_SC%"=="n" if /I not "%MAKE_SC%"=="no" (
  set "CODEDAI_SC_LABEL=Start %ROOM_FOLDER%"
  set "CODEDAI_SC_TARGET=%TARGET_DIR%\Start-Room.bat"
  set "CODEDAI_SC_DIR=%TARGET_DIR%"
  powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$ws=New-Object -ComObject WScript.Shell; $d=[Environment]::GetFolderPath('Desktop'); if(-not $d){$d=$ws.SpecialFolders.Item('Desktop')}; if(-not $d -and $env:USERPROFILE){$od=Join-Path $env:USERPROFILE 'OneDrive\Desktop'; $ld=Join-Path $env:USERPROFILE 'Desktop'; if(Test-Path $od){$d=$od}elseif(Test-Path $ld){$d=$ld}}; $s=$ws.CreateShortcut((Join-Path $d ($env:CODEDAI_SC_LABEL + '.lnk'))); $s.TargetPath=$env:CODEDAI_SC_TARGET; $s.WorkingDirectory=$env:CODEDAI_SC_DIR; $s.Description=$env:CODEDAI_SC_LABEL; $s.IconLocation='shell32.dll,43'; $s.Save(); Write-Host ('  Desktop shortcut created: ' + $env:CODEDAI_SC_LABEL + '.lnk')"
)

echo.
echo  Open that folder (or double-click the Desktop shortcut) to set it up!
echo.
pause
