@echo off
chcp 65001 >nul
cd /d "%~dp0"
title Scruhuge
echo Starting Scruhuge at http://127.0.0.1:3000
echo Close this window to stop the server.
echo.
for /f "tokens=5" %%P in ('netstat -ano ^| findstr :3000 ^| findstr LISTENING') do taskkill /F /PID %%P >nul 2>&1
where python >nul 2>&1
if errorlevel 1 (
  echo Python was not found.
  pause
  exit /b 1
)
start "" cmd /c "timeout /t 1 /nobreak >nul & start http://127.0.0.1:3000/login.html"
python mock_server.py
if errorlevel 1 (
  echo.
  echo Server exited with an error.
  pause
)
