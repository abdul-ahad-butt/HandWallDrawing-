import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision'
import type {
  GestureType,
  HandGestureState,
  HandLockState,
  LandmarkPoint,
  TriggerEvent,
  ViewMode,
} from '@/types/handwall'
import { OneEuroFilter3D } from './oneEuroFilter'

const MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task'

const MEDIAPIPE_NOISE_PATTERNS = [
  'gl_context.cc',
  'landmark_projection_calculator.cc',
  'Graph successfully started running',
  'Created TensorFlow Lite XNNPACK delegate',
  'OpenGL error checking is disabled',
  'Using NORM_RECT without IMAGE_DIMENSIONS',
]

let mediaPipeLogFilterInstalled = false

function isMediaPipeNoise(args: unknown[]): boolean {
  if (args.length === 0) return false
  const text = args.map((a) => (typeof a === 'string' ? a : String(a ?? ''))).join(' ')
  return MEDIAPIPE_NOISE_PATTERNS.some((pattern) => text.includes(pattern))
}

function installMediaPipeLogFilter() {
  if (mediaPipeLogFilterInstalled || typeof console === 'undefined') return
  mediaPipeLogFilterInstalled = true

  for (const level of ['log', 'info', 'warn', 'error'] as const) {
    const original = console[level].bind(console)
    console[level] = (...args: unknown[]) => {
      if (isMediaPipeNoise(args)) return
      original(...args)
    }
  }
}

// Landmark indices
const WRIST = 0
const THUMB_TIP = 4
const INDEX_MCP = 5
const INDEX_PIP = 6
const INDEX_DIP = 7
const INDEX_TIP = 8
const MIDDLE_MCP = 9
const MIDDLE_PIP = 10
const MIDDLE_TIP = 12
const RING_PIP = 14
const RING_TIP = 16
const PINKY_PIP = 18
const PINKY_TIP = 20

const MAX_JUMP_NORM = 0.18 // Brisk stroke guard without splitting circles/letters
const NO_HAND_DEBOUNCE_MS = 800 // Generous dim-light dropout debounce
const MID_STROKE_OCCLUSION_MS = 240 // Mid-stroke continuity buffer
const PINCH_ENTER_RATIO = 0.24 // Default tight intentional "pencil-grab" pinch
const PINCH_EXIT_RATIO = 0.34 // Clean hysteresis exit
const PINCH_MAX_DY = 0.055 // Thumb & index tips must touch near same vertical height
const WRITE_MIN_PINCH_RATIO = 0.24 // Pointing finger won't falsely trigger Cursor Pinch
const FIST_CLEAR_HOLD_MS = 1400 // Continuous fist hold duration when Fist Clear enabled
const FIST_CLEAR_COOLDOWN_MS = 1500
const EMPTY_LANDMARKS: LandmarkPoint[] = []

function dist2d(a: LandmarkPoint, b: LandmarkPoint): number {
  return Math.hypot(a.x - b.x, a.y - b.y)
}

function angleDeg2d(a: LandmarkPoint, b: LandmarkPoint, c: LandmarkPoint): number {
  const v1x = a.x - b.x
  const v1y = a.y - b.y
  const v2x = c.x - b.x
  const v2y = c.y - b.y
  const n1 = Math.hypot(v1x, v1y)
  const n2 = Math.hypot(v2x, v2y)
  if (n1 < 1e-6 || n2 < 1e-6) return 180.0
  const cos = Math.max(-1.0, Math.min(1.0, (v1x * v2x + v1y * v2y) / (n1 * n2)))
  return (Math.acos(cos) * 180.0) / Math.PI
}

export interface ARGestureFrameResult {
  gestureState: HandGestureState
  lockState: HandLockState
  gesture: GestureType
  confidence: number
  holdProgress: number
  triggerEvent: TriggerEvent
  fingerStates: [boolean, boolean, boolean, boolean, boolean]
  pinchRatio: number
  landmarksMirrored: LandmarkPoint[]
  tipMirrored: LandmarkPoint | null
  pinchCursorMirrored: LandmarkPoint | null
  spikeRejected: boolean
  twoHandZoomActive: boolean
  twoHandZoomDelta: number
}

