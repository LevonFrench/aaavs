@echo off
setlocal
cd /d "%~dp0"
set "NODE=%~dp0runtime\node.exe"
if not exist "%NODE%" set "NODE="
if not defined NODE for %%N in (node.exe) do set "NODE=%%~$PATH:N"
if not defined NODE (
  echo [AAAVS] Node.js 20.3 or newer is required. Install Node.js or supply the bundled runtime.
  pause
  exit /b 1
)
"%NODE%" -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>20||(a===20&&b>=3)?0:1)"
if errorlevel 1 (
  echo [AAAVS] Node.js 20.3 or newer is required. Found:
  "%NODE%" --version
  pause
  exit /b 1
)
set "PAGE=standalone.html"
if /i "%~1"=="studio" set "PAGE=studio-next"
set "PORT=4300"
set "AAAVS_OSC_PORT=9000"
set "URL=http://127.0.0.1:4300/%PAGE%"
set "EDGE=%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"
if not exist "%EDGE%" set "EDGE=%ProgramFiles%\Microsoft\Edge\Application\msedge.exe"
if not exist "%EDGE%" (
  echo [AAAVS] Microsoft Edge was not found. Open %URL% in a browser with WebGPU support.
  set "EDGE="
)
set "PROFILE=%LOCALAPPDATA%\AAAVS\edge"
if not exist "%PROFILE%" mkdir "%PROFILE%"
rem Reuse a running AAAVS server only after its music endpoint identifies itself.
powershell.exe -NoProfile -NonInteractive -Command "$ErrorActionPreference='SilentlyContinue';try{$r=Invoke-RestMethod -TimeoutSec 2 'http://127.0.0.1:4300/api/aaavs/music';if($r.type -eq 'music'){exit 0}}catch{};exit 1"
if errorlevel 1 (
  echo [AAAVS] Starting the local server.
  start "AAAVS Server" /b "%NODE%" tools\serve.mjs
  set "READY="
  for /L %%I in (1,1,120) do (
    powershell.exe -NoProfile -NonInteractive -Command "$ErrorActionPreference='SilentlyContinue';try{$r=Invoke-RestMethod -TimeoutSec 1 'http://127.0.0.1:4300/api/aaavs/music';if($r.type -eq 'music'){exit 0}}catch{};exit 1"
    if not errorlevel 1 set "READY=1"
    if defined READY goto :ready
    timeout /t 1 /nobreak >nul
  )
  echo [AAAVS] Server did not identify itself at /api/aaavs/music within 120 seconds.
  exit /b 1
)
:ready
if defined EDGE start "" "%EDGE%" --user-data-dir="%PROFILE%" --use-angle=d3d11 --no-first-run --autoplay-policy=no-user-gesture-required --app="%URL%"
echo [AAAVS] Running %URL% with ANGLE D3D11.
