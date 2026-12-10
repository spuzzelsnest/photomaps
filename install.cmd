@echo off
rem Installs and starts photomaps on Windows. Double-click this file, or run: install.cmd [-Yes] [-Uninstall]
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1" %*
if errorlevel 1 pause
