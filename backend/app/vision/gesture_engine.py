"""
Rotation-invariant & scale-invariant 3D Gesture State Machine with
joint-angle hysteresis, velocity gating, hold timers, and cooldowns.

Supports gestures:
  DRAW_3D, HOVER, ORBIT_3D, SWITCH_COLOR, UNDO_STROKE, CLEAR_CANVAS, ZOOM_3D, IDLE
"""
import math
import time
from typing import Any, Dict, List, Optional, Tuple

from app.config import settings

# MediaPipe landmark indices
WRIST = 0
THUMB_CMC = 1
THUMB_MCP = 2
THUMB_IP = 3
THUMB_TIP = 4

INDEX_MCP, INDEX_PIP, INDEX_DIP, INDEX_TIP = 5, 6, 7, 8
MIDDLE_MCP, MIDDLE_PIP, MIDDLE_DIP, MIDDLE_TIP = 9, 10, 11, 12
RING_MCP, RING_PIP, RING_DIP, RING_TIP = 13, 14, 15, 16
PINKY_MCP, PINKY_PIP, PINKY_DIP, PINKY_TIP = 17, 18, 19, 20

FINGER_CHAINS = (
    (INDEX_MCP, INDEX_PIP, INDEX_DIP, INDEX_TIP),
    (MIDDLE_MCP, MIDDLE_PIP, MIDDLE_DIP, MIDDLE_TIP),
    (RING_MCP, RING_PIP, RING_DIP, RING_TIP),
    (PINKY_MCP, PINKY_PIP, PINKY_DIP, PINKY_TIP),
)


def _dist(a: Dict[str, float], b: Dict[str, float]) -> float:
    return math.sqrt(
        (a["x"] - b["x"]) ** 2 + (a["y"] - b["y"]) ** 2 + (a["z"] - b["z"]) ** 2
    )


def _angle_deg(a: Dict[str, float], b: Dict[str, float], c: Dict[str, float]) -> float:
    """Angle in degrees at vertex b formed by vectors b->a and b->c (0..180)."""
    v1x, v1y, v1z = a["x"] - b["x"], a["y"] - b["y"], a["z"] - b["z"]
    v2x, v2y, v2z = c["x"] - b["x"], c["y"] - b["y"], c["z"] - b["z"]
    n1 = math.sqrt(v1x * v1x + v1y * v1y + v1z * v1z)
    n2 = math.sqrt(v2x * v2x + v2y * v2y + v2z * v2z)
    if n1 < 1e-6 or n2 < 1e-6:
        return 180.0
    cos_theta = (v1x * v2x + v1y * v2y + v1z * v2z) / (n1 * n2)
    cos_theta = max(-1.0, min(1.0, cos_theta))
    return math.degrees(math.acos(cos_theta))


def _clamp01(v: float) -> float:
    return max(0.0, min(1.0, v))


def _eval_finger(
    lm: List[Dict[str, float]],
    mcp_idx: int,
    pip_idx: int,
    dip_idx: int,
    tip_idx: int,
    prev_extended: Optional[bool] = None,
) -> Tuple[bool, float]:
    """
    Rotation- and scale-invariant extension score + hysteresis state for Index..Pinky.
    """
    wrist = lm[WRIST]
    mcp = lm[mcp_idx]
    pip = lm[pip_idx]
    dip = lm[dip_idx]
    tip = lm[tip_idx]

    pip_angle = _angle_deg(mcp, pip, dip)
    dip_angle = _angle_deg(pip, dip, tip)
    radial_pip = _dist(wrist, tip) / max(_dist(wrist, pip), 1e-5)
    radial_mcp = _dist(wrist, tip) / max(_dist(wrist, mcp), 1e-5)

    angle_score = _clamp01((pip_angle - 105.0) / 60.0) * 0.7 + _clamp01((dip_angle - 120.0) / 50.0) * 0.3
    radial_score = _clamp01((radial_pip - 0.95) / 0.45)
    score = round(0.65 * angle_score + 0.35 * radial_score, 3)

    if pip_angle > 145.0 and radial_pip > 1.12:
        extended = True
    elif pip_angle < 120.0 or radial_mcp < 1.05:
        extended = False
    else:
        # Hysteresis band (120..145 deg): preserve prior state if available
        if prev_extended is not None:
            extended = prev_extended
        else:
            extended = pip_angle >= 132.5 and radial_pip > 1.08

    return extended, score


