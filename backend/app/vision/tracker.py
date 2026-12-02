"""
Decoupled 3-Stage OpenCV + MediaPipe Hand Tracker with Lazy Camera Lifecycle:
  - By default (auto_start_local_camera=False), camera hardware is NOT opened at
    startup so the Browser GPU AR engine has uncontested webcam access.
  - POST /api/camera/start acquires cv2.VideoCapture on demand and runs 320x240
    fast inference + CLAHE low-light enhancement.
  - POST /api/camera/stop releases cv2.VideoCapture immediately without deadlock.
  - Lazy On-Demand MJPEG Encoder: zero overlay drawing or JPEG encoding when
    active_video_clients == 0.
"""
import logging
import os
import tempfile
import threading
import time
import urllib.request
from typing import Any, Dict, List, Optional, Tuple

import cv2
import numpy as np

from app.config import settings
from app.vision.gesture_engine import GestureEngine, classify_hand_shape
from app.vision.one_euro_filter import OneEuroFilter3D

logger = logging.getLogger(__name__)


# ---------------------------------------------------------------------------
# MediaPipe compatibility shim
# ---------------------------------------------------------------------------

def _load_mediapipe():
    """
    Load MediaPipe hands in a version-safe way.
    Returns (hands_obj, use_tasks_api: bool)
    """
    try:
        import mediapipe as mp
        if hasattr(mp, "solutions") and hasattr(mp.solutions, "hands"):
            hands = mp.solutions.hands.Hands(
                static_image_mode=False,
                max_num_hands=2,
                model_complexity=1,
                min_detection_confidence=0.65,
                min_tracking_confidence=0.60,
            )
            logger.info(
                "MediaPipe: using solutions.hands API (v%s, model_complexity=1)",
                getattr(mp, "__version__", "unknown"),
            )
            return hands, False
    except Exception as e:
        logger.warning("Legacy MediaPipe solutions API unavailable: %s", e)

    try:
        import mediapipe as mp
        from mediapipe.tasks import python as mp_tasks
        from mediapipe.tasks.python import vision as mp_vision

        model_path = os.path.join(tempfile.gettempdir(), "hand_landmarker.task")
        if not os.path.exists(model_path):
            logger.info("Downloading MediaPipe HandLandmarker model...")
            url = (
                "https://storage.googleapis.com/mediapipe-models/"
                "hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task"
            )
            urllib.request.urlretrieve(url, model_path)

        base_opts = mp_tasks.BaseOptions(model_asset_path=model_path)
        opts = mp_vision.HandLandmarkerOptions(
            base_options=base_opts,
            running_mode=mp_vision.RunningMode.VIDEO,
            num_hands=2,
            min_hand_detection_confidence=0.65,
            min_hand_presence_confidence=0.6,
            min_tracking_confidence=0.6,
        )
        landmarker = mp_vision.HandLandmarker.create_from_options(opts)
        logger.info("MediaPipe: using Tasks API HandLandmarker (v%s)", getattr(mp, "__version__", "unknown"))
        return landmarker, True
    except Exception as e:
        logger.error("Tasks MediaPipe API failed: %s", e)

    return None, False


# ---------------------------------------------------------------------------
# MJPEG landmark overlay helpers (lazy, only called when active_video_clients > 0)
# ---------------------------------------------------------------------------

NEON_CYAN = (255, 240, 0)     # BGR
NEON_MAGENTA = (147, 46, 255)
CONNECTIONS = (
    (0, 1), (1, 2), (2, 3), (3, 4),
    (0, 5), (5, 6), (6, 7), (7, 8),
    (0, 9), (9, 10), (10, 11), (11, 12),
    (0, 13), (13, 14), (14, 15), (15, 16),
    (0, 17), (17, 18), (18, 19), (19, 20),
    (5, 9), (9, 13), (13, 17),
)


def _draw_landmarks_neon(frame: np.ndarray, landmarks: List[Dict[str, float]]) -> np.ndarray:
    h, w = frame.shape[:2]
    pts = [(int(lm["x"] * w), int(lm["y"] * h)) for lm in landmarks]
    for a, b in CONNECTIONS:
        if a < len(pts) and b < len(pts):
            cv2.line(frame, pts[a], pts[b], NEON_CYAN, 1, cv2.LINE_AA)
    for i, pt in enumerate(pts):
        color = NEON_MAGENTA if i in (4, 8, 12, 16, 20) else NEON_CYAN
        cv2.circle(frame, pt, 3, color, -1, cv2.LINE_AA)
    return frame


