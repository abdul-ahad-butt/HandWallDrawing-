import { create } from 'zustand'
import { subscribeWithSelector } from 'zustand/middleware'
import type {
  Stroke3D,
  StrokePoint,
  Session,
  GestureType,
  TrackingPacket,
  SmoothingPreset,
  ViewMode,
  TrackingEngine,
  HandLockState,
  HandGestureState,
  LandmarkPoint,
  VideoDisplayRect,
  ToolMode,
  TextStamp,
} from '@/types/handwall'
import {
  DEFAULT_BLOOM_INTENSITY,
  DEFAULT_BRUSH_SIZE,
  NEON_PALETTE,
} from '@/types/handwall'
import {
  mapVideoToViewportNormalized,
  normalizedViewportToARWorld,
} from '@/utils/arProjection'
import { screenPxToCanonicalNormalized } from '@/vision/coordinateMapper'
import {
  buildProfileForTier,
  detectDeviceProfile,
  type DeviceProfile,
  type PerfTier,
  type PerfTierOverride,
} from '@/lib/deviceProfiler'
import type { AuthUser } from '@/lib/apiClient'

// --- High-frequency mutable refs (never trigger React re-renders) ---
export const liveRefs = {
  cursor3d: { x: 0, y: 0, z: 0 },
  cursorNorm: { sx: 0.5, sy: 0.5, z: 0 },
  gestureState: 'NO_HAND' as HandGestureState,
  tipMirrored: null as LandmarkPoint | null,
  pinchCursorMirrored: null as LandmarkPoint | null,
  videoRect: { left: 0, top: 0, width: 1280, height: 720 } as VideoDisplayRect,
  orbitDelta: { dx: 0, dy: 0 },
  zoomDelta: 0,
  landmarks: [] as LandmarkPoint[],
  arMirroredLandmarks: [] as LandmarkPoint[],
  gesture: 'IDLE' as GestureType,
  holdProgress: 0,
  handDetected: false,
  triggerEvent: null as string | null,
  isDrawing: false,
  cancelActiveStroke: false,
  breakActiveStroke: false,
  mouseActive: false,
  fps: 0,
  latency: 0,
  cameraActive: false,
  fingerStates: [false, false, false, false, false] as boolean[],
  pinchRatio: 1.0,
  videoWidth: 960,
  videoHeight: 540,
}

export function applyTrackingPacket(packet: TrackingPacket) {
  const state = useHandWallStore.getState()
  if (state.viewMode === 'ar' && packet.landmarks.length >= 21) {
    const tip = packet.landmarks[8]
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280
    const vh = typeof window !== 'undefined' ? window.innerHeight : 720
    const { sx, sy } = mapVideoToViewportNormalized(
      tip.x,
      tip.y,
      vw,
      vh,
      liveRefs.videoWidth,
      liveRefs.videoHeight
    )
    liveRefs.cursorNorm = { sx, sy, z: tip.z }
    liveRefs.cursor3d = normalizedViewportToARWorld(sx, sy, tip.z, vw, vh)
    liveRefs.arMirroredLandmarks = packet.landmarks
    liveRefs.tipMirrored = tip
  } else {
    liveRefs.cursor3d = packet.cursor_3d
  }

  liveRefs.orbitDelta = {
    dx: liveRefs.orbitDelta.dx + (packet.orbit_delta?.dx ?? 0),
    dy: liveRefs.orbitDelta.dy + (packet.orbit_delta?.dy ?? 0),
  }
  liveRefs.zoomDelta += packet.zoom_delta ?? 0
  liveRefs.landmarks = packet.landmarks
  liveRefs.gesture = packet.gesture
  liveRefs.holdProgress = packet.hold_progress
  liveRefs.handDetected = packet.hand_detected
  liveRefs.triggerEvent = packet.trigger_event
  liveRefs.isDrawing = packet.gesture === 'DRAW_3D'
  liveRefs.fps = packet.fps
  liveRefs.cameraActive = packet.camera_active
  if (packet.finger_states) liveRefs.fingerStates = packet.finger_states
  if (typeof packet.pinch_ratio === 'number') liveRefs.pinchRatio = packet.pinch_ratio
}

