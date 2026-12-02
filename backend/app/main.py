"""
FastAPI application — HandWall backend.
Routes: REST /api/* + WebSockets /ws/tracking + /ws/frame-relay + lazy MJPEG /api/video/feed
"""
import asyncio
import json
import logging
import time
from contextlib import asynccontextmanager

import cv2
import numpy as np
from fastapi import FastAPI, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse

from app.config import settings
from app.database import create_session, delete_session, get_session, init_db, list_sessions, update_session
from app.models import HealthResponse, SessionCreate, SessionUpdate, SettingsUpdate
from app.vision.tracker import tracker

logger = logging.getLogger(__name__)
logging.basicConfig(level=logging.INFO)


def _make_placeholder_jpeg() -> bytes:
    """Create a dark placeholder JPEG frame when no camera feed is available."""
    img = np.zeros((240, 320, 3), dtype=np.uint8)
    img[:] = (14, 7, 5)  # BGR for #05070E
    cv2.putText(
        img,
        "HANDWALL // NO CAMERA",
        (46, 124),
        cv2.FONT_HERSHEY_SIMPLEX,
        0.55,
        (255, 240, 0),
        1,
        cv2.LINE_AA,
    )
    ok, jpeg = cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, 75])
    return jpeg.tobytes() if ok else b""


_PLACEHOLDER_JPEG = _make_placeholder_jpeg()


# ---------------------------------------------------------------------------
# App lifecycle
# ---------------------------------------------------------------------------

@asynccontextmanager
async def lifespan(app: FastAPI):
    await init_db()
    tracker.start()
    logger.info("HandWall backend started")
    yield
    tracker.stop()
    logger.info("HandWall backend stopped")


