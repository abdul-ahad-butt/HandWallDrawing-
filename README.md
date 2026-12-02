# HandWall — AI Virtual 3D Handwriting System

> Write glowing neon strokes in mid-air using your hand, in real-time 3D.

![HandWall](https://img.shields.io/badge/HandWall-1.0.0-00F0FF?style=for-the-badge)
![Python](https://img.shields.io/badge/Python-3.11+-blue?style=flat-square)
![React](https://img.shields.io/badge/React-18-61DAFB?style=flat-square)
![Three.js](https://img.shields.io/badge/Three.js-r170-black?style=flat-square)

## ✨ Features

- 🖐️ **Real-time hand tracking** at 30–60 FPS via MediaPipe + OpenCV
- 🌊 **Volumetric neon 3D strokes** rendered with TubeGeometry + Bloom
- 🎮 **7 gesture controls**: Draw, Hover, Orbit, Switch Color, Undo, Clear, Zoom
- 🖱️ **Mouse/Trackpad fallback** — works with zero webcam (left-drag draws, right-drag orbits)
- 💾 **Session save/load** via SQLite persistence
- 📸 **HD PNG export** with preserveDrawingBuffer
- 🎨 **5 neon ink colors** + Aurora gradient preset
- 🔮 **Holographic hand rig** — real-time 21-joint 3D wireframe overlay
- ✨ **Particle trails** + shatter dissolve animations

## 🚀 Quick Start

### Windows
```bat
start.bat
```

### macOS / Linux
```bash
chmod +x start.sh
./start.sh
```

This will:
1. Create a Python 3.11 virtual environment
2. Install all backend dependencies
3. Install all frontend npm packages
4. Start FastAPI backend on `:8000`
5. Start Vite dev server on `:5173`

Then open **http://localhost:5173** in your browser.

## 📁 Project Structure

```
handwall/
├── backend/
│   ├── requirements.txt
│   └── app/
│       ├── main.py           # FastAPI + WebSocket server
│       ├── config.py         # Settings
│       ├── database.py       # SQLite CRUD
│       ├── models.py         # Pydantic schemas
│       └── vision/
│           ├── one_euro_filter.py   # Adaptive signal smoothing
│           ├── gesture_engine.py    # Gesture state machine
│           └── tracker.py           # OpenCV + MediaPipe tracker
└── frontend/
    └── src/
        ├── components/canvas/   # Three.js 3D scene components
        ├── components/hud/      # HUD overlay components
        ├── hooks/               # WebSocket client hook
        ├── store/               # Zustand state
        └── types/               # TypeScript interfaces
```

## 🤚 Gesture Guide

| Gesture | Hand Pose | Action |
|---------|-----------|--------|
| ✏️ Draw | Index finger extended | Draw 3D neon stroke |
| 👆 Hover | Index + Middle (peace) | Lift pen, move cursor |
| 🔄 Orbit | Thumb + Index pinch | Rotate 3D scene |
| 🎨 Switch | 3 fingers (hold 0.6s) | Cycle ink color |
| ↩️ Undo | Open palm (hold 0.8s) | Dissolve last stroke |
| 💥 Clear | Closed fist (hold 1.2s) | Shatter-clear canvas |
| 🔍 Zoom | Both hands pinching | Zoom in/out |

## 🖱️ Mouse Mode

No webcam? Enable Mouse Mode from the floating dock (🖱️ button):
- **Left-drag** → Draw 3D neon strokes
- **Right-drag / Shift+drag** → Orbit the 3D canvas
- **Scroll wheel** → Zoom in/out

## 🧪 Running Tests

```bash
cd backend
# macOS / Linux
./.venv/bin/pytest tests/test_vision_and_api.py -v
# Windows
.\.venv\Scripts\pytest tests/test_vision_and_api.py -v
```

## 🔧 Configuration

Edit `backend/app/config.py` or set environment variables with prefix `HANDWALL_`:

| Variable | Default | Description |
|----------|---------|-------------|
| `HANDWALL_CAMERA_INDEX` | `0` | Webcam device index |
| `HANDWALL_CAPTURE_FPS` | `30` | Target camera FPS |
| `HANDWALL_ONE_EURO_MIN_CUTOFF` | `1.5` | Filter smoothing (lower = smoother) |
| `HANDWALL_ONE_EURO_BETA` | `0.07` | Filter speed (higher = less lag) |

## 🛠 Troubleshooting

**MediaPipe AttributeError**: The backend auto-detects both legacy (`mp.solutions.hands`) and new Tasks API. If you see import errors, upgrade: `pip install mediapipe --upgrade`

**Camera not detected**: The app falls back to heartbeat mode and shows a status banner. Enable Mouse Mode in the HUD.

**CORS errors**: The Vite proxy forwards all `/api` and `/ws` requests to backend port 8000. If you change ports, update `vite.config.ts`.

**WebGL warnings**: The Canvas uses `preserveDrawingBuffer: true` for PNG export. This is intentional.

## 📡 API Reference

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/api/health` | GET | Server health + camera status |
| `/api/sessions` | GET | List saved sessions |
| `/api/sessions` | POST | Create new session |
| `/api/sessions/:id` | PATCH | Update session |
| `/api/sessions/:id` | DELETE | Delete session |
| `/api/video/feed` | GET | MJPEG webcam preview stream |
| `/ws/tracking` | WS | Real-time hand telemetry @ 60Hz |
| `/ws/frame-relay` | WS | Browser frame relay (fallback) |

## 📄 License

MIT © HandWall Contributors
