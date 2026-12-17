@echo off
setlocal
pushd "%~dp0" || exit /b 1
set "app=AirFrames"
set "program=%CD%\%app%.exe"
if exist "%program%" goto measure
set "arch=amd64"
if /I "%PROCESSOR_ARCHITECTURE%"=="ARM64" set "arch=arm64"
if /I "%PROCESSOR_ARCHITEW6432%"=="ARM64" set "arch=arm64"
set "program=%CD%\dist\desktop-windows-%arch%\%app%.exe"
if exist "%program%" goto measure
echo Preparing Windows Desktop from sources...
where py >nul 2>nul
if errorlevel 1 (
  python -X utf8 tools\build.py --desktop
) else (
  py -3 -X utf8 tools\build.py --desktop
)
if errorlevel 1 goto failed
:measure
echo Running a short Full HD encoder check...
start "" /wait "%program%" --benchmark
set "code=%ERRORLEVEL%"
set "report=%LOCALAPPDATA%\AirDsgn\%app%\benchmark.txt"
if exist "%report%" type "%report%"
echo Details: "%report%"
popd
if not "%~1"=="--quiet" pause
exit /b %code%
:failed
echo Check Python 3.10+ and Go 1.25+ in PATH.
popd
if not "%~1"=="--quiet" pause
exit /b 1
