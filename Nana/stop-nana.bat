@echo off
rem Stops Nana's API, worker(s) and review screen. PostgreSQL keeps running in Docker, with your data.
rem start-nana.bat calls this first ("quiet"), so every start begins clean.
setlocal EnableExtensions
if /i not "%~1"=="quiet" echo Stopping Nana...

rem Windows opened by start-nana.bat.
taskkill /f /t /fi "WINDOWTITLE eq Nana API*" >nul 2>&1
taskkill /f /t /fi "WINDOWTITLE eq Nana Worker*" >nul 2>&1
taskkill /f /t /fi "WINDOWTITLE eq Nana Web*" >nul 2>&1

rem Workers started by hand anywhere (uv run nana worker). nana.exe is Nana's own command.
taskkill /f /t /im nana.exe >nul 2>&1

rem Anything else still serving the API (3000) or the review screen (4200).
for /f "tokens=5" %%p in ('netstat -ano ^| findstr /r /c:":3000 .*LISTENING"') do taskkill /f /t /pid %%p >nul 2>&1
for /f "tokens=5" %%p in ('netstat -ano ^| findstr /r /c:":4200 .*LISTENING"') do taskkill /f /t /pid %%p >nul 2>&1

if /i not "%~1"=="quiet" (
  echo Nana is stopped. The database is still running in Docker.
  timeout /t 5 >nul
)
exit /b 0
