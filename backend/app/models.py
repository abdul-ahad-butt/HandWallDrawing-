"""Pydantic models / schemas for HandWall."""
from pydantic import BaseModel, Field
from typing import Optional, List
from enum import Enum


class GestureType(str, Enum):
    DRAW_3D = "DRAW_3D"
    HOVER = "HOVER"
    ORBIT_3D = "ORBIT_3D"
    SWITCH_COLOR = "SWITCH_COLOR"
    UNDO_STROKE = "UNDO_STROKE"
    CLEAR_CANVAS = "CLEAR_CANVAS"
    ZOOM_3D = "ZOOM_3D"
    IDLE = "IDLE"


class LandmarkPoint(BaseModel):
    x: float
    y: float
    z: float


class Cursor3D(BaseModel):
    x: float
    y: float
    z: float


class OrbitDelta(BaseModel):
    dx: float
    dy: float


class TrackingPacket(BaseModel):
    timestamp: int
    fps: float
    camera_active: bool
    hand_detected: bool
    gesture: str = "IDLE"
    gesture_confidence: float = 0.0
    hold_progress: float = 0.0
    trigger_event: Optional[str] = None
    cursor_3d: Cursor3D = Field(default_factory=lambda: Cursor3D(x=0, y=0, z=0))
    orbit_delta: OrbitDelta = Field(default_factory=lambda: OrbitDelta(dx=0, dy=0))
    zoom_delta: float = 0.0
    landmarks: List[LandmarkPoint] = Field(default_factory=list)
    finger_states: List[bool] = Field(default_factory=lambda: [False, False, False, False, False])
    pinch_ratio: float = 1.0


class StrokePoint(BaseModel):
    x: float
    y: float
    z: float


class Stroke(BaseModel):
    id: str
    color: str
    points: List[StrokePoint]
    brush_size: float = 0.05
    created_at: int


class Session(BaseModel):
    id: Optional[int] = None
    name: str
    strokes: List[Stroke] = Field(default_factory=list)
    created_at: Optional[int] = None
    updated_at: Optional[int] = None


class SessionCreate(BaseModel):
    name: str
    strokes: List[Stroke] = Field(default_factory=list)


class SessionUpdate(BaseModel):
    name: Optional[str] = None
    strokes: Optional[List[Stroke]] = None


class HealthResponse(BaseModel):
    status: str
    version: str = "1.1.0"
    camera_active: bool
    tracking_fps: float
    active_video_clients: int = 0


class SettingsUpdate(BaseModel):
    camera_index: Optional[int] = None
    capture_fps: Optional[int] = None
    one_euro_min_cutoff: Optional[float] = None
    one_euro_beta: Optional[float] = None
    one_euro_d_cutoff: Optional[float] = None
    one_euro_deadzone: Optional[float] = None
    pinch_threshold: Optional[float] = None
    low_light_boost: Optional[bool] = None