export interface ARGestureOptions {
  viewMode: ViewMode
  orbitEnabled: boolean
  fistClearEnabled: boolean
  pinchThreshold: number
  minCutoff?: number
  beta?: number
  mirrorX?: boolean
  numHands?: 1 | 2
  minInferenceIntervalMs?: number
}

/**
 * Zero-GC Strict 4-State AR/3D Gesture State Machine (+ optional 2-hand pinch-spread zoom & fist clear):
 *  - NO_HAND (> 800ms absence)
 *  - HAND_DETECTED_IDLE (fist, closed hand, open palm, or 2+ fingers — drawing strictly OFF)
 *  - DRAWING_SINGLE_FINGER (Rule A: index up & middle curled — 240ms occlusion grace + 2-frame exit confirm)
 *  - CURSOR_PINCH (Rule B: intentional tight pencil-grab pinch < pinchThreshold)
 */
export class ARHandGestureProcessor {
  private currentState: HandGestureState = 'NO_HAND'
  private lastHandSeenMs: number | null = null
  private fingerStates: [boolean, boolean, boolean, boolean, boolean] = [
    false,
    false,
    false,
    false,
    false,
  ]
  private isPinching = false
  private prevTwoHandSpan: number | null = null
  private drawExitFrames = 0
  private fistStartMs: number | null = null
  private fistCooldownUntilMs = 0
  private activeMinCutoff = 1.6
  private activeBeta = 0.05

  private prevTipMirrored: LandmarkPoint = { x: 0, y: 0, z: 0 }
  private hasPrevTip = false
  private prevCursorMirrored: LandmarkPoint = { x: 0, y: 0, z: 0 }
  private hasPrevCursor = false

  // Pre-allocated zero-GC landmark & cursor output buffers
  private smoothedBuf: LandmarkPoint[] = Array.from({ length: 21 }, () => ({ x: 0, y: 0, z: 0 }))
  private pinchCursorBuf: LandmarkPoint = { x: 0, y: 0, z: 0 }

  private filters: OneEuroFilter3D[] = Array.from(
    { length: 21 },
    () => new OneEuroFilter3D(1.6, 0.05, 1.0, 60.0, 0.003)
  )
  private cursorFilter = new OneEuroFilter3D(1.4, 0.04, 1.0, 60.0, 0.002)

  setFilterParams(minCutoff: number, beta: number) {
    if (
      Math.abs(minCutoff - this.activeMinCutoff) < 1e-4 &&
      Math.abs(beta - this.activeBeta) < 1e-4
    ) {
      return
    }
    this.activeMinCutoff = minCutoff
    this.activeBeta = beta
    for (const f of this.filters) {
      f.setParams(minCutoff, beta, 1.0, 0.003)
    }
  }

  reset() {
    this.currentState = 'NO_HAND'
    this.lastHandSeenMs = null
    this.fingerStates[0] = false
    this.fingerStates[1] = false
    this.fingerStates[2] = false
    this.fingerStates[3] = false
    this.fingerStates[4] = false
    this.isPinching = false
    this.prevTwoHandSpan = null
    this.drawExitFrames = 0
    this.fistStartMs = null
    this.hasPrevTip = false
    this.hasPrevCursor = false
    for (const f of this.filters) f.reset()
    this.cursorFilter.reset()
  }

