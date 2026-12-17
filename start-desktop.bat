@echo off
setlocal
pushd "%~dp0" || exit /b 1
where py >nul 2>nul
if errorlevel 1 (
  python -X utf8 tools\build.py --desktop --run
) else (
  py -3 -X utf8 tools\build.py --desktop --run
)
set "result=%ERRORLEVEL%"
popd
if not "%result%"=="0" (
  echo Check Python 3.10+ and Go 1.25+ in PATH.
  pause
)
exit /b %result%
