"""
Unit + Integration tests for HandWall backend.
Run: pytest backend/tests/test_vision_and_api.py -v
"""
import json
import math
import os
import sys

import numpy as np
import pytest

# Ensure app is importable
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from app.config import settings
from app.vision.gesture_engine import GestureEngine, classify_hand_shape
from app.vision.one_euro_filter import OneEuroFilter, OneEuroFilter3D
from app.vision.tracker import HandTracker


@pytest.fixture(autouse=True)
def isolated_db(tmp_path, monkeypatch):
    """Use an isolated temporary SQLite database per test run."""
    db_file = str(tmp_path / "test_handwall.db")
    monkeypatch.setattr(settings, "db_path", db_file)


# ---------------------------------------------------------------------------
# Realistic 3D synthetic hand builders (upright, 45°-tilted, left/right)
# ---------------------------------------------------------------------------

def _rotate_hand_2d(lms, angle_deg: float):
    """Rotate 21 landmarks in the XY plane around the wrist (landmark 0)."""
    rad = math.radians(angle_deg)
    c, s = math.cos(rad), math.sin(rad)
    wx, wy = lms[0]["x"], lms[0]["y"]
    out = []
    for p in lms:
        dx, dy = p["x"] - wx, p["y"] - wy
        out.append({
            "x": wx + dx * c - dy * s,
            "y": wy + dx * s + dy * c,
            "z": p["z"],
        })
    return out


def _mirror_hand_x(lms):
    """Mirror 21 landmarks horizontally across x=0.5 (right <-> left hand)."""
    return [{"x": 1.0 - p["x"], "y": p["y"], "z": p["z"]} for p in lms]


def _make_landmarks(scenario: str, tilt_deg: float = 0.0, mirror_x: bool = False):
    """Generate anatomically realistic 21-landmark 3D arrays."""
    lms = [{"x": 0.5, "y": 0.7, "z": 0.0} for _ in range(21)]
    lms[0] = {"x": 0.50, "y": 0.85, "z": 0.0}  # wrist

    # Finger chains: (mcp_x, mcp_y, extended?)
    def set_finger(base_idx, x, mcp_y, extended: bool):
        lms[base_idx] = {"x": x, "y": mcp_y, "z": 0.0}  # MCP
        if extended:
            lms[base_idx + 1] = {"x": x, "y": mcp_y - 0.07, "z": 0.0}  # PIP
            lms[base_idx + 2] = {"x": x, "y": mcp_y - 0.14, "z": 0.0}  # DIP
            lms[base_idx + 3] = {"x": x, "y": mcp_y - 0.21, "z": 0.0}  # TIP
        else:
            # Curled forward into palm (angle < 90 deg at PIP, tip near MCP)
            lms[base_idx + 1] = {"x": x, "y": mcp_y - 0.04, "z": -0.05}
            lms[base_idx + 2] = {"x": x, "y": mcp_y + 0.01, "z": -0.04}
            lms[base_idx + 3] = {"x": x, "y": mcp_y + 0.03, "z": -0.01}

    # Thumb (1,2,3,4)
    def set_thumb(extended: bool):
        lms[1] = {"x": 0.44, "y": 0.79, "z": 0.0}
        lms[2] = {"x": 0.40, "y": 0.73, "z": 0.0}
        if extended:
            lms[3] = {"x": 0.34, "y": 0.68, "z": 0.0}
            lms[4] = {"x": 0.28, "y": 0.63, "z": 0.0}
        else:
            # Tucked toward center of palm
            lms[3] = {"x": 0.45, "y": 0.71, "z": -0.03}
            lms[4] = {"x": 0.51, "y": 0.71, "z": -0.04}

    if scenario == "DRAW_3D":
        set_thumb(False)
        set_finger(5, 0.43, 0.65, True)
        set_finger(9, 0.49, 0.64, False)
        set_finger(13, 0.55, 0.65, False)
        set_finger(17, 0.60, 0.67, False)
    elif scenario == "HOVER":
        set_thumb(False)
        set_finger(5, 0.43, 0.65, True)
        set_finger(9, 0.49, 0.64, True)
        set_finger(13, 0.55, 0.65, False)
        set_finger(17, 0.60, 0.67, False)
    elif scenario == "SWITCH_COLOR":
        set_thumb(False)
        set_finger(5, 0.43, 0.65, True)
        set_finger(9, 0.49, 0.64, True)
        set_finger(13, 0.55, 0.65, True)
        set_finger(17, 0.60, 0.67, False)
    elif scenario == "UNDO_STROKE":
        set_thumb(True)
        set_finger(5, 0.43, 0.65, True)
        set_finger(9, 0.49, 0.64, True)
        set_finger(13, 0.55, 0.65, True)
        set_finger(17, 0.60, 0.67, True)
    elif scenario == "CLEAR_CANVAS":
        set_thumb(False)
        set_finger(5, 0.43, 0.65, False)
        set_finger(9, 0.49, 0.64, False)
        set_finger(13, 0.55, 0.65, False)
        set_finger(17, 0.60, 0.67, False)
    elif scenario == "ORBIT_3D":
        # OK-pinch: thumb tip + index tip touching, middle/ring/pinky extended
        set_finger(5, 0.43, 0.65, False)
        set_finger(9, 0.49, 0.64, True)
        set_finger(13, 0.55, 0.65, True)
        set_finger(17, 0.60, 0.67, True)
        lms[1] = {"x": 0.44, "y": 0.79, "z": 0.0}
        lms[2] = {"x": 0.41, "y": 0.72, "z": 0.0}
        lms[3] = {"x": 0.42, "y": 0.66, "z": -0.02}
        lms[4] = {"x": 0.44, "y": 0.60, "z": -0.03}
        lms[6] = {"x": 0.43, "y": 0.60, "z": -0.02}
        lms[7] = {"x": 0.44, "y": 0.59, "z": -0.03}
        lms[8] = {"x": 0.445, "y": 0.605, "z": -0.03}

    if tilt_deg != 0.0:
        lms = _rotate_hand_2d(lms, tilt_deg)
    if mirror_x:
        lms = _mirror_hand_x(lms)
    return lms