  processNoHand(nowMs = performance.now()): ARGestureFrameResult {
    this.prevTwoHandSpan = null
    const gap = this.lastHandSeenMs !== null ? nowMs - this.lastHandSeenMs : Infinity

    // 240ms mid-stroke occlusion grace so momentary dips don't chop letters
    if (this.currentState === 'DRAWING_SINGLE_FINGER' && gap < MID_STROKE_OCCLUSION_MS) {
      return {
        gestureState: 'DRAWING_SINGLE_FINGER',
        lockState: 'WRITING',
        gesture: 'DRAW_3D',
        confidence: 0,
        holdProgress: 0,
        triggerEvent: null,
        fingerStates: [...this.fingerStates],
        pinchRatio: 1.0,
        landmarksMirrored: EMPTY_LANDMARKS,
        tipMirrored: this.hasPrevTip ? this.prevTipMirrored : null,
        pinchCursorMirrored: null,
        spikeRejected: false,
        twoHandZoomActive: false,
        twoHandZoomDelta: 0,
      }
    }

    // 800ms absence debounce before emitting NO_HAND ("Show Hand")
    if (this.currentState !== 'NO_HAND' && gap < NO_HAND_DEBOUNCE_MS) {
      this.currentState = 'HAND_DETECTED_IDLE'
      return {
        gestureState: 'HAND_DETECTED_IDLE',
        lockState: 'HAND_READY',
        gesture: 'HOVER',
        confidence: 0,
        holdProgress: 0,
        triggerEvent: null,
        fingerStates: [...this.fingerStates],
        pinchRatio: 1.0,
        landmarksMirrored: EMPTY_LANDMARKS,
        tipMirrored: this.hasPrevTip ? this.prevTipMirrored : null,
        pinchCursorMirrored: this.hasPrevCursor ? this.prevCursorMirrored : null,
        spikeRejected: false,
        twoHandZoomActive: false,
        twoHandZoomDelta: 0,
      }
    }

    this.currentState = 'NO_HAND'
    this.lastHandSeenMs = null
    this.isPinching = false
    this.hasPrevTip = false
    this.hasPrevCursor = false
    this.fingerStates[0] = false
    this.fingerStates[1] = false
    this.fingerStates[2] = false
    this.fingerStates[3] = false
    this.fingerStates[4] = false

    return {
      gestureState: 'NO_HAND',
      lockState: 'WAITING_FOR_HAND',
      gesture: 'IDLE',
      confidence: 0,
      holdProgress: 0,
      triggerEvent: null,
      fingerStates: [false, false, false, false, false],
      pinchRatio: 1.0,
      landmarksMirrored: EMPTY_LANDMARKS,
      tipMirrored: null,
      pinchCursorMirrored: null,
      spikeRejected: false,
      twoHandZoomActive: false,
      twoHandZoomDelta: 0,
    }
  }

