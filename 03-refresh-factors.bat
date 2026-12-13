@echo off
setlocal
set "PYTHONUTF8=1"
pushd "%~dp0"
python -u scripts\refresh_factors.py %*
set "factorRefreshExit=%errorlevel%"
popd
if "%~1"=="" pause
exit /b %factorRefreshExit%
