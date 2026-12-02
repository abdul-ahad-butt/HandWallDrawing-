@echo off
setlocal enabledelayedexpansion
echo ============================================
echo   HandWall - AI Virtual 3D Handwriting
echo ============================================
echo.

:: Check for Python
python --version >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Python not found. Please install Python 3.11+
    pause
    exit /b 1
)

:: Check for Node
node --version >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Node.js not found. Please install Node.js 18+
    pause
    exit /b 1
)

cd /d "%~dp0"

:: Setup backend venv if not exists
if not exist "backend\.venv" (
    echo [1/4] Creating Python virtual environment...
    python -m venv backend\.venv
)

:: Check if fastapi already installed in venv
backend\.venv\Scripts\python.exe -c "import fastapi, mediapipe, cv2" >nul 2>&1
if errorlevel 1 (
    echo [2/4] Installing backend dependencies...
    backend\.venv\Scripts\pip install -r backend\requirements.txt --quiet
) else (
    echo [2/4] Backend dependencies ready.
)

:: Install frontend deps if needed
if not exist "frontend\node_modules" (
    echo [3/4] Installing frontend dependencies...
    cd frontend
    call npm install --silent
    cd ..
) else (
    echo [3/4] Frontend dependencies ready.
)

:: Choose backend port (8000 if free, else 8001)
set BACKEND_PORT=8000
netstat -ano | findstr /R "127\.0\.0\.1:8000 .*LISTENING 0\.0\.0\.0:8000 .*LISTENING" >nul 2>&1
if not errorlevel 1 (
    echo [WARN] Port 8000 is occupied by another process. Using port 8001 for HandWall backend.
    set BACKEND_PORT=8001
)

echo [4/4] Starting servers...
echo.
echo   Frontend:  http://localhost:5173
echo   Backend:   http://localhost:%BACKEND_PORT%
echo   Health:    http://localhost:%BACKEND_PORT%/api/health
echo   WebSocket: ws://localhost:5173/ws/tracking
echo.
echo Press Ctrl+C to stop the frontend server (close the backend window to stop backend).
echo.

:: Start backend in background
start "HandWall Backend" /min cmd /c "cd /d "%~dp0backend" && .\.venv\Scripts\python -m uvicorn app.main:app --host 0.0.0.0 --port %BACKEND_PORT%"

:: Wait a moment for backend to start
timeout /t 3 /nobreak >nul

:: Start frontend proxying to %BACKEND_PORT%
set VITE_BACKEND_PORT=%BACKEND_PORT%
cd frontend
npm run dev -- --port 5173

pause