export interface ShatterBurstItem {
  id: string
  points: StrokePoint[]
  color: string
}

export type DrawerTab = 'gestures' | 'calibration' | 'sessions'
export type ColorShapeType = 'circle' | 'square' | 'star' | 'heart'

type HistoryEntry = { type: 'stroke'; item: Stroke3D } | { type: 'stamp'; item: TextStamp }

interface HandWallState {
  // Auth
  authUser: AuthUser | null
  authToken: string | null
  authChecked: boolean

  // Modes & Engine
  viewMode: ViewMode
  trackingEngine: TrackingEngine
  cameraFacing: 'user' | 'environment'
  needsCameraTap: boolean
  cameraRestartTrigger: number
  arInspectOrbit: boolean
  fistClearEnabled: boolean
  handLockState: HandLockState
  gestureState: HandGestureState
  hasDetectedHandOnce: boolean
  arZoom: number
  studioZoom: number
  cameraBrightness: number
  gpuDelegate: 'GPU' | 'CPU'
  lowLightActive: boolean
  browserCamActive: boolean
  browserCamError: string | null

  // Hardware Performance Profile
  deviceProfile: DeviceProfile
  perfTierOverride: PerfTierOverride

  // Creative Tool Suite & Air Keyboard
  toolMode: ToolMode
  lastDrawTool: 'write' | 'sketch' | 'color'
  keyboardOpen: boolean
  typedBuffer: string
  textStamps: TextStamp[]

  // Connection (Python backend WS)
  wsConnected: boolean
  wsLatency: number
  wsFps: number
  cameraActive: boolean
  browserRelayActive: boolean

  // Drawing
  strokes: Stroke3D[]
  redoStack: Stroke3D[]
  undoHistory: HistoryEntry[]
  redoHistory: HistoryEntry[]
  shatterBursts: ShatterBurstItem[]
  activeColor: string
  colorIndex: number
  brushSize: number
  bloomIntensity: number

  // GPU Adaptive Performance
  lowPerfMode: boolean
  cameraResetTrigger: number

  // Gesture & Calibration diagnostics
  gesture: GestureType
  holdProgress: number
  fingerStates: boolean[]
  pinchRatio: number
  smoothingPreset: SmoothingPreset
  minCutoff: number
  beta: number
  pinchThreshold: number
  lowLightBoost: boolean

  // UI state
  showHandRig: boolean
  showCameraPiP: boolean
  showGestureGuide: boolean
  drawerTab: DrawerTab
  mouseMode: boolean
  manualModeOverride: boolean
  statusBannerDismissed: boolean
  onboardingDismissed: boolean
  toastMessage: string | null

  // Sessions
  sessions: Session[]
  loadedSessionId: string | number | null

  // Actions
  setAuth: (user: AuthUser | null, token: string | null) => void
  setAuthChecked: (checked: boolean) => void
  logout: () => void
  toggleCameraFacing: () => void
  setNeedsCameraTap: (v: boolean) => void
  requestCameraStart: () => void
  setPerfTierOverride: (tier: PerfTierOverride) => void
  downgradeAutoTier: () => PerfTier | null
  setViewMode: (mode: ViewMode) => void
  setTrackingEngine: (engine: TrackingEngine) => void
  toggleArInspectOrbit: () => void
  setFistClearEnabled: (v: boolean) => void
  setHandLockState: (state: HandLockState) => void
  setGestureState4: (state: HandGestureState) => void
  setHasDetectedHandOnce: (v: boolean) => void
  stampColorShape: (shape: ColorShapeType) => void
  setArZoom: (zoom: number) => void
  setStudioZoom: (zoom: number) => void
  zoomIn: (step?: number) => void
  zoomOut: (step?: number) => void
  resetZoom: () => void
  setCameraBrightness: (brightness: number) => void
  increaseBrightness: (step?: number) => void
  decreaseBrightness: (step?: number) => void
  resetBrightness: () => void
  setBrowserCamState: (active: boolean, error?: string | null, delegate?: 'GPU' | 'CPU') => void
  setLowLightActive: (v: boolean) => void

