@echo off
setlocal
set "PYTHONUTF8=1"
python -u "%~dp0scripts\refresh_factors.py" %*
set "factorRefreshExit=%errorlevel%"
if "%~1"=="" pause
exit /b %factorRefreshExit%
