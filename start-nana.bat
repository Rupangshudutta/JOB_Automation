@echo off
rem Runs Find jobs and Nana on this computer, for testing only. The live site does not need it.
rem Double-click this file. To stop, close the window.
setlocal
title Nana (local test)
cd /d "%~dp0finder"
where node >nul 2>&1 || (echo. & echo  Node.js is not installed. Get version 22 or newer from https://nodejs.org, then run this again. & pause & exit /b 1)
node scripts\local.mjs
pause