  setToolMode: (mode: ToolMode) => void
  setKeyboardOpen: (open: boolean) => void
  setTypedBuffer: (val: string) => void
  appendTypedChar: (ch: string) => void
  backspaceTypedChar: () => void
  clearTypedBuffer: () => void
  addTextStamp: (stamp: TextStamp) => void

  setWsConnected: (v: boolean) => void
  setWsTelemetry: (latency: number, fps: number, camera: boolean) => void
  setBrowserRelayActive: (v: boolean) => void
  setGestureState: (gesture: GestureType, hold: number) => void
  setDiagnostics: (fingerStates: boolean[], pinchRatio: number) => void
  setLowPerfMode: (v: boolean) => void
  setCalibration: (partial: {
    smoothingPreset?: SmoothingPreset
    minCutoff?: number
    beta?: number
    pinchThreshold?: number
    lowLightBoost?: boolean
  }) => void
  pushStroke: (stroke: Stroke3D) => void
  undoStroke: () => void
  redoStroke: () => void
  clearStrokes: (silent?: boolean) => void
  removeShatterBurst: (id: string) => void
  setColor: (color: string) => void
  cycleColor: () => void
  setBrushSize: (v: number) => void
  setBloomIntensity: (v: number) => void
  resetCamera: () => void
  toggleHandRig: () => void
  toggleCameraPiP: () => void
  setCameraPiP: (v: boolean) => void
  toggleGestureGuide: () => void
  setDrawerTab: (tab: DrawerTab) => void
  toggleMouseMode: () => void
  setAutoMouseMode: (v: boolean) => void
  dismissStatusBanner: () => void
  dismissOnboarding: () => void
  showToast: (msg: string) => void
  setSessions: (sessions: Session[]) => void
  setLoadedSession: (id: string | number | null) => void
}

let burstSeq = 0

function sampleBurstPoints(strokes: Stroke3D[], maxTotal = 256): ShatterBurstItem[] {
  if (strokes.length === 0) return []
  const perStroke = Math.max(12, Math.floor(maxTotal / strokes.length))
  return strokes.slice(-12).map((s) => {
    const step = Math.max(1, Math.floor(s.points.length / perStroke))
    const sampled = s.points.filter((_, idx) => idx % step === 0)
    return {
      id: `burst-${Date.now()}-${++burstSeq}`,
      points: sampled.length > 0 ? sampled : s.points,
      color: s.color,
    }
  })
}

let shapeSeq = 0

function samplePolyline(vertices: ReadonlyArray<{ px: number; py: number }>, stepsPerSeg: number) {
  const out: Array<{ px: number; py: number }> = []
  for (let i = 0; i < vertices.length - 1; i++) {
    const a = vertices[i]
    const b = vertices[i + 1]
    for (let s = 0; s < stepsPerSeg; s++) {
      const t = s / stepsPerSeg
      out.push({ px: a.px + (b.px - a.px) * t, py: a.py + (b.py - a.py) * t })
    }
  }
  if (vertices.length > 0) {
    out.push(vertices[vertices.length - 1])
  }
  return out
}

function buildColorShapePxPoints(
  shape: ColorShapeType,
  viewW: number,
  viewH: number
): Array<{ px: number; py: number }> {
  const cx = viewW * 0.5
  const cy = viewH * 0.44
  const r = Math.max(72, Math.min(viewW, viewH) * 0.21)

  if (shape === 'circle') {
    const pts: Array<{ px: number; py: number }> = []
    const steps = 48
    for (let i = 0; i <= steps; i++) {
      const th = (i / steps) * Math.PI * 2
      pts.push({ px: cx + Math.cos(th) * r, py: cy + Math.sin(th) * r })
    }
    return pts
  }

  if (shape === 'square') {
    const corners = [
      { px: cx - r, py: cy - r },
      { px: cx + r, py: cy - r },
      { px: cx + r, py: cy + r },
      { px: cx - r, py: cy + r },
      { px: cx - r, py: cy - r },
    ]
    return samplePolyline(corners, 8)
  }

  if (shape === 'star') {
    const outerR = r * 1.06
    const innerR = outerR * 0.43
    const vertices: Array<{ px: number; py: number }> = []
    for (let i = 0; i <= 10; i++) {
      const th = -Math.PI / 2 + (i * Math.PI) / 5
      const rad = i % 2 === 0 ? outerR : innerR
      vertices.push({ px: cx + Math.cos(th) * rad, py: cy + Math.sin(th) * rad })
    }
    return samplePolyline(vertices, 5)
  }

  // Heart outline
  const pts: Array<{ px: number; py: number }> = []
  const steps = 64
  const scale = r / 15.5
  for (let i = 0; i <= steps; i++) {
    const t = (i / steps) * Math.PI * 2
    const hx = 16 * Math.pow(Math.sin(t), 3)
    const hy = -(13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t))
    pts.push({
      px: cx + hx * scale,
      py: cy + (hy + 2.2) * scale,
    })
  }
  return pts
}

