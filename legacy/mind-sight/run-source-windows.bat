@echo off
REM MindSight - Run from Source (Windows)
REM Ports: Vite=55579 | Python=61188 | Electron=60207

setlocal enabledelayedexpansion

cd /d "%~dp0"

echo ==========================================
echo MindSight - Run from Source (Windows)
echo ==========================================

REM Port configuration
set VITE_PORT=55579
set PYTHON_PORT=61188
set ELECTRON_PORT=60207

REM Check Node.js
where node >nul 2>nul
if %errorlevel% neq 0 (
    echo ERROR: Node.js not found. Install Node.js 24+
    exit /b 1
)

REM Check Python
where python >nul 2>nul
if %errorlevel% neq 0 (
    echo ERROR: Python 3.11+ not found
    exit /b 1
)

REM Install dependencies if needed
if not exist "node_modules" (
    echo Installing dependencies...
    call npm install
)

REM Check Python virtual environment
if not exist "backend-python\venv" (
    echo Creating Python virtual environment...
    python -m venv backend-python\venv
    backend-python\venv\Scripts\pip install -r backend-python\requirements.txt
)

REM Start development
echo Starting MindSight development environment...
call scripts\dev.bat
