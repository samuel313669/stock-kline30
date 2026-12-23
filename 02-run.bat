@echo off
setlocal
set "PYTHONUTF8=1"
python "%~dp0backend\server.py" %*
exit /b %errorlevel%
