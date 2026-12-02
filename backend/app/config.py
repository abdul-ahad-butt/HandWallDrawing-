"""HandWall backend configuration."""
from pydantic import ConfigDict
try:
    from pydantic_settings import BaseSettings
except ImportError:
    from pydantic import BaseSettings  # type: ignore


class Settings(BaseSettings):
    # Server
    host: str = "0.0.0.0"
    port: int = 8000

    # Camera & MJPEG encoding
    auto_start_local_camera: bool = False
    camera_index: int = 0
    capture_fps: int = 30
    frame_width: int = 640
    frame_height: int = 480
    infer_width: int = 320
    infer_height: int = 240
    mjpeg_fps: int = 18
    mjpeg_quality: int = 65
    mjpeg_width: int = 480
    mjpeg_height: int = 360

    # Low-light enhancement
    low_light_boost: bool = True
    low_light_luminance_threshold: float = 65.0
    low_light_gamma: float = 1.35

    # One-Euro Filter defaults (tuned for crisp handwriting)
    one_euro_min_cutoff: float = 1.2
    one_euro_beta: float = 0.04
    one_euro_d_cutoff: float = 1.0
    one_euro_deadzone: float = 0.0025

    # Gesture engine
    gesture_hold_switch_color_ms: int = 600
    gesture_hold_undo_ms: int = 800
    gesture_hold_clear_ms: int = 1200
    gesture_release_hysteresis_ms: int = 140
    gesture_cooldown_ms: int = 700
    draw_start_frames: int = 2
    velocity_gate_palm_per_sec: float = 0.18

    # Normalized pinch thresholds (relative to palm_scale)
    pinch_threshold: float = 0.36
    pinch_release_threshold: float = 0.48
    draw_pinch_guard_ratio: float = 0.45

    # Database
    db_path: str = "handwall.db"

    # CORS (permissive regex for localhost, LAN tablets/phones)
    cors_origins: list = [
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "http://localhost:3000",
        "http://127.0.0.1:3000",
    ]

    model_config = ConfigDict(
        env_prefix="HANDWALL_",
        env_file=".env",
        extra="ignore",
    )


settings = Settings()
