#!/bin/bash
set -e

echo "============================================"
echo "  HandWall - AI Virtual 3D Handwriting"
echo "============================================"
echo ""

# Check dependencies
command -v python3 >/dev/null 2>&1 || { echo "[ERROR] Python 3 not found"; exit 1; }
command -v node >/dev/null 2>&1 || { echo "[ERROR] Node.js not found"; exit 1; }

cd "$(dirname "$0")"

# Create venv if needed
if [ ! -d "backend/.venv" ]; then
    echo "[1/4] Creating Python virtual environment..."
    python3 -m venv backend/.venv
fi

# Install backend deps
echo "[2/4] Installing backend dependencies..."
backend/.venv/bin/pip install -r backend/requirements.txt --quiet

# Install frontend deps if needed
if [ ! -d "frontend/node_modules" ]; then
    echo "[3/4] Installing frontend dependencies..."
    (cd frontend && npm install --silent)
fi

echo "[4/4] Starting servers..."
echo ""
echo "  Backend:  http://localhost:8000"
echo "  Frontend: http://localhost:5173"
echo "  WebSocket: ws://localhost:8000/ws/tracking"
echo ""
echo "Press Ctrl+C to stop both servers."
echo ""

# Start backend
(cd backend && ./.venv/bin/python -m uvicorn app.main:app --host 0.0.0.0 --port 8000 --reload) &
BACKEND_PID=$!

# Give backend a moment to start
sleep 2

# Start frontend
(cd frontend && npm run dev)

# Cleanup on exit
trap "kill $BACKEND_PID 2>/dev/null" EXIT
wait
