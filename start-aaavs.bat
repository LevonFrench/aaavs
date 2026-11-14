@echo off
setlocal
cd /d "%~dp0"
rem Builds and serves AAAVS on http://127.0.0.1:4300 and opens it in one Edge window on ANGLE's Direct3D 11 backend.
rem   start-aaavs.bat                  the Player (default), D3D11
rem   start-aaavs.bat studio           the Studio, D3D11, in the same window profile as the Player
rem   start-aaavs.bat <page>           any other page of the server, e.g. projector.html, D3D11
rem   start-aaavs.bat vulkan [page]    opt-in: the Player (or page) on ANGLE Vulkan, for comparison only
rem   start-aaavs.bat old-studio       the Studio in the profile the separate Studio window used before (edge-default), e.g. to
rem                                    export My AVS bank there and import it in the single window
rem D3D11 is the single backend for every view and engine. A Vulkan comparison was run and Vulkan was not adopted: only D3D11
rem has WebGPU, so the Studio, the native engine and the exact AVS GPU path run on it. Auto quality budgets one display refresh
rem and lowers the render scale before frames drop.
rem Profile: every view uses %LOCALAPPDATA%\AAAVS\edge-vulkan. The folder keeps the name from the days this window ran Vulkan: renaming
rem it would orphan the display settings, Multiview plan and other localStorage of this Edge profile (ratings and setups live on the
rem local server either way). An Edge already running on a profile ignores --use-angle, so close every AAAVS window before switching
rem between d3d11 and vulkan; this script warns when the open window runs the other backend. Leave edge://flags "Choose ANGLE graphics
rem backend" at Default in this profile: a value set there is added after the command line and overrides --use-angle.
rem With WebGPU in this window the Player's Studio link opens the Studio in place; only without an adapter (the vulkan opt-in) does the
rem server open the Studio in its own D3D11 window (tools\studio-window.mjs, profile %LOCALAPPDATA%\AAAVS\edge-default).
rem Set AAAVS_NO_BROWSER=1 to only run the server.

set "BACKEND=d3d11"
set "PROFILE=%LOCALAPPDATA%\AAAVS\edge-vulkan"
set "ARG=%~1"
if /i "%~1"=="vulkan" set "BACKEND=vulkan"
if /i "%~1"=="vulkan" set "ARG=%~2"
if /i "%~1"=="d3d11" set "ARG=%~2"
if /i "%~1"=="old-studio" set "PROFILE=%LOCALAPPDATA%\AAAVS\edge-default"
if /i "%~1"=="old-studio" set "ARG=studio"
set "PAGE=standalone.html"
if /i "%ARG%"=="studio" set "PAGE=index.html"
if not "%ARG%"=="" if /i not "%ARG%"=="player" if /i not "%ARG%"=="studio" set "PAGE=%ARG%"
rem The Studio needs WebGPU, which Edge offers only on D3D11.
if /i "%PAGE%"=="index.html" if /i "%BACKEND%"=="vulkan" echo [AAAVS] The Studio needs WebGPU, which Edge has only on D3D11: opening it on D3D11.
if /i "%PAGE%"=="index.html" set "BACKEND=d3d11"
set "URL=http://127.0.0.1:4300/%PAGE%"
set "ANGLE=--use-angle=%BACKEND%"

set "EDGE=%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"
if not exist "%EDGE%" set "EDGE=%ProgramFiles%\Microsoft\Edge\Application\msedge.exe"
set "OPEN="
if not defined AAAVS_NO_BROWSER if exist "%EDGE%" set OPEN=1
if not defined AAAVS_NO_BROWSER if not exist "%EDGE%" echo [AAAVS] Microsoft Edge was not found; open %URL% yourself.

rem One PowerShell call (each start costs seconds): exit 0 = the server already answers, 1 = it does not, plus 2 when an Edge already
rem running on this profile has the other backend (it keeps it: an Edge without --use-angle=vulkan runs D3D11). The port probe is a plain
rem TCP connect with a 500 ms limit (Test-NetConnection took 18 to 45 s on a closed port).
powershell -NoProfile -Command "$c = 1; $tcp = New-Object Net.Sockets.TcpClient; try { if ($tcp.ConnectAsync('127.0.0.1', 4300).Wait(500)) { $c = 0 } } catch {} finally { $tcp.Close() }; if ($env:OPEN) { $p = @(Get-CimInstance Win32_Process -Filter 'Name=''msedge.exe''' -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($env:PROFILE) -and -not $_.CommandLine.Contains('--type=') }); if ($p.Count) { $running = if (@($p | Where-Object { $_.CommandLine.Contains('--use-angle=vulkan') }).Count) { 'vulkan' } else { 'd3d11' }; if ($running -ne $env:BACKEND) { $c += 2 } } }; exit $c"
set "STATE=%ERRORLEVEL%"
if %STATE% GEQ 2 echo [AAAVS] An AAAVS Edge window is already open on the other backend and keeps it. Close every AAAVS window, then run this again for %BACKEND%.
set "UP="
if "%STATE%"=="0" set UP=1
if "%STATE%"=="2" set UP=1

rem Already running: just open the window.
if defined UP (
  echo [AAAVS] The server is already running on http://127.0.0.1:4300
  if defined OPEN start "" "%EDGE%" --user-data-dir="%PROFILE%" %ANGLE% --no-first-run --app="%URL%"
  exit /b 0
)

where npm >nul 2>nul
if errorlevel 1 (
  echo [AAAVS] npm was not found. Install Node.js, then run this file again.
  pause
  exit /b 1
)

rem Open the window as soon as the server answers (up to two minutes), while this window runs the build and the server.
if defined OPEN start "" /b powershell -NoProfile -WindowStyle Hidden -Command "$t=[DateTime]::Now.AddSeconds(120); while([DateTime]::Now -lt $t){ $up = $false; $tcp = New-Object Net.Sockets.TcpClient; try { $up = $tcp.ConnectAsync('127.0.0.1', 4300).Wait(500) } catch {} finally { $tcp.Close() }; if ($up) { Start-Process -FilePath $env:EDGE -ArgumentList ('--user-data-dir=\"' + $env:PROFILE + '\"'),$env:ANGLE,'--no-first-run',('--app=' + $env:URL); exit 0 }; Start-Sleep -Milliseconds 500 }"

echo [AAAVS] Building and starting http://127.0.0.1:4300 (opens %PAGE% on %BACKEND% when ready)
echo [AAAVS] Press Ctrl+C to stop the server.
echo.

call npm run dev
set "AAAVS_EXIT=%ERRORLEVEL%"

if not "%AAAVS_EXIT%"=="0" (
  echo.
  echo [AAAVS] Failed with exit code %AAAVS_EXIT%.
  pause
)

exit /b %AAAVS_EXIT%
