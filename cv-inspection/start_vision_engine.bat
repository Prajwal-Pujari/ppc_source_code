@echo off
title AQS-Vision Engine (Auto-Detect USB Hub and 4-Cam mvBlueFOX)
cd /d "%~dp0"
:loop
echo ========================================================================
echo   Starting AQS-Vision System Engine on http://0.0.0.0:8050
echo   Auto-detecting all mvBlueFOX cameras across USB ports and hubs...
echo ========================================================================
"%~dp0.venv\Scripts\python.exe" vision_engine.py --port 8050 --camera bluefox:auto
echo.
echo [AQS-Vision] Engine stopped (exit code %ERRORLEVEL%). Restarting in 2 seconds...
timeout /t 2 /nobreak >nul
goto loop