def _eval_thumb(
    lm: List[Dict[str, float]],
    palm_scale: float,
    prev_extended: Optional[bool] = None,
) -> Tuple[bool, float]:
    """
    Handedness- and rotation-invariant thumb extension using IP angle and
    normalized spread to pinky MCP.
    """
    ip_angle = _angle_deg(lm[THUMB_MCP], lm[THUMB_IP], lm[THUMB_TIP])
    pinky_spread = _dist(lm[THUMB_TIP], lm[PINKY_MCP]) / palm_scale

    score = round(
        0.5 * _clamp01((ip_angle - 115.0) / 55.0)
        + 0.5 * _clamp01((pinky_spread - 0.6) / 0.55),
        3,
    )

    if ip_angle > 140.0 and pinky_spread > 0.88:
        extended = True
    elif ip_angle < 122.0 or pinky_spread < 0.72:
        extended = False
    else:
        if prev_extended is not None:
            extended = prev_extended
        else:
            extended = ip_angle >= 132.0 and pinky_spread >= 0.80

    return extended, score


def classify_hand_shape(
    lm: List[Dict[str, float]],
    prev_finger_states: Optional[List[bool]] = None,
    prev_pinching: bool = False,
    pinch_threshold: Optional[float] = None,
) -> Dict[str, Any]:
    """
    Classify gesture from 21 normalized 3D landmarks using pose-invariant math.
    Returns dict with gesture, confidence, finger_states [T,I,M,R,P], pinch_ratio, etc.
    """
    if not lm or len(lm) < 21:
        return {
            "gesture": "IDLE",
            "confidence": 0.0,
            "finger_states": [False, False, False, False, False],
            "finger_scores": [0.0, 0.0, 0.0, 0.0, 0.0],
            "pinch_ratio": 1.0,
            "is_pinching": False,
            "palm_scale": 0.1,
        }

    wrist = lm[WRIST]
    middle_mcp = lm[MIDDLE_MCP]
    palm_scale = max(_dist(wrist, middle_mcp), 0.04)

    prev = prev_finger_states if (prev_finger_states and len(prev_finger_states) == 5) else [None] * 5

    thumb_ext, thumb_score = _eval_thumb(lm, palm_scale, prev[0])
    idx_ext, idx_score = _eval_finger(lm, *FINGER_CHAINS[0], prev[1])
    mid_ext, mid_score = _eval_finger(lm, *FINGER_CHAINS[1], prev[2])
    rng_ext, rng_score = _eval_finger(lm, *FINGER_CHAINS[2], prev[3])
    pnk_ext, pnk_score = _eval_finger(lm, *FINGER_CHAINS[3], prev[4])

    finger_states = [thumb_ext, idx_ext, mid_ext, rng_ext, pnk_ext]
    finger_scores = [thumb_score, idx_score, mid_score, rng_score, pnk_score]

    # Normalized pinch distance with hysteresis
    pinch_dist = _dist(lm[THUMB_TIP], lm[INDEX_TIP])
    pinch_ratio = round(pinch_dist / palm_scale, 4)
    enter_thresh = pinch_threshold if pinch_threshold is not None else settings.pinch_threshold
    exit_thresh = max(settings.pinch_release_threshold, enter_thresh + 0.12)

    if prev_pinching:
        is_pinching = pinch_ratio <= exit_thresh
    else:
        is_pinching = pinch_ratio < enter_thresh

    ext_count = sum([idx_ext, mid_ext, rng_ext, pnk_ext])
    all_ext = ext_count == 4 and thumb_ext
    all_curled = ext_count == 0 and not thumb_ext

    # Check if index is tucked tightly into palm (distinguishes fist vs closed pinch)
    index_reach = _dist(wrist, lm[INDEX_TIP]) / max(_dist(wrist, lm[INDEX_MCP]), 1e-5)

    result: Dict[str, Any] = {
        "idx_ext": idx_ext,
        "mid_ext": mid_ext,
        "rng_ext": rng_ext,
        "pnk_ext": pnk_ext,
        "thumb_ext": thumb_ext,
        "ext_count": ext_count,
        "finger_states": finger_states,
        "finger_scores": finger_scores,
        "is_pinching": is_pinching,
        "pinch_ratio": pinch_ratio,
        "thumb_index_dist": pinch_dist,
        "palm_scale": palm_scale,
    }

    # --- Gesture classification (priority order) ---

    # ORBIT_3D: Thumb + Index pinched while middle/ring/pinky relaxed/extended OR index held out in pinch
    if is_pinching and (mid_ext or rng_ext or pnk_ext or index_reach > 1.08):
        return {**result, "gesture": "ORBIT_3D", "confidence": 0.91}

    # CLEAR_CANVAS: All 5 fingers tightly curled into a fist
    if all_curled:
        return {**result, "gesture": "CLEAR_CANVAS", "confidence": 0.95}

    # UNDO_STROKE: Open palm (all 5 fingers extended)
    if all_ext:
        return {**result, "gesture": "UNDO_STROKE", "confidence": 0.94}

    # SWITCH_COLOR: Index + Middle + Ring extended, Pinky curled
    if idx_ext and mid_ext and rng_ext and not pnk_ext:
        return {**result, "gesture": "SWITCH_COLOR", "confidence": 0.91}

    # HOVER: Index + Middle extended, Ring + Pinky curled
    if idx_ext and mid_ext and not rng_ext and not pnk_ext:
        return {**result, "gesture": "HOVER", "confidence": 0.91}

    # DRAW_3D: Index extended, others curled, AND clearly NOT pinching
    if (
        idx_ext
        and not mid_ext
        and not rng_ext
        and not pnk_ext
        and pinch_ratio > settings.draw_pinch_guard_ratio
    ):
        return {**result, "gesture": "DRAW_3D", "confidence": 0.96}

    return {**result, "gesture": "IDLE", "confidence": 0.5}


