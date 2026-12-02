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

const MAX_JUMP_NORM = 0.18 // Brisk stroke protection without splitting smooth circles/letters
const NO_HAND_DEBOUNCE_MS = 800 // Generous absence debounce so brief dim-light dips never reset tracking
const MID_STROKE_OCCLUSION_MS = 240 // Mid-stroke continuity buffer during fast drawing
const PINCH_ENTER_RATIO = 0.22 // Tight intentional "pencil-grab" pinch (thumb + index tips touching)
const PINCH_EXIT_RATIO = 0.32 // Clean hysteresis exit
const PINCH_MAX_DY = 0.055 // Thumb & index tips must be near the same vertical height
const WRITE_MIN_PINCH_RATIO = 0.24 // Pointing a single finger toward camera won't hijack into Cursor Pinch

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
}

export interface ARGestureOptions {
  viewMode: ViewMode
  orbitEnabled: boolean
  fistClearEnabled: boolean
  pinchThreshold: number
}

/**
 * Strict 4-State AR/3D Gesture State Machine:
 *  - NO_HAND (> 400ms absence)
 *  - HAND_DETECTED_IDLE (fist, closed hand, open palm, or 2+ fingers up — drawing strictly OFF)
 *  - DRAWING_SINGLE_FINGER (index clearly extended, middle curled, not pinching — 180ms occlusion grace)
 *  - CURSOR_PINCH (thumb + index pinch < 0.36, hysteresis exit > 0.48 — controls UI buttons & sliders)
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

  private prevTipMirrored: LandmarkPoint | null = null
  private prevCursorMirrored: LandmarkPoint | null = null

  private filters: OneEuroFilter3D[] = Array.from(
    { length: 21 },
    () => new OneEuroFilter3D(1.6, 0.05, 1.0, 60.0, 0.003)
  )
  private cursorFilter = new OneEuroFilter3D(1.4, 0.04, 1.0, 60.0, 0.002)

  setFilterParams(minCutoff: number, beta: number) {
    for (const f of this.filters) {
      f.setParams(minCutoff, beta, 1.0, 0.003)
    }
  }

  reset() {
    this.currentState = 'NO_HAND'
    this.lastHandSeenMs = null
    this.fingerStates = [false, false, false, false, false]
    this.isPinching = false
    this.prevTipMirrored = null
    this.prevCursorMirrored = null
    for (const f of this.filters) f.reset()
    this.cursorFilter.reset()
  }

  processNoHand(nowMs = performance.now()): ARGestureFrameResult {
    const gap = this.lastHandSeenMs !== null ? nowMs - this.lastHandSeenMs : Infinity

    // 180ms mid-stroke occlusion grace so momentary dips don't chop letters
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
        landmarksMirrored: [],
        tipMirrored: this.prevTipMirrored,
        pinchCursorMirrored: null,
        spikeRejected: false,
      }
    }

    // 400ms total absence debounce before emitting NO_HAND ("Show Hand")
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
        landmarksMirrored: [],
        tipMirrored: this.prevTipMirrored,
        pinchCursorMirrored: this.prevCursorMirrored,
        spikeRejected: false,
      }
    }

    this.currentState = 'NO_HAND'
    this.lastHandSeenMs = null
    this.isPinching = false
    this.prevTipMirrored = null
    this.prevCursorMirrored = null
    this.fingerStates = [false, false, false, false, false]

    return {
      gestureState: 'NO_HAND',
      lockState: 'WAITING_FOR_HAND',
      gesture: 'IDLE',
      confidence: 0,
      holdProgress: 0,
      triggerEvent: null,
      fingerStates: [false, false, false, false, false],
      pinchRatio: 1.0,
      landmarksMirrored: [],
      tipMirrored: null,
      pinchCursorMirrored: null,
      spikeRejected: false,
    }
  }

  processHand(
    rawLandmarks: LandmarkPoint[],
    rawConfidence: number,
    nowMs: number,
    opts: ARGestureOptions,
    alreadyMirrored = false
  ): ARGestureFrameResult {
    if (!rawLandmarks || rawLandmarks.length < 21 || rawConfidence < 0.42) {
      return this.processNoHand(nowMs)
    }

    this.lastHandSeenMs = nowMs
    const tsSec = nowMs / 1000.0

    const smoothed: LandmarkPoint[] = rawLandmarks.map((lm, i) => {
      const mx = alreadyMirrored ? lm.x : 1.0 - lm.x
      const [fx, fy, fz] = this.filters[i].filter(mx, lm.y, lm.z, tsSec)
      return { x: fx, y: fy, z: fz }
    })

    const wrist = smoothed[WRIST]
    const palmScale = Math.max(dist2d(wrist, smoothed[MIDDLE_MCP]), 0.04)

    // Pinch vs Single-Finger posture checks with Rule A / Rule B / Rule C separation
    const thumbTip = smoothed[THUMB_TIP]
    const indexTip = smoothed[INDEX_TIP]
    const indexPip = smoothed[INDEX_PIP]
    const pinchDist = dist2d(thumbTip, indexTip)
    const pinchRatio = Number((pinchDist / palmScale).toFixed(3))

    const rawMidX = (thumbTip.x + indexTip.x) * 0.5
    const rawMidY = (thumbTip.y + indexTip.y) * 0.5
    const rawMidZ = (thumbTip.z + indexTip.z) * 0.5
    const [cx, cy, cz] = this.cursorFilter.filter(rawMidX, rawMidY, rawMidZ, tsSec)
    const pinchCursorMirrored: LandmarkPoint = { x: cx, y: cy, z: cz }
    this.prevCursorMirrored = pinchCursorMirrored

    const idxDistTip = dist2d(wrist, indexTip)
    const idxDistPip = dist2d(wrist, indexPip)
    const idxPipAngle = angleDeg2d(smoothed[INDEX_MCP], indexPip, smoothed[INDEX_DIP])

    const midDistTip = dist2d(wrist, smoothed[MIDDLE_TIP])
    const midDistPip = dist2d(wrist, smoothed[MIDDLE_PIP])
    const rngExtended = dist2d(wrist, smoothed[RING_TIP]) > dist2d(wrist, smoothed[RING_PIP]) * 1.12
    const pnkExtended = dist2d(wrist, smoothed[PINKY_TIP]) > dist2d(wrist, smoothed[PINKY_PIP]) * 1.12
    const thumbExtended = dist2d(wrist, thumbTip) > palmScale * 1.05

    // Rule A: Index pointing straight up (never hijacked by foreshortened thumb pinch)
    const indexUp =
      indexTip.y < indexPip.y - 0.035 &&
      idxDistTip > idxDistPip * 1.12
    const indexExtended = indexUp || (idxDistTip > idxDistPip * 1.15 && idxPipAngle > 138.0)
    const middleCurled = midDistTip < midDistPip * 1.12
    const middleExtended = midDistTip > midDistPip * 1.14
    const twoPlusFingersUp =
      (indexExtended && middleExtended) ||
      (indexExtended && rngExtended) ||
      (indexExtended && pnkExtended) ||
      (middleExtended && rngExtended)
    this.fingerStates = [thumbExtended, indexExtended, middleExtended, rngExtended, pnkExtended]

    // Rule B: Intentional thumb + index tips touching at same height (and NOT index pointing straight up)
    const enterPinch = Math.min(PINCH_ENTER_RATIO, opts.pinchThreshold || PINCH_ENTER_RATIO)
    const exitPinch = Math.max(PINCH_EXIT_RATIO, enterPinch + 0.1)
    const tipHeightDiff = Math.abs(thumbTip.y - indexTip.y)
    const canStartPinch = !indexUp && pinchRatio < enterPinch && tipHeightDiff < PINCH_MAX_DY
    const canKeepPinch =
      this.isPinching && !indexUp && pinchRatio <= exitPinch && tipHeightDiff < PINCH_MAX_DY + 0.025

    // Rule A overrides Rule B whenever single index finger is clearly pointing up
    const singleFingerRuleA = indexUp && middleCurled && !rngExtended && pinchRatio > WRITE_MIN_PINCH_RATIO
    const singleFingerHorizontal =
      !singleFingerRuleA &&
      !canStartPinch &&
      !canKeepPinch &&
      indexExtended &&
      middleCurled &&
      !twoPlusFingersUp &&
      pinchRatio > 0.3

    // Jump-spike guard while writing
    let spikeRejected = false
    if (this.prevTipMirrored && this.currentState === 'DRAWING_SINGLE_FINGER') {
      const jump = Math.hypot(indexTip.x - this.prevTipMirrored.x, indexTip.y - this.prevTipMirrored.y)
      if (jump > MAX_JUMP_NORM) {
        spikeRejected = true
      }
    }
    if (!spikeRejected) {
      this.prevTipMirrored = indexTip
    }

    // Mutually exclusive 4-state decision (Rule A -> Rule B -> Rule C)
    let nextState: HandGestureState = 'HAND_DETECTED_IDLE'

    if (singleFingerRuleA) {
      this.isPinching = false
      nextState = spikeRejected ? 'HAND_DETECTED_IDLE' : 'DRAWING_SINGLE_FINGER'
    } else if (canStartPinch || canKeepPinch) {
      this.isPinching = true
      nextState = 'CURSOR_PINCH'
    } else if (singleFingerHorizontal) {
      this.isPinching = false
      nextState = spikeRejected ? 'HAND_DETECTED_IDLE' : 'DRAWING_SINGLE_FINGER'
    } else {
      // Rule C: Closed fist or 2+ fingers extended -> strictly HAND_DETECTED_IDLE
      this.isPinching = false
      nextState = 'HAND_DETECTED_IDLE'
    }

    this.currentState = nextState

    const gesture: GestureType =
      nextState === 'DRAWING_SINGLE_FINGER' ? 'DRAW_3D' : 'HOVER'

    const lockState: HandLockState =
      nextState === 'DRAWING_SINGLE_FINGER' ? 'WRITING' : 'HAND_READY'

    return {
      gestureState: nextState,
      lockState,
      gesture,
      confidence: rawConfidence,
      holdProgress: 0,
      triggerEvent: null,
      fingerStates: [...this.fingerStates],
      pinchRatio,
      landmarksMirrored: smoothed,
      tipMirrored: indexTip,
      pinchCursorMirrored,
      spikeRejected,
    }
  }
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
  onCameraError?: (reason: string) => void
}

/**
 * Zero-copy hardware-accelerated Browser GPU HandLandmarker pipeline:
 *  - Opens 16:9 widescreen stream (960x540 / 640x360) for wide uncropped FOV + fast dim-light exposure
 *  - Resets hardware UVC camera zoom to capabilities.zoom.min when supported
 *  - Feeds live <video> directly into detectForVideo() with 0.42 dim-light confidence thresholds
 */
