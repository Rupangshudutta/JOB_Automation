@echo off
rem Nana: one click starts everything. Double-click this file, or run start-nana.bat in a terminal.
rem It first stops anything left from an earlier run, so a worker with old settings never lingers.
setlocal EnableExtensions
title Nana launcher
cd /d "%~dp0"

echo.
echo  ===================  Nana: starting  ===================
echo.

rem ---- 0. Tools Nana needs ----
where docker >nul 2>&1 || (echo  [X] Docker is not installed or not on PATH. & goto fail)
where npm >nul 2>&1 || (echo  [X] Node.js / npm is not installed or not on PATH. & goto fail)
where uv >nul 2>&1 || (echo  [X] uv is not installed or not on PATH. & goto fail)
if not exist ".env" (copy ".env.example" ".env" >nul & echo  [i] Created .env from .env.example. Check its settings.)

rem ---- 1. Stop old Nana processes ----
echo  [1/5] Stopping anything left from an earlier run...
call "%~dp0stop-nana.bat" quiet

rem ---- 2. Docker and PostgreSQL ----
echo  [2/5] Starting the database...
docker info >nul 2>&1 && goto docker_ok
echo        Docker is not running; starting Docker Desktop (the first start can take a minute)...
if exist "%ProgramFiles%\Docker\Docker\Docker Desktop.exe" start "" "%ProgramFiles%\Docker\Docker\Docker Desktop.exe"
set /a tries=0
:wait_docker
timeout /t 3 /nobreak >nul
docker info >nul 2>&1 && goto docker_ok
set /a tries+=1
if %tries% geq 60 (echo  [X] Docker did not start in 3 minutes. Open Docker Desktop yourself, then run this again. & goto fail)
goto wait_docker
:docker_ok
docker compose -f infra\docker-compose.yml up -d >nul 2>&1 || (echo  [X] Could not start the PostgreSQL container. Run: docker compose -f infra\docker-compose.yml up -d & goto fail)
set /a tries=0
:wait_db
set "DBSTATE="
for /f %%s in ('docker inspect -f "{{.State.Health.Status}}" nana-postgres 2^>nul') do set "DBSTATE=%%s"
if "%DBSTATE%"=="healthy" goto db_ok
set /a tries+=1
if %tries% geq 45 (echo  [X] PostgreSQL did not become healthy. Check: docker logs nana-postgres & goto fail)
timeout /t 2 /nobreak >nul
goto wait_db
:db_ok
echo        PostgreSQL is ready on 127.0.0.1:5433.

rem ---- 3. Dependencies (first run only) and database migrations ----
echo  [3/5] Checking dependencies and the database schema...
if not exist "apps\api\node_modules" (pushd apps\api & call npm ci & popd)
if not exist "apps\web\node_modules" (pushd apps\web & call npm ci & popd)
pushd apps\api
call npm run migrate --silent || (popd & echo  [X] Database migration failed; see the message above. & goto fail)
popd

rem ---- 4. API, worker and review screen, each in its own window ----
echo  [4/5] Opening the API, worker and web windows...
start "Nana API" /d "%~dp0apps\api" cmd /k "npm run dev"
start "Nana Worker" /d "%~dp0agents" cmd /k "uv run nana worker"
start "Nana Web" /d "%~dp0apps\web" cmd /k "npm start"

rem ---- 5. Wait until the review screen answers, then open it ----
echo  [5/5] Waiting for the review screen (up to 2 minutes)...
set /a tries=0
:wait_web
timeout /t 3 /nobreak >nul
curl -s -o nul http://127.0.0.1:4200/ && goto web_ok
set /a tries+=1
if %tries% geq 40 (echo  [!] The web window is slow to start; look at the "Nana Web" window for errors. & goto done)
goto wait_web
:web_ok
curl -s -o nul http://127.0.0.1:3000/api/health || echo  [!] The API is not answering yet; look at the "Nana API" window.
start "" http://127.0.0.1:4200/

:done
echo.
echo  Nana is running:
echo    Review screen  http://127.0.0.1:4200/   (opened in your browser)
echo    API            http://127.0.0.1:3000/api/health
echo    Worker         the "Nana Worker" window shows what the agents are doing
echo.
echo  To stop everything: double-click stop-nana.bat (the database keeps running in Docker).
echo  This window closes in 15 seconds.
timeout /t 15 >nul
exit /b 0

:fail
echo.
echo  Nana did not start. Fix the problem above and run start-nana.bat again.
pause
exit /b 1