# ---------------------------------------------------------------------------
# One-Euro Filter tests
# ---------------------------------------------------------------------------

class TestOneEuroFilter:
    def test_passthrough_on_first_sample(self):
        f = OneEuroFilter()
        assert f.filter(5.0) == 5.0

    def test_smoothing_reduces_noise(self):
        import random
        random.seed(42)
        f = OneEuroFilter(min_cutoff=1.0, beta=0.0)
        true_val = 0.5
        noisy = [true_val + random.gauss(0, 0.1) for _ in range(60)]
        filtered = [f.filter(v, timestamp=i / 30.0) for i, v in enumerate(noisy)]

        def variance(lst):
            m = sum(lst) / len(lst)
            return sum((x - m) ** 2 for x in lst) / len(lst)

        assert variance(filtered) < variance(noisy)

    def test_filter_converges_near_true_value(self):
        f = OneEuroFilter(min_cutoff=2.0, beta=0.1)
        result = 0.0
        for i in range(100):
            result = f.filter(1.0, timestamp=i / 30.0)
        assert abs(result - 1.0) < 0.05

    def test_reset_reinitializes(self):
        f = OneEuroFilter()
        f.filter(10.0, timestamp=0.0)
        f.reset()
        assert f.filter(0.0, timestamp=1.0) == 0.0

    def test_3d_filter_and_micro_deadzone(self):
        f3d = OneEuroFilter3D(min_cutoff=1.2, beta=0.04, deadzone=0.0025)
        x, y, z = f3d.filter(0.5, 0.3, -0.1, timestamp=0.0)
        assert (x, y, z) == pytest.approx((0.5, 0.3, -0.1))
        # Tiny micro-jitter below deadzone should hold steady
        x2, y2, z2 = f3d.filter(0.5008, 0.3006, -0.1004, timestamp=0.033)
        assert (x2, y2, z2) == pytest.approx((0.5, 0.3, -0.1))


# ---------------------------------------------------------------------------
# Rotation-invariant, Left/Right-hand Gesture Classification tests
# ---------------------------------------------------------------------------