# ---------------------------------------------------------------------------
# Decoupled 3-Stage HandTracker with Lazy Camera API
# ---------------------------------------------------------------------------

class HandTracker:
    """
    Decoupled threaded hand tracker:
      - Camera capture is lazy (opened only when auto_start_local_camera=True
        or when start_camera() is called).
      - Runs 320x240 fast inference with CLAHE low-light boost.
      - Lazy MJPEG encoding runs only when active_video_clients > 0.
    """

    def __init__(self):
        self._grab_thread: Optional[threading.Thread] = None
        self._infer_thread: Optional[threading.Thread] = None
        self._stop_event = threading.Event()
        self._camera_stop_event = threading.Event()
        self._camera_stop_event.set()

        self._lock = threading.Lock()
        self._cam_lock = threading.Lock()
        self._mp_lock = threading.Lock()
        self._frame_cond = threading.Condition()

        self._mp_obj: Any = None
        self._use_tasks: bool = False
        self._mp_loaded: bool = False
        self._clahe = cv2.createCLAHE(clipLimit=2.5, tileGridSize=(4, 4))

        # Atomic raw frame slot (Stage 1 -> Stage 2)
        self._latest_raw_frame: Optional[np.ndarray] = None
        self._raw_seq: int = 0

        # Output telemetry + lazy viz state (Stage 2 -> Stage 3)
        self._latest_packet: Dict[str, Any] = self._make_idle_packet()
        self._packet_seq: int = 0
        self._latest_viz_frame: Optional[np.ndarray] = None
        self._latest_viz_hands: List[List[Dict[str, float]]] = []
        self._latest_viz_seq: int = 0
        self._cached_jpeg: Optional[bytes] = None
        self._cached_jpeg_seq: int = -1
        self._active_video_clients: int = 0
        self._mjpeg_encode_count: int = 0

        self._camera_active: bool = False
        self._camera_enabled: bool = False
        self._fps: float = 0.0
        self._last_infer_ts: Optional[float] = None
        self._last_tasks_ts: int = 0

        self._gesture_engine = GestureEngine()
        self._filters: List[List[OneEuroFilter3D]] = []
        self._prev_orbit_wrist: Optional[Tuple[float, float]] = None
        self._prev_zoom_dist: Optional[float] = None

    # -------------------------------------------------------------------------
    # Lifecycle & Lazy Camera Control
    # -------------------------------------------------------------------------

    def start(self, open_camera: Optional[bool] = None):
        """Start tracker service; only opens local webcam if open_camera or settings.auto_start_local_camera is True."""
        should_open = settings.auto_start_local_camera if open_camera is None else open_camera
        if self._infer_thread is None or not self._infer_thread.is_alive():
            self._stop_event.clear()
            self._infer_thread = threading.Thread(target=self._infer_loop, daemon=True, name="HandInference")
            self._infer_thread.start()
        if should_open:
            self.start_camera()
        logger.info("HandTracker started (auto_camera=%s)", should_open)

    def stop(self):
        self.stop_camera()
        self._stop_event.set()
        with self._frame_cond:
            self._frame_cond.notify_all()
        if self._infer_thread:
            self._infer_thread.join(timeout=2.5)
        with self._mp_lock:
            if self._mp_obj is not None:
                try:
                    self._mp_obj.close()
                except Exception:
                    pass
                self._mp_obj = None
                self._mp_loaded = False
        logger.info("HandTracker stopped")

    def start_camera(self) -> Dict[str, Any]:
        """Acquire local webcam and start grabber thread on demand."""
        with self._cam_lock:
            if self._grab_thread and self._grab_thread.is_alive():
                return {"camera_active": self._camera_active, "enabled": True}
            self._camera_enabled = True
            self._camera_stop_event.clear()
            if self._infer_thread is None or not self._infer_thread.is_alive():
                self._stop_event.clear()
                self._infer_thread = threading.Thread(target=self._infer_loop, daemon=True, name="HandInference")
                self._infer_thread.start()
            self._grab_thread = threading.Thread(target=self._grab_loop, daemon=True, name="CameraGrabber")
            self._grab_thread.start()

        # Wait briefly (up to 1.5s) for VideoCapture to report opened or failed
        deadline = time.monotonic() + 1.5
        while time.monotonic() < deadline:
            if self._camera_active or not self._camera_enabled:
                break
            time.sleep(0.05)

        return {"camera_active": self._camera_active, "enabled": self._camera_enabled}

    def stop_camera(self) -> Dict[str, Any]:
        """Release local webcam cleanly so browser getUserMedia() can use it."""
        with self._cam_lock:
            self._camera_enabled = False
            self._camera_stop_event.set()
            grab = self._grab_thread
            self._grab_thread = None

        if grab and grab.is_alive():
            grab.join(timeout=2.5)

        self._camera_active = False
        self._fps = 0.0
        self._last_infer_ts = None
        with self._lock:
            self._latest_raw_frame = None
            self._latest_viz_frame = None
            self._latest_viz_hands = []
            self._cached_jpeg = None
            packet = self._make_idle_packet()
            packet["camera_active"] = False
            self._latest_packet = packet
            self._packet_seq += 1

        logger.info("Camera released cleanly")
        return {"camera_active": False, "enabled": False}

    # -------------------------------------------------------------------------
    # Runtime settings & calibration
    # -------------------------------------------------------------------------

    def update_filter_params(
        self,
        min_cutoff: float,
        beta: float,
        d_cutoff: Optional[float] = None,
        deadzone: Optional[float] = None,
    ):
        with self._lock:
            for hand_filters in self._filters:
                for f in hand_filters:
                    f.set_params(min_cutoff, beta, d_cutoff, deadzone)

    def update_gesture_params(self, pinch_threshold: Optional[float] = None):
        if pinch_threshold is not None:
            self._gesture_engine.set_pinch_threshold(pinch_threshold)

    # -------------------------------------------------------------------------
    # Telemetry & lazy MJPEG accessors
    # -------------------------------------------------------------------------

    @property
    def latest_packet(self) -> Dict[str, Any]:
        with self._lock:
            return dict(self._latest_packet)

    def get_packet_with_seq(self) -> Tuple[Dict[str, Any], int]:
        with self._lock:
            return dict(self._latest_packet), self._packet_seq

    @property
    def camera_active(self) -> bool:
        return self._camera_active

    @property
    def active_video_clients(self) -> int:
        with self._lock:
            return self._active_video_clients

    @property
    def mjpeg_encode_count(self) -> int:
        with self._lock:
            return self._mjpeg_encode_count

    def register_video_client(self):
        with self._lock:
            self._active_video_clients += 1

    def unregister_video_client(self):
        with self._lock:
            self._active_video_clients = max(0, self._active_video_clients - 1)

    def get_mjpeg_frame(self) -> Optional[bytes]:
        """
        Lazy on-demand MJPEG encoder.
        Returns None without allocating/encoding if active_video_clients == 0.
        """
        with self._lock:
            if self._active_video_clients <= 0 or self._latest_viz_frame is None:
                return None
            if self._cached_jpeg is not None and self._cached_jpeg_seq == self._latest_viz_seq:
                return self._cached_jpeg
            frame = self._latest_viz_frame.copy()
            hands = [list(h) for h in self._latest_viz_hands]
            seq = self._latest_viz_seq

        preview = cv2.resize(
            frame,
            (settings.mjpeg_width, settings.mjpeg_height),
            interpolation=cv2.INTER_LINEAR,
        )
        for hand_lms in hands:
            _draw_landmarks_neon(preview, hand_lms)

        ok, jpeg = cv2.imencode(
            ".jpg",
            preview,
            [cv2.IMWRITE_JPEG_QUALITY, settings.mjpeg_quality],
        )
        if not ok:
            return None
        payload = jpeg.tobytes()

        with self._lock:
            self._cached_jpeg = payload
            self._cached_jpeg_seq = seq
            self._mjpeg_encode_count += 1
        return payload

    def process_relay_frame(self, jpeg_bytes: bytes) -> Dict[str, Any]:
        """Process a JPEG frame received from browser /ws/frame-relay endpoint."""
        arr = np.frombuffer(jpeg_bytes, dtype=np.uint8)
        frame = cv2.imdecode(arr, cv2.IMREAD_COLOR)
        if frame is None:
            return self.latest_packet

        frame = cv2.flip(frame, 1)
        small = cv2.resize(frame, (settings.infer_width, settings.infer_height), interpolation=cv2.INTER_LINEAR)
        enhanced = self._maybe_enhance_low_light_clahe(small)
        mp_obj, use_tasks = self._ensure_mediapipe()
        self._tick_infer_fps()
        packet, viz_hands = self._process_frame_mp(enhanced, mp_obj, use_tasks, camera_active=True)

        with self._lock:
            self._latest_packet = packet
            self._packet_seq += 1
            if self._active_video_clients > 0:
                self._latest_viz_frame = frame
                self._latest_viz_hands = viz_hands
                self._latest_viz_seq += 1
        return packet

    # -------------------------------------------------------------------------
    # Stage 1: Dedicated Camera Grabber Thread (only runs when camera started)
    # -------------------------------------------------------------------------

    def _grab_loop(self):
        cap = None
        try:
            if os.name == "nt":
                cap = cv2.VideoCapture(settings.camera_index, cv2.CAP_DSHOW)
                if not cap.isOpened():
                    cap.release()
                    cap = cv2.VideoCapture(settings.camera_index)
            else:
                cap = cv2.VideoCapture(settings.camera_index)

            if cap.isOpened():
                cap.set(cv2.CAP_PROP_FOURCC, cv2.VideoWriter_fourcc(*"MJPG"))
                cap.set(cv2.CAP_PROP_BUFFERSIZE, 1)
                cap.set(cv2.CAP_PROP_FRAME_WIDTH, settings.frame_width)
                cap.set(cv2.CAP_PROP_FRAME_HEIGHT, settings.frame_height)
                cap.set(cv2.CAP_PROP_FPS, settings.capture_fps)
                self._camera_active = True
                logger.info("Python OpenCV camera opened (index=%s)", settings.camera_index)
            else:
                self._camera_active = False
                self._camera_enabled = False
                logger.warning("Python OpenCV camera unavailable")
        except Exception as e:
            logger.error("Camera open error: %s", e)
            self._camera_active = False
            self._camera_enabled = False

        while not self._stop_event.is_set() and not self._camera_stop_event.is_set():
            if not self._camera_active or cap is None or not cap.isOpened():
                self._camera_stop_event.wait(0.2)
                continue

            ret, frame = cap.read()
            if not ret or frame is None:
                self._camera_stop_event.wait(0.02)
                continue

            with self._frame_cond:
                self._latest_raw_frame = frame
                self._raw_seq += 1
                self._frame_cond.notify_all()

        if cap is not None:
            cap.release()
        self._camera_active = False

    # -------------------------------------------------------------------------
    # Stage 2: Dedicated MediaPipe Inference Thread (320x240 + CLAHE)
    # -------------------------------------------------------------------------

    def _ensure_mediapipe(self) -> Tuple[Any, bool]:
        with self._mp_lock:
            if not self._mp_loaded:
                self._mp_obj, self._use_tasks = _load_mediapipe()
                self._mp_loaded = True
            return self._mp_obj, self._use_tasks

    def _tick_infer_fps(self):
        now = time.monotonic()
        if self._last_infer_ts is not None:
            dt = now - self._last_infer_ts
            if dt > 1e-4:
                inst = min(120.0, 1.0 / dt)
                self._fps = inst if self._fps == 0.0 else (0.85 * self._fps + 0.15 * inst)
        self._last_infer_ts = now

    def _maybe_enhance_low_light_clahe(self, bgr_small: np.ndarray) -> np.ndarray:
        """Apply fast CLAHE luminance enhancement on 320x240 frame when mean luminance is low."""
        if not settings.low_light_boost:
            return bgr_small
        mean_luma = float(bgr_small[::4, ::4].mean())
        if mean_luma < settings.low_light_luminance_threshold:
            lab = cv2.cvtColor(bgr_small, cv2.COLOR_BGR2LAB)
            l_chan, a_chan, b_chan = cv2.split(lab)
            l_eq = self._clahe.apply(l_chan)
            return cv2.cvtColor(cv2.merge((l_eq, a_chan, b_chan)), cv2.COLOR_LAB2BGR)
        return bgr_small

    def _infer_loop(self):
        mp_obj = None
        use_tasks = False
        last_seq = -1

        while not self._stop_event.is_set():
            frame = None
            with self._frame_cond:
                if self._camera_active and self._raw_seq == last_seq:
                    self._frame_cond.wait(timeout=0.05)
                if self._camera_active and self._raw_seq != last_seq and self._latest_raw_frame is not None:
                    frame = self._latest_raw_frame
                    last_seq = self._raw_seq

            if not self._camera_active or frame is None:
                if not self._camera_active:
                    packet = self._make_idle_packet()
                    packet["camera_active"] = False
                    with self._lock:
                        self._latest_packet = packet
                    self._stop_event.wait(0.2)
                continue

            if mp_obj is None and not self._mp_loaded:
                mp_obj, use_tasks = self._ensure_mediapipe()

            mirrored = cv2.flip(frame, 1)
            small = cv2.resize(
                mirrored,
                (settings.infer_width, settings.infer_height),
                interpolation=cv2.INTER_LINEAR,
            )
            enhanced = self._maybe_enhance_low_light_clahe(small)
            self._tick_infer_fps()
            packet, viz_hands = self._process_frame_mp(
                enhanced, mp_obj, use_tasks, camera_active=self._camera_active
            )

            with self._lock:
                self._latest_packet = packet
                self._packet_seq += 1
                if self._active_video_clients > 0:
                    self._latest_viz_frame = mirrored
                    self._latest_viz_hands = viz_hands
                    self._latest_viz_seq += 1
                else:
                    self._latest_viz_frame = None
                    self._latest_viz_hands = []

    def _smooth_hand(self, hand_idx: int, raw_lms: List[Dict[str, float]], ts: float) -> List[Dict[str, float]]:
        while len(self._filters) <= hand_idx:
            self._filters.append([
                OneEuroFilter3D(
                    settings.one_euro_min_cutoff,
                    settings.one_euro_beta,
                    settings.one_euro_d_cutoff,
                    deadzone=settings.one_euro_deadzone,
                )
                for _ in range(21)
            ])
        smoothed = []
        for i, lm in enumerate(raw_lms):
            fx, fy, fz = self._filters[hand_idx][i].filter(lm["x"], lm["y"], lm["z"], ts)
            smoothed.append({"x": fx, "y": fy, "z": fz})
        return smoothed

    def _process_frame_mp(
        self,
        frame: np.ndarray,
        mp_obj: Any,
        use_tasks: bool,
        camera_active: bool,
    ) -> Tuple[Dict[str, Any], List[List[Dict[str, float]]]]:
        now_ms = int(time.time() * 1000)
        ts = time.monotonic()
        packet = self._make_idle_packet()
        packet["timestamp"] = now_ms
        packet["fps"] = round(self._fps, 1)
        packet["camera_active"] = camera_active

        if mp_obj is None:
            return packet, []

        try:
            landmarks_list: List[List[Dict[str, float]]] = []
            rgb = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
            if use_tasks:
                import mediapipe as mp
                mp_image = mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb)
                self._last_tasks_ts = max(now_ms, self._last_tasks_ts + 1)
                result = mp_obj.detect_for_video(mp_image, self._last_tasks_ts)
                if result.hand_landmarks:
                    for hand_lms in result.hand_landmarks:
                        landmarks_list.append([{"x": lm.x, "y": lm.y, "z": lm.z} for lm in hand_lms])
            else:
                rgb.flags.writeable = False
                result = mp_obj.process(rgb)
                if result.multi_hand_landmarks:
                    for hand_lms in result.multi_hand_landmarks:
                        landmarks_list.append([{"x": lm.x, "y": lm.y, "z": lm.z} for lm in hand_lms.landmark])

            if not landmarks_list:
                self._prev_orbit_wrist = None
                self._prev_zoom_dist = None
                return packet, []

            primary_lms_smooth = self._smooth_hand(0, landmarks_list[0], ts)

            secondary_lms_smooth = None
            both_pinching = False
            override_gesture = None
            override_conf = None

            if len(landmarks_list) >= 2:
                secondary_lms_smooth = self._smooth_hand(1, landmarks_list[1], ts)
                c1 = classify_hand_shape(
                    primary_lms_smooth,
                    pinch_threshold=self._gesture_engine.pinch_threshold,
                )
                c2 = classify_hand_shape(
                    secondary_lms_smooth,
                    pinch_threshold=self._gesture_engine.pinch_threshold,
                )
                if c1.get("is_pinching") and c2.get("is_pinching"):
                    both_pinching = True
                    override_gesture = "ZOOM_3D"
                    override_conf = 0.93

            gesture_state = self._gesture_engine.classify_and_update(
                primary_lms_smooth,
                timestamp=ts,
                override_gesture=override_gesture,
                override_confidence=override_conf,
            )

            cursor_lm = primary_lms_smooth[8]
            cursor = {
                "x": round((cursor_lm["x"] - 0.5) * 3.0, 4),
                "y": round(-(cursor_lm["y"] - 0.5) * 2.5, 4),
                "z": round(-cursor_lm["z"] * 3.0, 4),
            }

            wrist = primary_lms_smooth[0]
            orbit_delta = {"dx": 0.0, "dy": 0.0}
            if gesture_state["gesture"] == "ORBIT_3D":
                if self._prev_orbit_wrist is not None:
                    orbit_delta = {
                        "dx": round((wrist["x"] - self._prev_orbit_wrist[0]) * 2.5, 4),
                        "dy": round((wrist["y"] - self._prev_orbit_wrist[1]) * 2.5, 4),
                    }
                self._prev_orbit_wrist = (wrist["x"], wrist["y"])
            else:
                self._prev_orbit_wrist = None

            zoom_delta = 0.0
            if gesture_state["gesture"] == "ZOOM_3D" and both_pinching and secondary_lms_smooth is not None:
                p0 = primary_lms_smooth[8]
                p1 = secondary_lms_smooth[8]
                dist = ((p0["x"] - p1["x"]) ** 2 + (p0["y"] - p1["y"]) ** 2) ** 0.5
                if self._prev_zoom_dist is not None:
                    zoom_delta = round((dist - self._prev_zoom_dist) * 4.0, 4)
                self._prev_zoom_dist = dist
            else:
                self._prev_zoom_dist = None

            all_lms = [
                {"x": round(lm["x"], 4), "y": round(lm["y"], 4), "z": round(lm["z"], 4)}
                for lm in primary_lms_smooth
            ]

            viz_hands = [all_lms]
            if secondary_lms_smooth is not None:
                viz_hands.append([
                    {"x": round(lm["x"], 4), "y": round(lm["y"], 4), "z": round(lm["z"], 4)}
                    for lm in secondary_lms_smooth
                ])

            packet.update({
                "hand_detected": True,
                "gesture": gesture_state["gesture"],
                "gesture_confidence": round(gesture_state["gesture_confidence"], 3),
                "hold_progress": gesture_state["hold_progress"],
                "trigger_event": gesture_state["trigger_event"],
                "cursor_3d": cursor,
                "orbit_delta": orbit_delta,
                "zoom_delta": zoom_delta,
                "landmarks": all_lms,
                "finger_states": gesture_state.get("finger_states", [False] * 5),
                "pinch_ratio": gesture_state.get("pinch_ratio", 1.0),
            })
            return packet, viz_hands

        except Exception as e:
            logger.error("Frame processing error: %s", e)
            return packet, []

    @staticmethod
    def _make_idle_packet() -> Dict[str, Any]:
        now_ms = int(time.time() * 1000)
        return {
            "timestamp": now_ms,
            "fps": 0.0,
            "camera_active": False,
            "hand_detected": False,
            "gesture": "IDLE",
            "gesture_confidence": 0.0,
            "hold_progress": 0.0,
            "trigger_event": None,
            "cursor_3d": {"x": 0.0, "y": 0.0, "z": 0.0},
            "orbit_delta": {"dx": 0.0, "dy": 0.0},
            "zoom_delta": 0.0,
            "landmarks": [],
            "finger_states": [False, False, False, False, False],
            "pinch_ratio": 1.0,
        }


# Singleton tracker instance
tracker = HandTracker()