class GestureEngine:
    """
    Debounced Gesture State Machine with:
    - Per-finger & pinch hysteresis state memory
    - Hold-to-trigger for SWITCH_COLOR, UNDO_STROKE, CLEAR_CANVAS
    - Velocity gate preventing accidental UNDO / CLEAR while moving/waving hand
    - 140ms release grace hysteresis for DRAW_3D
    - 2-frame confirmation for DRAW_3D start
    - Post-trigger cooldown (700ms)
    """

    def __init__(self):
        self._current_gesture: str = "IDLE"
        self._hold_start: Optional[float] = None
        self._hold_gesture: Optional[str] = None
        self._trigger_event: Optional[str] = None
        self._cooldown_until: float = 0.0
        self._draw_pending_frames: int = 0
        self._draw_exit_time: Optional[float] = None
        self._last_raw: str = "IDLE"
        self._last_confidence: float = 0.0

        # Stateful hysteresis & velocity tracking
        self.finger_states: List[bool] = [False, False, False, False, False]
        self.is_pinching: bool = False
        self.pinch_threshold: float = settings.pinch_threshold
        self._prev_wrist: Optional[Tuple[float, float, float]] = None
        self._prev_ts: Optional[float] = None
        self._smoothed_velocity: float = 0.0

    @property
    def hold_durations(self) -> Dict[str, float]:
        return {
            "SWITCH_COLOR": settings.gesture_hold_switch_color_ms / 1000.0,
            "UNDO_STROKE": settings.gesture_hold_undo_ms / 1000.0,
            "CLEAR_CANVAS": settings.gesture_hold_clear_ms / 1000.0,
        }

    def set_pinch_threshold(self, value: float):
        self.pinch_threshold = max(0.15, min(0.65, float(value)))

    def classify_and_update(
        self,
        landmarks: List[Dict[str, float]],
        timestamp: Optional[float] = None,
        override_gesture: Optional[str] = None,
        override_confidence: Optional[float] = None,
    ) -> Dict[str, Any]:
        """Classify 3D landmarks with stateful hysteresis and advance the state machine."""
        cls = classify_hand_shape(
            landmarks,
            prev_finger_states=self.finger_states,
            prev_pinching=self.is_pinching,
            pinch_threshold=self.pinch_threshold,
        )
        self.finger_states = cls["finger_states"]
        self.is_pinching = cls["is_pinching"]

        raw_gesture = override_gesture or cls["gesture"]
        confidence = override_confidence if override_confidence is not None else cls["confidence"]
        wrist = landmarks[WRIST] if landmarks and len(landmarks) >= 21 else None
        palm_scale = cls.get("palm_scale", 0.1)

        state = self.update(
            raw_gesture,
            confidence,
            timestamp=timestamp,
            hand_center=(wrist["x"], wrist["y"], wrist["z"]) if wrist else None,
            palm_scale=palm_scale,
        )
        state["finger_states"] = cls["finger_states"]
        state["pinch_ratio"] = cls["pinch_ratio"]
        state["is_pinching"] = cls["is_pinching"]
        return state

    def _update_velocity(
        self,
        hand_center: Optional[Tuple[float, float, float]],
        palm_scale: float,
        now: float,
    ) -> float:
        if hand_center is None:
            self._smoothed_velocity = 0.0
            self._prev_wrist = None
            self._prev_ts = now
            return 0.0

        if self._prev_wrist is not None and self._prev_ts is not None:
            dt = now - self._prev_ts
            if dt > 1e-4:
                dx = hand_center[0] - self._prev_wrist[0]
                dy = hand_center[1] - self._prev_wrist[1]
                dz = hand_center[2] - self._prev_wrist[2]
                dist = math.sqrt(dx * dx + dy * dy + dz * dz)
                inst_vel = dist / (max(palm_scale, 0.04) * dt)
                self._smoothed_velocity = 0.65 * self._smoothed_velocity + 0.35 * inst_vel

        self._prev_wrist = hand_center
        self._prev_ts = now
        return self._smoothed_velocity

    def update(
        self,
        raw_gesture: str,
        confidence: float,
        timestamp: Optional[float] = None,
        hand_center: Optional[Tuple[float, float, float]] = None,
        palm_scale: float = 0.1,
    ) -> Dict[str, Any]:
        """
        Process a raw gesture classification and return the stable state.
        """
        now = timestamp if timestamp is not None else time.monotonic()
        self._trigger_event = None
        hold_durations = self.hold_durations
        hold_gestures = set(hold_durations.keys())
        cooldown = settings.gesture_cooldown_ms / 1000.0
        draw_hysteresis = settings.gesture_release_hysteresis_ms / 1000.0
        draw_confirm_frames = settings.draw_start_frames
        velocity = self._update_velocity(hand_center, palm_scale, now)

        in_cooldown = now < self._cooldown_until

        # --- DRAW_3D (2-frame confirm + 140ms release grace hysteresis) ---
        if raw_gesture == "DRAW_3D":
            self._draw_exit_time = None
            if self._current_gesture != "DRAW_3D":
                self._draw_pending_frames += 1
                if self._draw_pending_frames >= draw_confirm_frames:
                    self._current_gesture = "DRAW_3D"
                    self._draw_pending_frames = 0
                    self._hold_start = None
                    self._hold_gesture = None
        elif self._current_gesture == "DRAW_3D" and raw_gesture != "DRAW_3D":
            self._draw_pending_frames = 0
            if self._draw_exit_time is None:
                self._draw_exit_time = now
            if now - self._draw_exit_time < draw_hysteresis:
                raw_gesture = "DRAW_3D"
            else:
                self._draw_exit_time = None
                self._current_gesture = raw_gesture
        else:
            self._draw_pending_frames = 0
            self._draw_exit_time = None

            if raw_gesture in hold_gestures and not in_cooldown:
                # Anti-false-trigger velocity gate on UNDO_STROKE and CLEAR_CANVAS
                velocity_blocked = (
                    raw_gesture in ("UNDO_STROKE", "CLEAR_CANVAS")
                    and velocity >= settings.velocity_gate_palm_per_sec
                )
                if velocity_blocked:
                    self._hold_start = None
                    self._hold_gesture = None
                elif self._hold_gesture != raw_gesture or self._hold_start is None:
                    self._hold_start = now
                    self._hold_gesture = raw_gesture
                self._current_gesture = raw_gesture
            elif raw_gesture in ("HOVER", "IDLE", "ORBIT_3D", "ZOOM_3D"):
                self._current_gesture = raw_gesture
                self._hold_start = None
                self._hold_gesture = None
            else:
                self._current_gesture = raw_gesture

        if self._hold_gesture and self._hold_gesture != self._current_gesture:
            self._hold_start = None
            self._hold_gesture = None

        hold_progress = 0.0
        if (
            self._current_gesture in hold_gestures
            and self._hold_start is not None
            and not in_cooldown
        ):
            elapsed = now - self._hold_start
            duration = hold_durations[self._current_gesture]
            hold_progress = min(elapsed / duration, 1.0)

            if hold_progress >= 1.0:
                self._trigger_event = self._current_gesture
                self._cooldown_until = now + cooldown
                self._hold_start = None
                self._hold_gesture = None
                hold_progress = 1.0

        self._last_raw = raw_gesture
        self._last_confidence = confidence

        return {
            "gesture": self._current_gesture,
            "gesture_confidence": confidence,
            "hold_progress": round(hold_progress, 3),
            "trigger_event": self._trigger_event,
            "hand_velocity": round(velocity, 3),
        }

    def reset(self):
        self._current_gesture = "IDLE"
        self._hold_start = None
        self._hold_gesture = None
        self._trigger_event = None
        self._cooldown_until = 0.0
        self._draw_pending_frames = 0
        self._draw_exit_time = None
        self.finger_states = [False, False, False, False, False]
        self.is_pinching = False
        self._prev_wrist = None
        self._prev_ts = None
        self._smoothed_velocity = 0.0