  processHand(
    rawLandmarks: LandmarkPoint[],
    rawConfidence: number,
    nowMs: number,
    opts: ARGestureOptions,
    alreadyMirrored = false,
    secondaryLandmarks?: LandmarkPoint[] | null,
    secondaryConfidence = 0
  ): ARGestureFrameResult {
    if (!rawLandmarks || rawLandmarks.length < 21 || rawConfidence < 0.40) {
      this.fistStartMs = null
      return this.processNoHand(nowMs)
    }

    if (typeof opts.minCutoff === 'number' && typeof opts.beta === 'number') {
      this.setFilterParams(opts.minCutoff, opts.beta)
    }

    this.lastHandSeenMs = nowMs
    const tsSec = nowMs / 1000.0
    const shouldMirror = !alreadyMirrored && opts.mirrorX !== false

    for (let i = 0; i < 21; i++) {
      const lm = rawLandmarks[i]
      const mx = shouldMirror ? 1.0 - lm.x : lm.x
      const [fx, fy, fz] = this.filters[i].filter(mx, lm.y, lm.z, tsSec)
      const dst = this.smoothedBuf[i]
      dst.x = fx
      dst.y = fy
      dst.z = fz
    }

    const smoothed = this.smoothedBuf
    const wrist = smoothed[WRIST]
    const palmScale = Math.max(dist2d(wrist, smoothed[MIDDLE_MCP]), 0.04)

    const thumbTip = smoothed[THUMB_TIP]
    const indexTip = smoothed[INDEX_TIP]
    const indexPip = smoothed[INDEX_PIP]
    const pinchDist = dist2d(thumbTip, indexTip)
    const pinchRatio = Number((pinchDist / palmScale).toFixed(3))

    const rawMidX = (thumbTip.x + indexTip.x) * 0.5
    const rawMidY = (thumbTip.y + indexTip.y) * 0.5
    const rawMidZ = (thumbTip.z + indexTip.z) * 0.5
    const [cx, cy, cz] = this.cursorFilter.filter(rawMidX, rawMidY, rawMidZ, tsSec)
    this.pinchCursorBuf.x = cx
    this.pinchCursorBuf.y = cy
    this.pinchCursorBuf.z = cz
    this.prevCursorMirrored.x = cx
    this.prevCursorMirrored.y = cy
    this.prevCursorMirrored.z = cz
    this.hasPrevCursor = true

    const idxDistTip = dist2d(wrist, indexTip)
    const idxDistPip = dist2d(wrist, indexPip)
    const idxPipAngle = angleDeg2d(smoothed[INDEX_MCP], indexPip, smoothed[INDEX_DIP])

    const midDistTip = dist2d(wrist, smoothed[MIDDLE_TIP])
    const midDistPip = dist2d(wrist, smoothed[MIDDLE_PIP])
    const rngExtended = dist2d(wrist, smoothed[RING_TIP]) > dist2d(wrist, smoothed[RING_PIP]) * 1.12
    const pnkExtended = dist2d(wrist, smoothed[PINKY_TIP]) > dist2d(wrist, smoothed[PINKY_PIP]) * 1.12
    const thumbExtended = dist2d(wrist, thumbTip) > palmScale * 1.05

    const indexUp = indexTip.y < indexPip.y - 0.035 && idxDistTip > idxDistPip * 1.12
    const indexExtended = indexUp || (idxDistTip > idxDistPip * 1.15 && idxPipAngle > 138.0)
    const middleCurled = midDistTip < midDistPip * 1.12
    const middleExtended = midDistTip > midDistPip * 1.14
    const twoPlusFingersUp =
      (indexExtended && middleExtended) ||
      (indexExtended && rngExtended) ||
      (indexExtended && pnkExtended) ||
      (middleExtended && rngExtended)

    this.fingerStates[0] = thumbExtended
    this.fingerStates[1] = indexExtended
    this.fingerStates[2] = middleExtended
    this.fingerStates[3] = rngExtended
    this.fingerStates[4] = pnkExtended

    // Optional 2-Hand Pinch-Spread Zoom on Medium / High devices
    let twoHandZoomActive = false
    let twoHandZoomDelta = 0
    if (
      (opts.numHands ?? 1) >= 2 &&
      secondaryLandmarks &&
      secondaryLandmarks.length >= 21 &&
      secondaryConfidence >= 0.42
    ) {
      const sWrist = secondaryLandmarks[WRIST]
      const sMidMcp = secondaryLandmarks[MIDDLE_MCP]
      const sPalm = Math.max(
        Math.hypot(sMidMcp.x - sWrist.x, sMidMcp.y - sWrist.y),
        0.04
      )
      const sThumb = secondaryLandmarks[THUMB_TIP]
      const sIdx = secondaryLandmarks[INDEX_TIP]
      const sPinchRatio = Math.hypot(sThumb.x - sIdx.x, sThumb.y - sIdx.y) / sPalm
      const h0Pinching = pinchRatio < 0.28 && Math.abs(thumbTip.y - indexTip.y) < 0.075
      const h1Pinching = sPinchRatio < 0.28 && Math.abs(sThumb.y - sIdx.y) < 0.075

      if (h0Pinching && h1Pinching) {
        twoHandZoomActive = true
        const h1MidXRaw = (sThumb.x + sIdx.x) * 0.5
        const h1MidX = shouldMirror ? 1.0 - h1MidXRaw : h1MidXRaw
        const h1MidY = (sThumb.y + sIdx.y) * 0.5
        const span = Math.hypot(h1MidX - cx, h1MidY - cy)
        if (this.prevTwoHandSpan !== null) {
          const rawDelta = span - this.prevTwoHandSpan
          if (Math.abs(rawDelta) > 0.003) {
            twoHandZoomDelta = rawDelta * 3.0
          }
        }
        this.prevTwoHandSpan = span
      } else {
        this.prevTwoHandSpan = null
      }
    } else {
      this.prevTwoHandSpan = null
    }

    if (twoHandZoomActive) {
      this.isPinching = false
      this.currentState = 'HAND_DETECTED_IDLE'
      return {
        gestureState: 'HAND_DETECTED_IDLE',
        lockState: 'HAND_READY',
        gesture: 'ZOOM_3D',
        confidence: rawConfidence,
        holdProgress: 0,
        triggerEvent: null,
        fingerStates: [...this.fingerStates],
        pinchRatio,
        landmarksMirrored: smoothed,
        tipMirrored: this.hasPrevTip ? this.prevTipMirrored : indexTip,
        pinchCursorMirrored: this.pinchCursorBuf,
        spikeRejected: false,
        twoHandZoomActive: true,
        twoHandZoomDelta,
      }
    }

    // Rule B: Live Pinch Sensitivity calibration slider (0.15 - 0.45) + exit hysteresis (+0.10)
    const enterPinch =
      typeof opts.pinchThreshold === 'number' && opts.pinchThreshold > 0
        ? opts.pinchThreshold
        : PINCH_ENTER_RATIO
    const exitPinch = Math.min(0.62, enterPinch + 0.1)
    const tipHeightDiff = Math.abs(thumbTip.y - indexTip.y)
    const canStartPinch = !indexUp && pinchRatio < enterPinch && tipHeightDiff < PINCH_MAX_DY
    const canKeepPinch =
      this.isPinching && !indexUp && pinchRatio <= exitPinch && tipHeightDiff < PINCH_MAX_DY + 0.025

    // Rule A: Single vertical index pointing wins over foreshortened thumb distance
    const singleFingerRuleA =
      indexUp && middleCurled && !rngExtended && pinchRatio > Math.min(WRITE_MIN_PINCH_RATIO, enterPinch)
    const singleFingerHorizontal =
      !singleFingerRuleA &&
      !canStartPinch &&
      !canKeepPinch &&
      indexExtended &&
      middleCurled &&
      !twoPlusFingersUp &&
      pinchRatio > enterPinch + 0.04

    let spikeRejected = false
    if (this.hasPrevTip && this.currentState === 'DRAWING_SINGLE_FINGER') {
      const jump = Math.hypot(
        indexTip.x - this.prevTipMirrored.x,
        indexTip.y - this.prevTipMirrored.y
      )
      if (jump > MAX_JUMP_NORM) {
        spikeRejected = true
      }
    }
    if (!spikeRejected) {
      this.prevTipMirrored.x = indexTip.x
      this.prevTipMirrored.y = indexTip.y
      this.prevTipMirrored.z = indexTip.z
      this.hasPrevTip = true
    }

    // Closed fist check (all fingers folded tight toward palm)
    const isClosedFist =
      !indexExtended &&
      !middleExtended &&
      !rngExtended &&
      !pnkExtended &&
      idxDistTip < idxDistPip * 1.15 &&
      midDistTip < midDistPip * 1.15

    let nextState: HandGestureState = 'HAND_DETECTED_IDLE'
    if (singleFingerRuleA) {
      this.isPinching = false
      this.drawExitFrames = 0
      nextState = spikeRejected ? 'HAND_DETECTED_IDLE' : 'DRAWING_SINGLE_FINGER'
    } else if (canStartPinch || canKeepPinch) {
      this.isPinching = true
      this.drawExitFrames = 0
      nextState = 'CURSOR_PINCH'
    } else if (singleFingerHorizontal) {
      this.isPinching = false
      this.drawExitFrames = 0
      nextState = spikeRejected ? 'HAND_DETECTED_IDLE' : 'DRAWING_SINGLE_FINGER'
    } else {
      this.isPinching = false
      // 2-frame exit confirmation avoids single-frame micro-flicker chopping squares & letters
      if (
        this.currentState === 'DRAWING_SINGLE_FINGER' &&
        !isClosedFist &&
        !twoPlusFingersUp &&
        !spikeRejected &&
        this.drawExitFrames < 1
      ) {
        this.drawExitFrames += 1
        nextState = 'DRAWING_SINGLE_FINGER'
      } else {
        this.drawExitFrames = 0
        nextState = 'HAND_DETECTED_IDLE'
      }
    }

    // Optional 1.4s Fist Hold Clear Gesture (only active when fistClearEnabled === true)
    let holdProgress = 0
    let triggerEvent: TriggerEvent = null
    if (opts.fistClearEnabled && isClosedFist && nextState === 'HAND_DETECTED_IDLE') {
      if (nowMs >= this.fistCooldownUntilMs) {
        if (this.fistStartMs === null) {
          this.fistStartMs = nowMs
        }
        const elapsed = nowMs - this.fistStartMs
        holdProgress = Math.min(1, Math.max(0, elapsed / FIST_CLEAR_HOLD_MS))
        if (holdProgress >= 1) {
          triggerEvent = 'CLEAR_CANVAS'
          holdProgress = 0
          this.fistStartMs = null
          this.fistCooldownUntilMs = nowMs + FIST_CLEAR_COOLDOWN_MS
        }
      }
    } else {
      this.fistStartMs = null
    }

    this.currentState = nextState

    const gesture: GestureType =
      nextState === 'DRAWING_SINGLE_FINGER'
        ? 'DRAW_3D'
        : triggerEvent === 'CLEAR_CANVAS'
          ? 'CLEAR_CANVAS'
          : 'HOVER'
    const lockState: HandLockState =
      nextState === 'DRAWING_SINGLE_FINGER' ? 'WRITING' : 'HAND_READY'

    return {
      gestureState: nextState,
      lockState,
      gesture,
      confidence: rawConfidence,
      holdProgress,
      triggerEvent,
      fingerStates: [...this.fingerStates],
      pinchRatio,
      landmarksMirrored: smoothed,
      tipMirrored: indexTip,
      pinchCursorMirrored: this.pinchCursorBuf,
      spikeRejected,
      twoHandZoomActive: false,
      twoHandZoomDelta: 0,
    }
  }
}

