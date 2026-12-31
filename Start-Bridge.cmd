@echo off
rem For running the bridge from its source code. The installer has its own program next to the clock instead.
title Bionic Phone bridge
cd /d "%~dp0bridge"
where node >nul 2>nul || (echo Node.js is missing. Install version 22.13 or newer from https://nodejs.org & pause & exit /b 1)
node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||a===22&&b>=13?0:1)" || (echo Node.js is too old. Install version 22.13 or newer from https://nodejs.org & pause & exit /b 1)
set NODE_OPTIONS=
set /a TRIES=0
:again
node --no-warnings bridge.mjs --lan %*
if %errorlevel%==0 goto done
if %errorlevel%==2 goto done
set /a TRIES+=1
if %TRIES% geq 5 (echo The bridge keeps stopping. Look at the messages above. & goto done)
echo The bridge stopped unexpectedly. It starts again in 10 seconds.
ping -n 11 127.0.0.1 >nul
goto again
:done
pause
