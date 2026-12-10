@echo off
rem Starts photomaps in this window (close the window or press Ctrl+C to stop it).
cd /d "%~dp0"
set "PATH=%~dp0runtime\node;%PATH%"
node server.js
pause