class TestGestureClassifier:
    @pytest.mark.parametrize(
        "scenario",
        ["DRAW_3D", "HOVER", "ORBIT_3D", "SWITCH_COLOR", "UNDO_STROKE", "CLEAR_CANVAS"],
    )
    def test_upright_right_hand(self, scenario):
        result = classify_hand_shape(_make_landmarks(scenario))
        assert result["gesture"] == scenario
        assert result["confidence"] > 0.85

    @pytest.mark.parametrize(
        "scenario",
        ["DRAW_3D", "HOVER", "ORBIT_3D", "SWITCH_COLOR", "UNDO_STROKE", "CLEAR_CANVAS"],
    )
    def test_tilted_45_deg_hand(self, scenario):
        result = classify_hand_shape(_make_landmarks(scenario, tilt_deg=45.0))
        assert result["gesture"] == scenario

    @pytest.mark.parametrize(
        "scenario",
        ["DRAW_3D", "HOVER", "ORBIT_3D", "SWITCH_COLOR", "UNDO_STROKE", "CLEAR_CANVAS"],
    )
    def test_left_hand_mirrored(self, scenario):
        result = classify_hand_shape(_make_landmarks(scenario, mirror_x=True))
        assert result["gesture"] == scenario

    def test_finger_states_and_pinch_ratio_present(self):
        res = classify_hand_shape(_make_landmarks("DRAW_3D"))
        assert res["finger_states"] == [False, True, False, False, False]
        assert res["pinch_ratio"] > 0.45

        res_palm = classify_hand_shape(_make_landmarks("UNDO_STROKE"))
        assert res_palm["finger_states"] == [True, True, True, True, True]

    def test_empty_landmarks(self):
        result = classify_hand_shape([])
        assert result["gesture"] == "IDLE"
        assert result["finger_states"] == [False, False, False, False, False]


# ---------------------------------------------------------------------------
# Gesture Engine Hysteresis, Velocity Gate & Cooldown tests
# ---------------------------------------------------------------------------

class TestGestureEngine:
    def test_draw_3d_requires_confirmation_and_has_140ms_hysteresis(self):
        engine = GestureEngine()
        state = engine.update("DRAW_3D", 0.96, timestamp=0.0)
        assert state["gesture"] != "DRAW_3D"
        state = engine.update("DRAW_3D", 0.96, timestamp=0.033)
        assert state["gesture"] == "DRAW_3D"

        # Brief occlusion (< 140ms) keeps DRAW_3D active
        state = engine.update("HOVER", 0.91, timestamp=0.100)
        assert state["gesture"] == "DRAW_3D"
        # Still inside 140ms grace window (110ms elapsed)
        state = engine.update("HOVER", 0.91, timestamp=0.210)
        assert state["gesture"] == "DRAW_3D"
        # After 140ms grace expires (150ms elapsed), lifts pen cleanly to HOVER
        state = engine.update("HOVER", 0.91, timestamp=0.250)
        assert state["gesture"] == "HOVER"

    def test_orbit_3d_pinch_hysteresis_band(self):
        engine = GestureEngine()
        lms = _make_landmarks("ORBIT_3D")
        st = engine.classify_and_update(lms, timestamp=0.0)
        assert st["gesture"] == "ORBIT_3D"
        assert engine.is_pinching is True

        # Slightly relax pinch into hysteresis band (0.36 < ratio <= 0.48)
        palm_scale = math.dist(
            (lms[0]["x"], lms[0]["y"], lms[0]["z"]),
            (lms[9]["x"], lms[9]["y"], lms[9]["z"]),
        )
        lms_band = [dict(p) for p in lms]
        lms_band[8]["x"] = lms_band[4]["x"] + palm_scale * 0.42
        lms_band[8]["y"] = lms_band[4]["y"]
        lms_band[8]["z"] = lms_band[4]["z"]
        st_band = engine.classify_and_update(lms_band, timestamp=0.033)
        assert st_band["gesture"] == "ORBIT_3D"
        assert engine.is_pinching is True

        # Release beyond 0.48 exits pinch
        lms_open = [dict(p) for p in lms]
        lms_open[8]["x"] = lms_open[4]["x"] + palm_scale * 0.65
        st_exit = engine.classify_and_update(lms_open, timestamp=0.066)
        assert engine.is_pinching is False
        assert st_exit["gesture"] != "ORBIT_3D"

    def test_velocity_gate_blocks_undo_and_clear_while_waving(self):
        engine = GestureEngine()
        triggers_undo = []
        triggers_clear = []
        t = 0.0
        # Rapidly wave open palm across screen (velocity >> 0.18 palm_scale/s)
        for i in range(40):
            t += 0.03
            x_wave = 0.2 + (i % 6) * 0.12
            st = engine.update(
                "UNDO_STROKE", 0.94, timestamp=t, hand_center=(x_wave, 0.8, 0.0), palm_scale=0.2
            )
            if st["trigger_event"]:
                triggers_undo.append(st["trigger_event"])
        assert triggers_undo == []

        engine.reset()
        t = 0.0
        for i in range(55):
            t += 0.03
            x_wave = 0.2 + (i % 6) * 0.12
            st = engine.update(
                "CLEAR_CANVAS", 0.95, timestamp=t, hand_center=(x_wave, 0.8, 0.0), palm_scale=0.2
            )
            if st["trigger_event"]:
                triggers_clear.append(st["trigger_event"])
        assert triggers_clear == []

    def test_steady_hold_triggers_switch_undo_and_clear(self):
        engine = GestureEngine()
        # SWITCH_COLOR (600ms)
        triggers = []
        t = 0.0
        for _ in range(30):
            t += 0.03
            st = engine.update("SWITCH_COLOR", 0.91, timestamp=t)
            if st["trigger_event"]:
                triggers.append(st["trigger_event"])
        assert triggers == ["SWITCH_COLOR"]

        # Steady UNDO_STROKE (800ms) after cooldown
        engine.reset()
        triggers = []
        t = 0.0
        for _ in range(35):
            t += 0.03
            st = engine.update(
                "UNDO_STROKE", 0.94, timestamp=t, hand_center=(0.5, 0.85, 0.0), palm_scale=0.2
            )
            if st["trigger_event"]:
                triggers.append(st["trigger_event"])
        assert triggers == ["UNDO_STROKE"]

        # Steady CLEAR_CANVAS (1200ms)
        engine.reset()
        triggers = []
        t = 0.0
        for _ in range(50):
            t += 0.03
            st = engine.update(
                "CLEAR_CANVAS", 0.95, timestamp=t, hand_center=(0.5, 0.85, 0.0), palm_scale=0.2
            )
            if st["trigger_event"]:
                triggers.append(st["trigger_event"])
        assert triggers == ["CLEAR_CANVAS"]

    def test_cooldown_prevents_double_fire(self):
        engine = GestureEngine()
        trigger_count = 0
        t = 0.0
        for _ in range(55):
            t += 0.025
            state = engine.update("SWITCH_COLOR", 0.9, timestamp=t)
            if state["trigger_event"] == "SWITCH_COLOR":
                trigger_count += 1
        assert trigger_count == 1