export interface BrowserStartConfig {
  cameraWidth: number
  cameraHeight: number
  cameraFps: number
  numHands: 1 | 2
  preferCpuDelegate: boolean
  facingMode: 'user' | 'environment'
  minInferenceIntervalMs: number
}

export interface BrowserTrackerCallbacks {
  onFrameResult: (
    result: ARGestureFrameResult,
    fps: number,
    lowLightActive: boolean,
    delegate: 'GPU' | 'CPU'
  ) => void
  onFallbackToBackend: (reason: string) => void
  onCameraStreamReady?: (stream: MediaStream) => void
  onCameraError?: (reason: string, needsUserGesture?: boolean) => void
}

/**
 * Adaptive Hardware-Aware Browser HandLandmarker Pipeline:
 *  - Tailors camera resolution, FPS, and numHands (1 or 2) from deviceProfiler
 *  - Handles iOS Safari playsInline / webkit-playsinline + user-gesture recovery
 *  - Auto-falls back GPU -> CPU on Safari / Firefox / budget mobile drivers
 *  - Supports mirrored front ('user') and unmirrored rear ('environment') camera feeds
 */
export class BrowserHandTracker {
  private landmarker: HandLandmarker | null = null
  private delegate: 'GPU' | 'CPU' = 'GPU'
  private configuredNumHands: 1 | 2 = 1
  private video: HTMLVideoElement | null = null
  private stream: MediaStream | null = null
  private rafId: number | null = null
  private running = false
  private lastVideoTime = -1
  private fps = 0
  private lastFpsTs: number | null = null