app = FastAPI(title="HandWall API", version="1.1.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=r"^https?://.*",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


# ---------------------------------------------------------------------------
# REST endpoints
# ---------------------------------------------------------------------------

@app.get("/api/health", response_model=HealthResponse)
async def health():
    packet = tracker.latest_packet
    return HealthResponse(
        status="ok",
        camera_active=packet.get("camera_active", False),
        tracking_fps=packet.get("fps", 0.0),
        active_video_clients=tracker.active_video_clients,
    )


@app.post("/api/camera/start")
async def start_camera_endpoint():
    """Start local OpenCV camera capture on demand."""
    res = await asyncio.to_thread(tracker.start_camera)
    return res


@app.post("/api/camera/stop")
async def stop_camera_endpoint():
    """Stop and release local OpenCV camera capture cleanly."""
    res = await asyncio.to_thread(tracker.stop_camera)
    return res


@app.get("/api/sessions")
async def get_sessions():
    sessions = await list_sessions()
    return [s.model_dump() for s in sessions]


@app.post("/api/sessions", status_code=201)
async def create_session_endpoint(data: SessionCreate):
    session = await create_session(data)
    return session.model_dump()


@app.get("/api/sessions/{session_id}")
async def get_session_endpoint(session_id: int):
    session = await get_session(session_id)
    if not session:
        raise HTTPException(status_code=404, detail="Session not found")
    return session.model_dump()


@app.patch("/api/sessions/{session_id}")
async def update_session_endpoint(session_id: int, data: SessionUpdate):
    session = await update_session(session_id, data)
    if not session:
        raise HTTPException(status_code=404, detail="Session not found")
    return session.model_dump()


@app.delete("/api/sessions/{session_id}")
async def delete_session_endpoint(session_id: int):
    deleted = await delete_session(session_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="Session not found")
    return {"deleted": True, "id": session_id}


@app.get("/api/settings")
async def get_settings():
    return {
        "camera_index": settings.camera_index,
        "capture_fps": settings.capture_fps,
        "one_euro_min_cutoff": settings.one_euro_min_cutoff,
        "one_euro_beta": settings.one_euro_beta,
        "one_euro_d_cutoff": settings.one_euro_d_cutoff,
        "one_euro_deadzone": settings.one_euro_deadzone,
        "pinch_threshold": settings.pinch_threshold,
        "low_light_boost": settings.low_light_boost,
    }


@app.patch("/api/settings")
async def update_settings_endpoint(data: SettingsUpdate):
    if data.camera_index is not None:
        settings.camera_index = data.camera_index
    if data.capture_fps is not None:
        settings.capture_fps = data.capture_fps
    if data.one_euro_min_cutoff is not None:
        settings.one_euro_min_cutoff = data.one_euro_min_cutoff
    if data.one_euro_beta is not None:
        settings.one_euro_beta = data.one_euro_beta
    if data.one_euro_d_cutoff is not None:
        settings.one_euro_d_cutoff = data.one_euro_d_cutoff
    if data.one_euro_deadzone is not None:
        settings.one_euro_deadzone = data.one_euro_deadzone
    if data.pinch_threshold is not None:
        settings.pinch_threshold = data.pinch_threshold
    if data.low_light_boost is not None:
        settings.low_light_boost = data.low_light_boost

    tracker.update_filter_params(
        settings.one_euro_min_cutoff,
        settings.one_euro_beta,
        settings.one_euro_d_cutoff,
        settings.one_euro_deadzone,
    )
    tracker.update_gesture_params(pinch_threshold=settings.pinch_threshold)
    return {
        "updated": True,
        "one_euro_min_cutoff": settings.one_euro_min_cutoff,
        "one_euro_beta": settings.one_euro_beta,
        "pinch_threshold": settings.pinch_threshold,
        "low_light_boost": settings.low_light_boost,
    }


# ---------------------------------------------------------------------------
# Lazy MJPEG preview stream (zero CPU when unsubscribed; 18 FPS cap when active)
# ---------------------------------------------------------------------------

async def _mjpeg_generator():
    tracker.register_video_client()
    frame_interval = 1.0 / max(1, settings.mjpeg_fps)
    try:
        while True:
            payload = await asyncio.to_thread(tracker.get_mjpeg_frame)
            if payload is None:
                payload = _PLACEHOLDER_JPEG
                delay = 0.25
            else:
                delay = frame_interval

            if payload:
                yield (
                    b"--frame\r\n"
                    b"Content-Type: image/jpeg\r\n\r\n" + payload + b"\r\n"
                )
            await asyncio.sleep(delay)
    except asyncio.CancelledError:
        return
    finally:
        tracker.unregister_video_client()


@app.get("/api/video/feed")
async def video_feed():
    return StreamingResponse(
        _mjpeg_generator(),
        media_type="multipart/x-mixed-replace; boundary=frame",
        headers={
            "Cache-Control": "no-cache, no-store, must-revalidate",
            "Pragma": "no-cache",
            "X-Accel-Buffering": "no",
        },
    )


# ---------------------------------------------------------------------------
# WebSocket: primary tracking stream
# ---------------------------------------------------------------------------

class ConnectionManager:
    def __init__(self):
        self._connections: list[WebSocket] = []

    async def connect(self, ws: WebSocket):
        await ws.accept()
        self._connections.append(ws)

    def disconnect(self, ws: WebSocket):
        try:
            self._connections.remove(ws)
        except ValueError:
            pass


manager = ConnectionManager()


@app.websocket("/ws/tracking")
async def ws_tracking(websocket: WebSocket):
    await manager.connect(websocket)
    last_seq = -1
    last_heartbeat = 0.0
    try:
        while True:
            packet, seq = tracker.get_packet_with_seq()
            now_mono = time.monotonic()
            if seq != last_seq or (now_mono - last_heartbeat) >= 0.2:
                last_seq = seq
                last_heartbeat = now_mono
                packet["fps"] = round(tracker._fps, 1)
                packet["timestamp"] = int(time.time() * 1000)
                await websocket.send_text(json.dumps(packet))
            await asyncio.sleep(1 / 60)
    except WebSocketDisconnect:
        manager.disconnect(websocket)
    except Exception as e:
        logger.debug("WS tracking closed: %s", e)
        manager.disconnect(websocket)


# ---------------------------------------------------------------------------
# WebSocket: browser frame relay (fallback / LAN mobile camera)
# ---------------------------------------------------------------------------

@app.websocket("/ws/frame-relay")
async def ws_frame_relay(websocket: WebSocket):
    await websocket.accept()
    try:
        while True:
            data = await websocket.receive_bytes()
            packet = tracker.process_relay_frame(data)
            packet["fps"] = round(tracker._fps, 1)
            packet["timestamp"] = int(time.time() * 1000)
            await websocket.send_text(json.dumps(packet))
    except WebSocketDisconnect:
        pass
    except Exception as e:
        logger.debug("WS frame relay closed: %s", e)