# ---------------------------------------------------------------------------
# Lazy MJPEG Subscriber Gating test
# ---------------------------------------------------------------------------

class TestLazyMjpegGating:
    def test_zero_encoding_overhead_when_no_subscribers(self):
        t = HandTracker()
        dummy_frame = np.zeros((480, 640, 3), dtype=np.uint8)
        t._latest_viz_frame = dummy_frame
        t._latest_viz_seq = 1

        # 0 subscribers -> get_mjpeg_frame returns None and does NOT encode
        assert t.active_video_clients == 0
        assert t.get_mjpeg_frame() is None
        assert t.mjpeg_encode_count == 0

        # Subscribe 1 client -> encodes frame once, caches same seq
        t.register_video_client()
        assert t.active_video_clients == 1
        frame_bytes = t.get_mjpeg_frame()
        assert frame_bytes is not None and len(frame_bytes) > 100
        assert t.mjpeg_encode_count == 1
        # Same seq returns cached bytes without extra encode
        t.get_mjpeg_frame()
        assert t.mjpeg_encode_count == 1

        # Unsubscribe -> stops encoding again
        t.unregister_video_client()
        assert t.active_video_clients == 0
        t._latest_viz_seq = 2
        assert t.get_mjpeg_frame() is None
        assert t.mjpeg_encode_count == 1


# ---------------------------------------------------------------------------
# FastAPI REST + Settings Propagation + WebSocket tests
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_health_endpoint():
    from httpx import AsyncClient, ASGITransport
    from app.main import app

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.get("/api/health")
    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "ok"
    assert "camera_active" in data
    assert "tracking_fps" in data
    assert "active_video_clients" in data