  public readonly processor = new ARHandGestureProcessor()
  private hwZoomMin: number | null = null
  private hwZoomMax: number | null = null

  async applyHardwareZoom(targetArZoom: number): Promise<number> {
    const track = this.stream?.getVideoTracks()[0]
    if (!track || this.hwZoomMin === null || this.hwZoomMax === null || this.hwZoomMin <= 0) {
      return 1.0
    }
    const desiredRatio = Math.max(1.0, targetArZoom)
    const targetVal = Math.max(
      this.hwZoomMin,
      Math.min(this.hwZoomMax, this.hwZoomMin * desiredRatio)
    )
    try {
      await track.applyConstraints({
        advanced: [{ zoom: targetVal } as MediaTrackConstraintSet],
      })
      return Math.max(1.0, targetVal / this.hwZoomMin)
    } catch {
      return 1.0
    }
  }

  async applyProfileConstraints(cameraWidth: number, cameraHeight: number, cameraFps: number, numHands: 1 | 2) {
    if (this.landmarker && this.configuredNumHands !== numHands) {
      try {
        await this.landmarker.setOptions({ numHands })
        this.configuredNumHands = numHands
      } catch {
        // ignore if unsupported live
      }
    }
    const track = this.stream?.getVideoTracks()[0]
    if (track) {
      await track
        .applyConstraints({
          width: { ideal: cameraWidth },
          height: { ideal: cameraHeight },
          frameRate: { ideal: cameraFps, max: 60 },
        })
        .catch(() => {})
    }
  }

