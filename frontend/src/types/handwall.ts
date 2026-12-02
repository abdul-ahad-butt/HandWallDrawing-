// Shared TypeScript interfaces for HandWall telemetry, creative tools, AR tracking & gestures

export type GestureType =
  | 'DRAW_3D'
  | 'HOVER'
  | 'ORBIT_3D'
  | 'SWITCH_COLOR'
  | 'UNDO_STROKE'
  | 'CLEAR_CANVAS'
  | 'ZOOM_3D'
  | 'IDLE'

export type TriggerEvent = 'SWITCH_COLOR' | 'UNDO_STROKE' | 'CLEAR_CANVAS' | null

export type ViewMode = 'ar' | 'studio'
export type TrackingEngine = 'browser_gpu' | 'python_backend'
export type HandLockState = 'WAITING_FOR_HAND' | 'HAND_READY' | 'WRITING'
export type HandGestureState =
  | 'NO_HAND'
  | 'HAND_DETECTED_IDLE'
  | 'DRAWING_SINGLE_FINGER'
  | 'CURSOR_PINCH'

export type ToolMode = 'write' | 'sketch' | 'color' | 'keyboard'
export type StrokeKind = 'neon' | 'sketch' | 'color'

export interface VideoDisplayRect {
  left: number
  top: number
  width: number
  height: number
}

export interface LandmarkPoint {
  x: number
  y: number
  z: number
}

export interface Cursor3D {
  x: number
  y: number
  z: number
}

export interface OrbitDelta {
  dx: number
  dy: number
}

export interface TrackingPacket {
  timestamp: number
  fps: number
  camera_active: boolean
  hand_detected: boolean
  gesture: GestureType
  gesture_confidence: number
  hold_progress: number
  trigger_event: TriggerEvent
  cursor_3d: Cursor3D
  orbit_delta: OrbitDelta
  zoom_delta: number
  landmarks: LandmarkPoint[]
  finger_states?: boolean[]
  pinch_ratio?: number
}

export interface StrokePoint {
  x: number
  y: number
  z: number
  nx?: number
  ny?: number
  v?: number // normalized speed factor for velocity-sensitive Air Sketch
}

export interface Stroke3D {
  id: string
  color: string
  points: StrokePoint[]
  brushSize: number
  strokeKind?: StrokeKind
  createdAt: number
}

export interface TextStamp {
  id: string
  text: string
  color: string
  x: number
  y: number
  z: number
  nx: number
  ny: number
  fontSize: number
  createdAt: number
}

export interface Session {
  id: string | number
  name: string
  strokes: Stroke3D[]
  textStamps?: TextStamp[]
  stroke_count?: number
  created_at: string | number
  updated_at: string | number
}

export interface WSStatus {
  connected: boolean
  latency: number
  fps: number
  cameraActive: boolean
}

export type SmoothingPreset = 'ultra_smooth' | 'balanced' | 'fast_sketch'

export interface TrackingSettings {
  one_euro_min_cutoff: number
  one_euro_beta: number
  pinch_threshold: number
  low_light_boost: boolean
}

export const DEFAULT_BRUSH_SIZE = 0.022
export const DEFAULT_BLOOM_INTENSITY = 1.15

export const SMOOTHING_PRESETS: Record<
  SmoothingPreset,
  { label: string; minCutoff: number; beta: number }
> = {
  ultra_smooth: { label: 'Ultra-Smooth', minCutoff: 0.9, beta: 0.025 },
  balanced: { label: 'Balanced', minCutoff: 1.6, beta: 0.05 },
  fast_sketch: { label: 'Fast Sketch', minCutoff: 2.5, beta: 0.1 },
}

export const NEON_COLORS = {
  cyan: '#00F0FF',
  magenta: '#FF2E93',
  violet: '#8B5CF6',
  gold: '#FFB800',
  emerald: '#00FF9D',
  crimson: '#FF3B30',
  white: '#F8FAFC',
  aurora: 'aurora',
} as const

export type NeonColorKey = keyof typeof NEON_COLORS

export const NEON_PALETTE: string[] = [
  NEON_COLORS.cyan,
  NEON_COLORS.magenta,
  NEON_COLORS.violet,
  NEON_COLORS.gold,
  NEON_COLORS.emerald,
  NEON_COLORS.crimson,
  NEON_COLORS.white,
  NEON_COLORS.aurora,
]

export const GESTURE_LABELS: Record<GestureType, string> = {
  DRAW_3D: '✏️ Writing',
  HOVER: '✌️ Pen Lifted',
  ORBIT_3D: '🔄 3D Orbit',
  SWITCH_COLOR: '🎨 Next Color',
  UNDO_STROKE: '↩️ Undo',
  CLEAR_CANVAS: '💥 Clear',
  ZOOM_3D: '🔍 Zoom',
  IDLE: '⚡ Ready',
}

export const GESTURE_COLORS: Record<GestureType, string> = {
  DRAW_3D: '#00F0FF',
  HOVER: '#00FF9D',
  ORBIT_3D: '#8B5CF6',
  SWITCH_COLOR: '#FF2E93',
  UNDO_STROKE: '#FFB800',
  CLEAR_CANVAS: '#FF4040',
  ZOOM_3D: '#00FF9D',
  IDLE: '#94A3B8',
}
