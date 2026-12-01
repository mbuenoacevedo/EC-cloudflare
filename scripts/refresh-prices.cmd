@echo off
cd /d "%~dp0.."
node scripts\refresh-derived.mjs
exit /b %ERRORLEVEL%
