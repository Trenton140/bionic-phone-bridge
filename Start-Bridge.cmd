@echo off
title Bionic Phone bridge
cd /d "%~dp0bridge"
set "NODE=%~dp0node\node.exe"
if not exist "%NODE%" set "NODE=node"
:again
"%NODE%" --no-warnings bridge.mjs --lan %*
rem 0: finished on purpose. 2: another bridge is already running. Anything else is a crash, so open it again.
if %errorlevel%==0 goto done
if %errorlevel%==2 goto done
echo The bridge stopped unexpectedly. It starts again in 10 seconds.
ping -n 11 127.0.0.1 >nul
goto again
:done
pause