  async initLandmarker(numHands: 1 | 2, _preferCpuDelegate = false): Promise<'GPU' | 'CPU'> {
    if (this.landmarker) {
      if (this.configuredNumHands !== numHands) {
        try {
          await this.landmarker.setOptions({ numHands })
          this.configuredNumHands = numHands
        } catch {
          // recreate if runtime doesn't support live numHands switch
          try {
            this.landmarker.close()
          } catch {
            // ignore
          }
          this.landmarker = null
        }
      }
      if (this.landmarker) return this.delegate
    }

    installMediaPipeLogFilter()

    let vision
    try {
      vision = await FilesetResolver.forVisionTasks('/mediapipe/wasm')
    } catch {
      vision = await FilesetResolver.forVisionTasks(
        'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision/wasm'
      )
    }

    const commonOpts = {
      runningMode: 'VIDEO' as const,
      numHands,
      minHandDetectionConfidence: 0.40,
      minHandPresenceConfidence: 0.40,
      minTrackingConfidence: 0.40,
    }

    // Always try hardware GPU first across all device tiers; fall back to CPU only on runtime failure
    const order: ReadonlyArray<'GPU' | 'CPU'> = ['GPU', 'CPU']
    let lastErr: unknown = null

    for (const candidate of order) {
      try {
        this.landmarker = await HandLandmarker.createFromOptions(vision, {
          baseOptions: { modelAssetPath: MODEL_URL, delegate: candidate },
          ...commonOpts,
        })
        this.delegate = candidate
        this.configuredNumHands = numHands
        return this.delegate
      } catch (err) {
        lastErr = err
      }
    }

    throw lastErr instanceof Error ? lastErr : new Error('HandLandmarker initialization failed')
  }