export class BrowserHandTracker {
  private landmarker: HandLandmarker | null = null
  private delegate: 'GPU' | 'CPU' = 'GPU'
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

  async initLandmarker(): Promise<'GPU' | 'CPU'> {
    if (this.landmarker) return this.delegate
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
      numHands: 1,
      minHandDetectionConfidence: 0.42,
      minHandPresenceConfidence: 0.42,
      minTrackingConfidence: 0.42,
    }

    try {
      this.landmarker = await HandLandmarker.createFromOptions(vision, {
        baseOptions: { modelAssetPath: MODEL_URL, delegate: 'GPU' },
        ...commonOpts,
      })
      this.delegate = 'GPU'
    } catch {
      this.landmarker = await HandLandmarker.createFromOptions(vision, {
        baseOptions: { modelAssetPath: MODEL_URL, delegate: 'CPU' },
        ...commonOpts,
      })
      this.delegate = 'CPU'
    }
    return this.delegate
  }

  async start(
    videoEl: HTMLVideoElement,
    getOptions: () => ARGestureOptions & { lowLightBoostEnabled: boolean },
    callbacks: BrowserTrackerCallbacks
  ) {
    this.stop()
    this.video = videoEl
    this.running = true

    if (!navigator.mediaDevices?.getUserMedia) {
      callbacks.onCameraError?.('Camera API unavailable')
      callbacks.onFallbackToBackend('getUserMedia unavailable')
      return
    }

    try {
      try {
        this.stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: 'user',
            width: { ideal: 960 },
            height: { ideal: 540 },
            aspectRatio: { ideal: 16 / 9 },
            frameRate: { ideal: 30, max: 60 },
          },
          audio: false,
        })
      } catch {
        this.stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: 'user',
            width: { ideal: 640 },
            height: { ideal: 360 },
            frameRate: { ideal: 30 },
          },
          audio: false,
        })
      }

      // Attempt hardware UVC wide-angle zoom reset if driver supports zoom capability
      const track = this.stream.getVideoTracks()[0]
      const caps = track?.getCapabilities?.() as (MediaTrackCapabilities & {
        zoom?: { min?: number; max?: number }
      }) | undefined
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
      const msg = err instanceof Error ? err.message : 'Camera permission denied'
      callbacks.onCameraError?.(msg)
      return
    }

    try {
      await this.initLandmarker()
    } catch (err) {
      callbacks.onFallbackToBackend(
        err instanceof Error ? err.message : 'HandLandmarker load failed'
      )
      return
    }

    const tick = () => {
      if (!this.running || !this.video || !this.landmarker) return

      const v = this.video
      if (v.readyState >= 2 && v.videoWidth > 0 && v.currentTime !== this.lastVideoTime) {
        this.lastVideoTime = v.currentTime
        const nowMs = performance.now()

        if (this.lastFpsTs !== null) {
          const dt = (nowMs - this.lastFpsTs) / 1000.0
          if (dt > 1e-4) {
            const inst = Math.min(120, 1.0 / dt)
            this.fps = this.fps === 0 ? inst : this.fps * 0.85 + inst * 0.15
          }
        }
        this.lastFpsTs = nowMs

        const opts = getOptions()
        const result = this.landmarker.detectForVideo(v, nowMs)
        const handLms = result.landmarks?.[0]
        const score = result.handedness?.[0]?.[0]?.score ?? 0.9

        const frameRes = handLms
          ? this.processor.processHand(handLms, score, nowMs, opts, false)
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