@pytest.mark.asyncio
async def test_settings_propagation():
    from httpx import AsyncClient, ASGITransport
    from app.main import app
    from app.vision.tracker import tracker

    # Ensure at least one filter bank exists so propagation can be inspected directly
    tracker._smooth_hand(0, _make_landmarks("DRAW_3D"), 1.0)

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        resp = await client.patch("/api/settings", json={
            "one_euro_min_cutoff": 0.85,
            "one_euro_beta": 0.025,
            "pinch_threshold": 0.31,
            "low_light_boost": False,
        })
        assert resp.status_code == 200
        body = resp.json()
        assert body["updated"] is True
        assert tracker._filters[0][0].x.min_cutoff == pytest.approx(0.85)
        assert tracker._filters[0][0].x.beta == pytest.approx(0.025)
        assert tracker._gesture_engine.pinch_threshold == pytest.approx(0.31)
        assert settings.low_light_boost is False

        # Restore defaults
        await client.patch("/api/settings", json={
            "one_euro_min_cutoff": 1.2,
            "one_euro_beta": 0.04,
            "pinch_threshold": 0.36,
            "low_light_boost": True,
        })


@pytest.mark.asyncio
async def test_sessions_crud():
    from httpx import AsyncClient, ASGITransport
    from app.main import app

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        create_resp = await client.post("/api/sessions", json={
            "name": "Test Session",
            "strokes": [
                {
                    "id": "s-1",
                    "color": "#00F0FF",
                    "points": [{"x": 0.0, "y": 0.0, "z": 0.0}, {"x": 0.5, "y": 0.5, "z": 0.1}],
                    "brush_size": 0.05,
                    "created_at": 1732980000000,
                }
            ],
        })
        assert create_resp.status_code == 201
        session_id = create_resp.json()["id"]

        list_resp = await client.get("/api/sessions")
        assert list_resp.status_code == 200
        assert session_id in [s["id"] for s in list_resp.json()]

        get_resp = await client.get(f"/api/sessions/{session_id}")
        assert get_resp.status_code == 200
        assert get_resp.json()["name"] == "Test Session"

        patch_resp = await client.patch(f"/api/sessions/{session_id}", json={"name": "Renamed"})
        assert patch_resp.status_code == 200
        assert patch_resp.json()["name"] == "Renamed"

        del_resp = await client.delete(f"/api/sessions/{session_id}")
        assert del_resp.status_code == 200
        assert del_resp.json()["deleted"] is True

        get404 = await client.get(f"/api/sessions/{session_id}")
        assert get404.status_code == 404


def test_ws_tracking_valid_json():
    from starlette.testclient import TestClient
    from app.main import app

    with TestClient(app) as client:
        with client.websocket_connect("/ws/tracking") as ws:
            packet = json.loads(ws.receive_text())
            for key in (
                "timestamp",
                "fps",
                "camera_active",
                "hand_detected",
                "gesture",
                "gesture_confidence",
                "hold_progress",
                "trigger_event",
                "cursor_3d",
                "orbit_delta",
                "zoom_delta",
                "landmarks",
                "finger_states",
                "pinch_ratio",
            ):
                assert key in packet
            assert len(packet["finger_states"]) == 5


@pytest.mark.asyncio
async def test_lazy_camera_default_and_lifecycle_endpoints(monkeypatch):
    """Ensure local OpenCV webcam does NOT auto-lock on startup and /api/camera/start|stop work."""
    from httpx import AsyncClient, ASGITransport
    from app.main import app
    from app.vision.tracker import tracker

    assert settings.auto_start_local_camera is False

    class _DummyCap:
        def __init__(self):
            self.released = False

        def isOpened(self):
            return True

        def set(self, prop, val):
            return True

        def read(self):
            return True, np.zeros((480, 640, 3), dtype=np.uint8)

        def release(self):
            self.released = True

    dummy_cap = _DummyCap()
    monkeypatch.setattr("app.vision.tracker.cv2.VideoCapture", lambda *args, **kwargs: dummy_cap)

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        start_resp = await client.post("/api/camera/start")
        assert start_resp.status_code == 200
        start_body = start_resp.json()
        assert start_body["enabled"] is True
        assert start_body["camera_active"] is True

        stop_resp = await client.post("/api/camera/stop")
        assert stop_resp.status_code == 200
        stop_body = stop_resp.json()
        assert stop_body["enabled"] is False
        assert stop_body["camera_active"] is False

    assert dummy_cap.released is True
    tracker.stop()