const isMobileViewport = () =>
  typeof window !== 'undefined' && window.innerWidth < 768

const initialDeviceProfile = detectDeviceProfile('auto')

export const useHandWallStore = create<HandWallState>()(
  subscribeWithSelector((set, get) => ({
    // Auth
    authUser: null,
    authToken: null,
    authChecked: false,

    // AR Space is the default primary mode
    viewMode: 'ar',
    trackingEngine: 'browser_gpu',
    cameraFacing: 'user',
    needsCameraTap: false,
    cameraRestartTrigger: 0,
    arInspectOrbit: false,
    fistClearEnabled: false,
    handLockState: 'WAITING_FOR_HAND',
    gestureState: 'NO_HAND',
    hasDetectedHandOnce: false,
    arZoom: 1.0,
    studioZoom: 1.0,
    cameraBrightness: 1.0,
    gpuDelegate: 'GPU',
    lowLightActive: false,
    browserCamActive: false,
    browserCamError: null,

    // Hardware Performance Profile
    deviceProfile: initialDeviceProfile,
    perfTierOverride: 'auto',

    // Creative Tools & Air Keyboard
    toolMode: 'write',
    lastDrawTool: 'write',
    keyboardOpen: false,
    typedBuffer: '',
    textStamps: [],

    // Connection
    wsConnected: false,
    wsLatency: 0,
    wsFps: 0,
    cameraActive: false,
    browserRelayActive: false,

    // Drawing
    strokes: [],
    redoStack: [],
    undoHistory: [],
    redoHistory: [],
    shatterBursts: [],
    activeColor: NEON_PALETTE[0],
    colorIndex: 0,
    brushSize: DEFAULT_BRUSH_SIZE,
    bloomIntensity: DEFAULT_BLOOM_INTENSITY,

    // GPU Performance
    lowPerfMode: initialDeviceProfile.activeTier === 'low',
    cameraResetTrigger: 0,

    // Gesture & Calibration
    gesture: 'IDLE',
    holdProgress: 0,
    fingerStates: [false, false, false, false, false],
    pinchRatio: 1.0,
    smoothingPreset: 'balanced',
    minCutoff: 1.6,
    beta: 0.05,
    pinchThreshold: 0.24,
    lowLightBoost: false,

    // UI
    showHandRig: true,
    showCameraPiP: !isMobileViewport(),
    showGestureGuide: false,
    drawerTab: 'gestures',
    mouseMode: true,
    manualModeOverride: false,
    statusBannerDismissed: false,
    onboardingDismissed: false,
    toastMessage: null,

    // Sessions
    sessions: [],
    loadedSessionId: null,

    // Actions
    setAuth: (authUser, authToken) => set({ authUser, authToken }),
    setAuthChecked: (authChecked) => set({ authChecked }),
    logout: () =>
      set({
        authUser: null,
        authToken: null,
        strokes: [],
        textStamps: [],
        redoStack: [],
        undoHistory: [],
        redoHistory: [],
        shatterBursts: [],
        sessions: [],
        loadedSessionId: null,
        keyboardOpen: false,
        browserCamActive: false,
        needsCameraTap: false,
      }),
    toggleCameraFacing: () =>
      set((s) => ({
        cameraFacing: s.cameraFacing === 'user' ? 'environment' : 'user',
        needsCameraTap: false,
        cameraRestartTrigger: s.cameraRestartTrigger + 1,
      })),
    setNeedsCameraTap: (needsCameraTap) => set({ needsCameraTap }),
    requestCameraStart: () =>
      set((s) => ({
        needsCameraTap: false,
        browserCamError: null,
        cameraRestartTrigger: s.cameraRestartTrigger + 1,
      })),
    setPerfTierOverride: (tier) => {
      const current = get().deviceProfile
      const next = buildProfileForTier(current, tier)
      if (typeof document !== 'undefined') {
        document.documentElement.setAttribute('data-perf-tier', next.activeTier)
      }
      set({
        perfTierOverride: tier,
        deviceProfile: next,
        lowPerfMode: next.activeTier === 'low',
      })
    },
    downgradeAutoTier: () => {
      const s = get()
      if (s.perfTierOverride !== 'auto') return null
      const curTier = s.deviceProfile.activeTier
      const nextTier: PerfTier | null =
        curTier === 'high' ? 'medium' : curTier === 'medium' ? 'low' : null
      if (!nextTier) return null
      const next = buildProfileForTier(s.deviceProfile, nextTier)
      if (typeof document !== 'undefined') {
        document.documentElement.setAttribute('data-perf-tier', next.activeTier)
      }
      set({
        perfTierOverride: 'auto',
        deviceProfile: next,
        lowPerfMode: next.activeTier === 'low',
      })
      return nextTier
    },
    setViewMode: (viewMode) => set({ viewMode }),
    setTrackingEngine: (trackingEngine) => set({ trackingEngine }),
    toggleArInspectOrbit: () => set((s) => ({ arInspectOrbit: !s.arInspectOrbit })),
    setFistClearEnabled: (fistClearEnabled) => set({ fistClearEnabled }),
    setHandLockState: (handLockState) => set({ handLockState }),
    setGestureState4: (gestureState) =>
      set((s) => ({
        gestureState,
        hasDetectedHandOnce: s.hasDetectedHandOnce || gestureState !== 'NO_HAND',
      })),
    setHasDetectedHandOnce: (hasDetectedHandOnce) => set({ hasDetectedHandOnce }),
    stampColorShape: (shape) =>
      set((s) => {
        const vw = typeof window !== 'undefined' ? Math.max(1, window.innerWidth) : 1280
        const vh = typeof window !== 'undefined' ? Math.max(1, window.innerHeight) : 720
        const effectiveZoom = s.viewMode === 'ar' && !s.arInspectOrbit ? s.arZoom : 1.0
        const pxPts = buildColorShapePxPoints(shape, vw, vh)
        const points: StrokePoint[] = pxPts.map((pt) => {
          const canon = screenPxToCanonicalNormalized(pt.px, pt.py, effectiveZoom, vw, vh)
          const w = normalizedViewportToARWorld(canon.nx, canon.ny, 0, vw, vh)
          return { x: w.x, y: w.y, z: w.z, nx: canon.nx, ny: canon.ny, v: 0.25 }
        })
        const stroke: Stroke3D = {
          id: `shape-${shape}-${Date.now()}-${++shapeSeq}`,
          color: s.activeColor,
          points,
          brushSize: 0.016,
          strokeKind: 'neon',
          createdAt: Date.now(),
        }
        return {
          strokes: [...s.strokes, stroke],
          undoHistory: [...s.undoHistory, { type: 'stroke', item: stroke }],
          redoStack: [],
          redoHistory: [],
        }
      }),
    setArZoom: (v) => set({ arZoom: Math.max(0.5, Math.min(2.5, Number(v.toFixed(2)))) }),
    setStudioZoom: (v) => set({ studioZoom: Math.max(0.4, Math.min(2.5, Number(v.toFixed(2)))) }),
    zoomIn: (step) =>
      set((s) =>
        s.viewMode === 'ar' && !s.arInspectOrbit
          ? { arZoom: Math.min(2.5, Number((s.arZoom + (step ?? 0.1)).toFixed(2))) }
          : { studioZoom: Math.min(2.5, Number((s.studioZoom + (step ?? 0.2)).toFixed(2))) }
      ),
    zoomOut: (step) =>
      set((s) =>
        s.viewMode === 'ar' && !s.arInspectOrbit
          ? { arZoom: Math.max(0.5, Number((s.arZoom - (step ?? 0.1)).toFixed(2))) }
          : { studioZoom: Math.max(0.4, Number((s.studioZoom - (step ?? 0.2)).toFixed(2))) }
      ),
    resetZoom: () =>
      set((s) =>
        s.viewMode === 'ar' && !s.arInspectOrbit ? { arZoom: 1.0 } : { studioZoom: 1.0 }
      ),
    setCameraBrightness: (v) =>
      set({ cameraBrightness: Math.max(0.4, Math.min(1.8, Number(v.toFixed(2)))) }),
    increaseBrightness: (step = 0.1) =>
      set((s) => ({
        cameraBrightness: Math.min(1.8, Number((s.cameraBrightness + step).toFixed(2))),
      })),
    decreaseBrightness: (step = 0.1) =>
      set((s) => ({
        cameraBrightness: Math.max(0.4, Number((s.cameraBrightness - step).toFixed(2))),
      })),
    resetBrightness: () => set({ cameraBrightness: 1.0 }),
    setBrowserCamState: (active, error = null, delegate) =>
      set((s) => ({
        browserCamActive: active,
        browserCamError: error,
        gpuDelegate: delegate ?? s.gpuDelegate,
      })),
    setLowLightActive: (lowLightActive) => set({ lowLightActive }),

    setToolMode: (mode) =>
      set((s) => {
        if (mode === 'keyboard') {
          const nextOpen = s.toolMode === 'keyboard' ? !s.keyboardOpen : true
          return {
            toolMode: nextOpen ? 'keyboard' : s.lastDrawTool,
            keyboardOpen: nextOpen,
          }
        }
        return {
          toolMode: mode,
          lastDrawTool: mode,
          keyboardOpen: false,
        }
      }),
    setKeyboardOpen: (open) =>
      set((s) => ({
        keyboardOpen: open,
        toolMode: open ? 'keyboard' : s.lastDrawTool,
      })),
    setTypedBuffer: (typedBuffer) => set({ typedBuffer }),
    appendTypedChar: (ch) =>
      set((s) => ({ typedBuffer: s.typedBuffer.length < 180 ? s.typedBuffer + ch : s.typedBuffer })),
    backspaceTypedChar: () =>
      set((s) => ({ typedBuffer: s.typedBuffer.slice(0, -1) })),
    clearTypedBuffer: () => set({ typedBuffer: '' }),
    addTextStamp: (stamp) =>
      set((s) => ({
        textStamps: [...s.textStamps, stamp],
        undoHistory: [...s.undoHistory, { type: 'stamp', item: stamp }],
        redoHistory: [],
        redoStack: [],
      })),

    setWsConnected: (v) => set({ wsConnected: v }),
    setWsTelemetry: (latency, fps, camera) =>
      set({ wsLatency: latency, wsFps: fps, cameraActive: camera }),
    setBrowserRelayActive: (v) => set({ browserRelayActive: v }),
    setGestureState: (gesture, hold) => set({ gesture, holdProgress: hold }),
    setDiagnostics: (fingerStates, pinchRatio) => set({ fingerStates, pinchRatio }),
    setLowPerfMode: (v) => set({ lowPerfMode: v }),
    setCalibration: (partial) =>
      set(() => {
        const next: Partial<HandWallState> = { ...partial }
        if (typeof partial.lowLightBoost === 'boolean') {
          next.cameraBrightness = partial.lowLightBoost ? 1.35 : 1.0
          next.lowLightActive = partial.lowLightBoost
        }
        return next
      }),

    pushStroke: (stroke) =>
      set((s) => ({
        strokes: [...s.strokes, stroke],
        undoHistory: [...s.undoHistory, { type: 'stroke', item: stroke }],
        redoStack: [],
        redoHistory: [],
      })),

    undoStroke: () =>
      set((s) => {
        if (s.undoHistory.length > 0) {
          const last = s.undoHistory[s.undoHistory.length - 1]
          const nextHistory = s.undoHistory.slice(0, -1)
          if (last.type === 'stamp') {
            return {
              textStamps: s.textStamps.filter((t) => t.id !== last.item.id),
              undoHistory: nextHistory,
              redoHistory: [...s.redoHistory, last],
            }
          }
          const bursts = sampleBurstPoints([last.item], 160)
          return {
            strokes: s.strokes.filter((st) => st.id !== last.item.id),
            redoStack: [...s.redoStack, last.item],
            undoHistory: nextHistory,
            redoHistory: [...s.redoHistory, last],
            shatterBursts: [...s.shatterBursts, ...bursts],
          }
        }
        if (s.strokes.length > 0) {
          const last = s.strokes[s.strokes.length - 1]
          const bursts = sampleBurstPoints([last], 160)
          return {
            strokes: s.strokes.slice(0, -1),
            redoStack: [...s.redoStack, last],
            shatterBursts: [...s.shatterBursts, ...bursts],
          }
        }
        return s
      }),

    redoStroke: () =>
      set((s) => {
        if (s.redoHistory.length > 0) {
          const top = s.redoHistory[s.redoHistory.length - 1]
          const nextRedo = s.redoHistory.slice(0, -1)
          if (top.type === 'stamp') {
            return {
              textStamps: [...s.textStamps, top.item],
              undoHistory: [...s.undoHistory, top],
              redoHistory: nextRedo,
            }
          }
          return {
            strokes: [...s.strokes, top.item],
            redoStack: s.redoStack.filter((st) => st.id !== top.item.id),
            undoHistory: [...s.undoHistory, top],
            redoHistory: nextRedo,
          }
        }
        if (s.redoStack.length === 0) return s
        const top = s.redoStack[s.redoStack.length - 1]
        return {
          strokes: [...s.strokes, top],
          redoStack: s.redoStack.slice(0, -1),
        }
      }),

    clearStrokes: (silent = false) =>
      set((s) => {
        const bursts = silent ? [] : sampleBurstPoints(s.strokes, 256)
        return {
          strokes: [],
          textStamps: [],
          redoStack: [],
          undoHistory: [],
          redoHistory: [],
          shatterBursts: [...s.shatterBursts, ...bursts],
        }
      }),

    removeShatterBurst: (id) =>
      set((s) => ({
        shatterBursts: s.shatterBursts.filter((b) => b.id !== id),
      })),

    setColor: (color) => {
      const idx = NEON_PALETTE.indexOf(color)
      set({ activeColor: color, colorIndex: idx >= 0 ? idx : 0 })
    },

    cycleColor: () =>
      set((s) => {
        const nextIdx = (s.colorIndex + 1) % NEON_PALETTE.length
        return { colorIndex: nextIdx, activeColor: NEON_PALETTE[nextIdx] }
      }),

    setBrushSize: (v) => set({ brushSize: v }),
    setBloomIntensity: (v) => set({ bloomIntensity: v }),
    resetCamera: () =>
      set((s) => ({
        cameraResetTrigger: s.cameraResetTrigger + 1,
        studioZoom: 1.0,
      })),

    toggleHandRig: () => set((s) => ({ showHandRig: !s.showHandRig })),
    toggleCameraPiP: () => set((s) => ({ showCameraPiP: !s.showCameraPiP })),
    setCameraPiP: (v) => set({ showCameraPiP: v }),
    toggleGestureGuide: () => set((s) => ({ showGestureGuide: !s.showGestureGuide })),
    setDrawerTab: (tab) => set({ drawerTab: tab }),
    toggleMouseMode: () =>
      set((s) => ({ mouseMode: !s.mouseMode, manualModeOverride: true })),
    setAutoMouseMode: (v) =>
      set((s) => (s.manualModeOverride ? s : { mouseMode: v })),
    dismissStatusBanner: () => set({ statusBannerDismissed: true }),
    dismissOnboarding: () => set({ onboardingDismissed: true }),
    showToast: (msg) => set({ toastMessage: msg }),

    setSessions: (sessions) => set({ sessions }),
    setLoadedSession: (id) => set({ loadedSessionId: id }),
  }))
)