  async start(
    videoEl: HTMLVideoElement,
    config: BrowserStartConfig,
    getOptions: () => ARGestureOptions & { lowLightBoostEnabled: boolean },
    callbacks: BrowserTrackerCallbacks
  ) {
    this.stop()
    this.video = videoEl
    this.running = true

    videoEl.setAttribute('playsinline', 'true')
    videoEl.setAttribute('webkit-playsinline', 'true')
    videoEl.muted = true

    if (!navigator.mediaDevices?.getUserMedia) {
      this.running = false
      callbacks.onCameraError?.('Camera API unavailable', false)
      callbacks.onFallbackToBackend('getUserMedia unavailable')
      return
    }

    try {
      try {
        this.stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: config.facingMode },
            width: { ideal: config.cameraWidth },
            height: { ideal: config.cameraHeight },
            frameRate: { ideal: config.cameraFps, max: 60 },
          },
          audio: false,
        })
      } catch {
        try {
          this.stream = await navigator.mediaDevices.getUserMedia({
            video: {
              facingMode: config.facingMode,
              width: { ideal: 640 },
              height: { ideal: 480 },
              frameRate: { ideal: 30 },
            },
            audio: false,
          })
        } catch {
          this.stream = await navigator.mediaDevices.getUserMedia({
            video: true,
            audio: false,
          })
        }
      }

      if (!this.running) {
        this.stream?.getTracks().forEach((t) => t.stop())
        this.stream = null
        return
      }

      const track = this.stream.getVideoTracks()[0]
      const caps = track?.getCapabilities?.() as
        | (MediaTrackCapabilities & { zoom?: { min?: number; max?: number } })
        | undefined
      if (track && caps?.zoom?.min !== undefined && caps?.zoom?.max !== undefined) {
        this.hwZoomMin = caps.zoom.min
        this.hwZoomMax = caps.zoom.max
        await track
          .applyConstraints({ advanced: [{ zoom: caps.zoom.min } as MediaTrackConstraintSet] })
          .catch(() => {})
      } else {
        this.hwZoomMin = null
        this.hwZoomMax = null
      }

      videoEl.srcObject = this.stream
      await videoEl.play()
      callbacks.onCameraStreamReady?.(this.stream)
    } catch (err) {
      this.running = false
      const errName = err instanceof DOMException ? err.name : ''
      const msg = err instanceof Error ? err.message : 'Camera permission denied'
      const needsGesture =
        errName === 'NotAllowedError' || /user gesture|not allowed|permission/i.test(msg)
      callbacks.onCameraError?.(msg, needsGesture)
      return
    }

    try {
      await this.initLandmarker(config.numHands, config.preferCpuDelegate)
    } catch (err) {
      callbacks.onFallbackToBackend(
        err instanceof Error ? err.message : 'HandLandmarker load failed'
      )
      return
    }

    const tick = () => {
      if (!this.running || !this.video || !this.landmarker) return

      const v = this.video
      const nowMs = performance.now()
      const opts = getOptions()

      if (v.readyState >= 2 && v.videoWidth > 0 && v.currentTime !== this.lastVideoTime) {
        this.lastVideoTime = v.currentTime

        if (this.lastFpsTs !== null) {
          const dt = (nowMs - this.lastFpsTs) / 1000.0
          // Skip multi-second shader-warmup spikes so FPS EMA initializes smoothly without false low-FPS trigger
          if (dt > 1e-4 && dt < 1.0) {
            const inst = Math.min(120, 1.0 / dt)
            this.fps = this.fps === 0 ? inst : this.fps * 0.85 + inst * 0.15
          }
        }
        this.lastFpsTs = nowMs

        const result = this.landmarker.detectForVideo(v, nowMs)
        const handLms = result.landmarks?.[0]
        const score = result.handedness?.[0]?.[0]?.score ?? 0.9
        const secondLms = result.landmarks?.[1] ?? null
        const secondScore = result.handedness?.[1]?.[0]?.score ?? 0.9

        const frameRes = handLms
          ? this.processor.processHand(
              handLms,
              score,
              nowMs,
              opts,
              false,
              secondLms,
              secondScore
            )
          : this.processor.processNoHand(nowMs)

        callbacks.onFrameResult(frameRes, this.fps, opts.lowLightBoostEnabled, this.delegate)
      }

      this.rafId = requestAnimationFrame(tick)
    }

    this.rafId = requestAnimationFrame(tick)
  }

  stop() {
    this.running = false
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId)
      this.rafId = null
    }
    this.lastVideoTime = -1
    this.lastFpsTs = null
    this.fps = 0
    this.processor.reset()

    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop())
      this.stream = null
    }
    if (this.video) {
      this.video.srcObject = null
      this.video = null
    }
  }

  dispose() {
    this.stop()
    if (this.landmarker) {
      try {
        this.landmarker.close()
      } catch {
        // ignore
      }
      this.landmarker = null
    }
  }
}
