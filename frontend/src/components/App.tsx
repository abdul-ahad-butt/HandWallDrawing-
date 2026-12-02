import { useRef, useCallback, useEffect, useState } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { X, Hand, Camera, Loader2 } from 'lucide-react'
import type { WebGLRenderer } from 'three'

import { HandWallScene } from './canvas/HandWallScene'
import { ARNeonCanvas } from './canvas/ARNeonCanvas'
import { TopStatusBar } from './hud/TopStatusBar'
import { FloatingDock } from './hud/FloatingDock'
import { CameraPiP } from './hud/CameraPiP'
import { GestureGuideDrawer } from './hud/GestureGuideDrawer'
import { OnboardingToast } from './hud/OnboardingToast'
import { HandCursorOverlay } from './hud/HandCursorOverlay'
import { AirKeyboardOverlay } from './hud/AirKeyboardOverlay'
import { AuthGate } from './auth/AuthGate'
import { useHandWallStore, liveRefs } from '@/store/useHandWallStore'
import { useHandTrackingWS } from '@/hooks/useHandTrackingWS'
import {
  apiClient,
  getStoredAuthToken,
  setLocalSessionScope,
  setStoredAuthToken,
  setUnauthorizedHandler,
} from '@/lib/apiClient'
import {
  BrowserHandTracker,
  type ARGestureFrameResult,
} from '@/vision/browserHandTracker'
import {
  getRenderedVideoRect,
  screenPxToNormalized,
  toScreenPx,
} from '@/vision/coordinateMapper'
import { normalizedViewportToARWorld } from '@/utils/arProjection'
import type { LandmarkPoint, Session, Stroke3D, TrackingEngine } from '@/types/handwall'

declare global {
  interface Window {
    __HANDWALL_SIMULATE_HAND__?: (
      landmarks: LandmarkPoint[] | null,
      confidence?: number,
      timestampMs?: number
    ) => ARGestureFrameResult | null
    __HANDWALL_GET_STATE__?: () => unknown
  }
}

function StatusBanner() {
  const trackingEngine = useHandWallStore((s) => s.trackingEngine)
  const browserCamActive = useHandWallStore((s) => s.browserCamActive)
  const browserCamError = useHandWallStore((s) => s.browserCamError)
  const needsCameraTap = useHandWallStore((s) => s.needsCameraTap)
  const requestCameraStart = useHandWallStore((s) => s.requestCameraStart)
  const gestureState = useHandWallStore((s) => s.gestureState)
  const wsConnected = useHandWallStore((s) => s.wsConnected)
  const cameraActive = useHandWallStore((s) => s.cameraActive)
  const browserRelayActive = useHandWallStore((s) => s.browserRelayActive)
  const mouseMode = useHandWallStore((s) => s.mouseMode)
  const toggleMouseMode = useHandWallStore((s) => s.toggleMouseMode)
  const dismissed = useHandWallStore((s) => s.statusBannerDismissed)
  const dismiss = useHandWallStore((s) => s.dismissStatusBanner)
  const hasDetectedHandOnce = useHandWallStore((s) => s.hasDetectedHandOnce)

  if (trackingEngine === 'browser_gpu' && needsCameraTap && !browserCamActive) {
    return (
      <div className="fixed top-16 sm:top-20 inset-x-0 z-40 flex justify-center px-3 pointer-events-none">
        <button
          type="button"
          onClick={requestCameraStart}
          className="pointer-events-auto glass-panel px-4 py-2.5 min-h-[44px] flex items-center gap-2 text-xs sm:text-sm font-semibold text-neon-cyan border border-neon-cyan/50 shadow-[0_0_24px_rgba(0,240,255,0.28)] hover:bg-cyan-500/20 transition-all"
        >
          <Camera size={16} />
          <span>Tap to Start Camera</span>
        </button>
      </div>
    )
  }

  if (dismissed) return null

  if (trackingEngine === 'browser_gpu') {
    if (browserCamActive && !mouseMode) {
      // Show initial "Show your hand..." banner ONLY before first detection
      if (gestureState === 'NO_HAND' && !hasDetectedHandOnce) {
        return (
          <div className="fixed top-16 sm:top-20 inset-x-0 z-40 flex justify-center px-3 pointer-events-none">
            <div
              className="glass-panel px-3.5 py-1.5 flex items-center gap-2 text-[11px] sm:text-xs"
              style={{
                border: '1px solid rgba(0,240,255,0.28)',
                background: 'rgba(10,16,28,0.68)',
              }}
            >
              <Hand size={13} className="text-neon-cyan shrink-0" />
              <span className="font-sans text-slate-200">
                Show your hand to the camera to start writing
              </span>
            </div>
          </div>
        )
      }
      return null
    }
    if (browserCamActive && mouseMode) return null
  } else if (wsConnected && (cameraActive || browserRelayActive)) {
    return null
  }

  return (
    <div className="fixed top-16 sm:top-20 inset-x-0 z-40 flex justify-center px-3 pointer-events-none">
      <div
        className="pointer-events-auto glass-panel px-3 sm:px-4 py-1.5 sm:py-2 flex items-center gap-2 sm:gap-3 text-[11px] sm:text-xs max-w-full"
        style={{
          border: '1px solid rgba(255,184,0,0.28)',
          background: 'rgba(12,16,28,0.78)',
        }}
      >
        <div className="w-2 h-2 rounded-full bg-solar-gold animate-pulse shrink-0" />
        <span className="font-sans text-slate-200 truncate">
          <span className="hidden sm:inline">
            {trackingEngine === 'browser_gpu'
              ? browserCamError
                ? `Camera unavailable (${browserCamError}). `
                : 'Starting camera or offline. '
              : wsConnected
                ? 'No webcam detected. '
                : 'Tracking server offline. '}
          </span>
          {mouseMode ? (
            <span className="text-neon-cyan font-medium">
              Touch / Mouse 3D Air-Write active
            </span>
          ) : (
            <button onClick={toggleMouseMode} className="text-solar-gold underline font-semibold">
              Enable Mouse Mode
            </button>
          )}
        </span>
        <button
          onClick={dismiss}
          aria-label="Dismiss status banner"
          className="p-0.5 text-muted-slate hover:text-primary-text shrink-0"
        >
          <X size={12} />
        </button>
      </div>
    </div>
  )
}

function ActionToast() {
  const toastMessage = useHandWallStore((s) => s.toastMessage)
  const showToast = useHandWallStore((s) => s.showToast)

  useEffect(() => {
    if (!toastMessage) return
    const timer = window.setTimeout(() => showToast(''), 2400)
    return () => window.clearTimeout(timer)
  }, [toastMessage, showToast])

  return (
    <div className="fixed top-28 sm:top-32 inset-x-0 z-50 flex justify-center pointer-events-none">
      <AnimatePresence>
        {toastMessage && (
          <motion.div
            className="glass-panel-sm px-4 py-1.5 border border-neon-cyan/30"
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
          >
            <span className="font-sans text-xs font-medium text-neon-cyan">{toastMessage}</span>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

function HandWallWorkspace({ onLogout }: { onLogout: () => void }) {
  const glRef = useRef<WebGLRenderer | null>(null)
  const arCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const trackerRef = useRef<BrowserHandTracker | null>(null)
  const pythonCameraStartedRef = useRef(false)
  const lastDiagSyncRef = useRef(0)
  const trackerReadyAtRef = useRef<number>(0)
  const lowFpsSinceRef = useRef<number | null>(null)

  const [browserStream, setBrowserStream] = useState<MediaStream | null>(null)
  const [hwZoomRatio, setHwZoomRatio] = useState(1.0)

  const viewMode = useHandWallStore((s) => s.viewMode)
  const arInspectOrbit = useHandWallStore((s) => s.arInspectOrbit)
  const arZoom = useHandWallStore((s) => s.arZoom)
  const cameraBrightness = useHandWallStore((s) => s.cameraBrightness)
  const deviceProfile = useHandWallStore((s) => s.deviceProfile)
  const cameraFacing = useHandWallStore((s) => s.cameraFacing)
  const cameraRestartTrigger = useHandWallStore((s) => s.cameraRestartTrigger)
  const trackingEngine = useHandWallStore((s) => s.trackingEngine)
  const cameraActive = useHandWallStore((s) => s.cameraActive)
  const lowLightActive = useHandWallStore((s) => s.lowLightActive)
  const minCutoff = useHandWallStore((s) => s.minCutoff)
  const beta = useHandWallStore((s) => s.beta)
  const strokes = useHandWallStore((s) => s.strokes)
  const textStamps = useHandWallStore((s) => s.textStamps)

  const {
    pushStroke,
    addTextStamp,
    clearStrokes,
    setSessions,
    setLoadedSession,
    showToast,
    setTrackingEngine,
    setBrowserCamState,
    setNeedsCameraTap,
    setAutoMouseMode,
    zoomIn,
    zoomOut,
    resetZoom,
    increaseBrightness,
    decreaseBrightness,
  } = useHandWallStore()

  useHandTrackingWS()

  // Keyboard zoom & brightness shortcuts: +, =, -, _, 0, [, ]
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      ) {
        return
      }
      if (e.key === '=' || e.key === '+') {
        e.preventDefault()
        zoomIn()
      } else if (e.key === '-' || e.key === '_') {
        e.preventDefault()
        zoomOut()
      } else if (e.key === '0') {
        e.preventDefault()
        resetZoom()
      } else if (e.key === '[') {
        e.preventDefault()
        decreaseBrightness()
      } else if (e.key === ']') {
        e.preventDefault()
        increaseBrightness()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [zoomIn, zoomOut, resetZoom, decreaseBrightness, increaseBrightness])

  const applyBrowserFrameResult = useCallback(
    (
      res: ARGestureFrameResult,
      fps: number,
      isLowLight: boolean,
      delegate: 'GPU' | 'CPU'
    ) => {
      const store = useHandWallStore.getState()
      const now = performance.now()
      const prevGestureState = liveRefs.gestureState

      liveRefs.fps = fps
      liveRefs.cameraActive = true
      liveRefs.fingerStates[0] = res.fingerStates[0]
      liveRefs.fingerStates[1] = res.fingerStates[1]
      liveRefs.fingerStates[2] = res.fingerStates[2]
      liveRefs.fingerStates[3] = res.fingerStates[3]
      liveRefs.fingerStates[4] = res.fingerStates[4]
      liveRefs.pinchRatio = res.pinchRatio
      liveRefs.gestureState = res.gestureState
      liveRefs.holdProgress = res.holdProgress
      liveRefs.handDetected = res.gestureState !== 'NO_HAND'
      liveRefs.tipMirrored = res.tipMirrored
        ? { x: res.tipMirrored.x, y: res.tipMirrored.y, z: res.tipMirrored.z }
        : null
      liveRefs.pinchCursorMirrored = res.pinchCursorMirrored
        ? {
            x: res.pinchCursorMirrored.x,
            y: res.pinchCursorMirrored.y,
            z: res.pinchCursorMirrored.z,
          }
        : null

      // When Mouse Mode is active, pause hand stroke/cursor emission so mouse strokes never fight hand tracking
      if (!store.mouseMode) {
        liveRefs.gesture = res.gesture
        liveRefs.isDrawing =
          !store.keyboardOpen &&
          store.toolMode !== 'keyboard' &&
          !res.twoHandZoomActive &&
          res.gestureState === 'DRAWING_SINGLE_FINGER'

        if (res.triggerEvent === 'CLEAR_CANVAS') {
          store.clearStrokes(false)
          store.showToast('Cleared canvas (Fist Hold)')
        }

        // Smooth 2-Hand Pinch-Spread Zoom on Medium/High profiles
        if (res.twoHandZoomActive && Math.abs(res.twoHandZoomDelta) > 0.002) {
          if (store.viewMode === 'ar' && !store.arInspectOrbit) {
            store.setArZoom(store.arZoom + res.twoHandZoomDelta)
          } else {
            liveRefs.zoomDelta += res.twoHandZoomDelta
          }
        }

        // Immediately commit active stroke if entering CURSOR_PINCH, 2-hand zoom, or jump-spike
        if (
          res.spikeRejected ||
          res.twoHandZoomActive ||
          (prevGestureState === 'DRAWING_SINGLE_FINGER' && res.gestureState === 'CURSOR_PINCH')
        ) {
          liveRefs.breakActiveStroke = true
        }
      }

      // Smart Auto-Downgrade Safety Net (wait 12s after camera ready, then check < 10 FPS for 5s)
      const warmedUp = trackerReadyAtRef.current > 0 && now - trackerReadyAtRef.current > 12000
      if (
        warmedUp &&
        fps > 0 &&
        fps < 10 &&
        store.browserCamActive &&
        !store.mouseMode &&
        store.perfTierOverride === 'auto'
      ) {
        if (lowFpsSinceRef.current === null) {
          lowFpsSinceRef.current = now
        } else if (now - lowFpsSinceRef.current >= 5000) {
          lowFpsSinceRef.current = now
          const nextTier = store.downgradeAutoTier()
          if (nextTier) {
            store.showToast('Performance Mode enabled for smoother tracking')
          }
        }
      } else if (fps >= 12) {
        lowFpsSinceRef.current = null
      }

      if (videoRef.current && videoRef.current.videoWidth > 0) {
        liveRefs.videoWidth = videoRef.current.videoWidth
        liveRefs.videoHeight = videoRef.current.videoHeight
      }

      const vRect = getRenderedVideoRect(
        videoRef.current,
        store.arZoom,
        window.innerWidth,
        window.innerHeight
      )
      liveRefs.videoRect = vRect

      if (!store.mouseMode && res.tipMirrored) {
        const pt = toScreenPx(res.tipMirrored.x, res.tipMirrored.y, vRect, {
          viewportW: window.innerWidth,
          viewportH: window.innerHeight,
        })
        const { nx, ny } = screenPxToNormalized(pt.x, pt.y, window.innerWidth, window.innerHeight)
        liveRefs.cursorNorm = { sx: nx, sy: ny, z: res.tipMirrored.z }
        liveRefs.cursor3d = normalizedViewportToARWorld(
          nx,
          ny,
          res.tipMirrored.z,
          window.innerWidth,
          window.innerHeight
        )
      }

      if (res.landmarksMirrored.length > 0) {
        liveRefs.arMirroredLandmarks = res.landmarksMirrored
        liveRefs.landmarks = res.landmarksMirrored
      } else {
        liveRefs.arMirroredLandmarks = []
        liveRefs.landmarks = []
      }

      if (store.gpuDelegate !== delegate) {
        store.setBrowserCamState(store.browserCamActive, store.browserCamError, delegate)
      }
      if (store.gestureState !== res.gestureState) {
        store.setGestureState4(res.gestureState)
      }
      if (store.handLockState !== res.lockState) {
        store.setHandLockState(res.lockState)
      }
      if (store.lowLightActive !== isLowLight) {
        store.setLowLightActive(isLowLight)
      }

      if (!store.mouseMode) {
        if (
          res.gesture !== store.gesture ||
          Math.abs(res.holdProgress - store.holdProgress) > 0.04
        ) {
          store.setGestureState(res.gesture, res.holdProgress)
        }
      }

      if (store.showGestureGuide && now - lastDiagSyncRef.current > 150) {
        lastDiagSyncRef.current = now
        store.setDiagnostics(res.fingerStates, res.pinchRatio)
      }
    },
    []
  )

  const handleSwitchTrackingEngine = useCallback(
    (nextEngine: TrackingEngine) => {
      if (nextEngine === trackingEngine) return
      setTrackingEngine(nextEngine)
    },
    [trackingEngine, setTrackingEngine]
  )

  // Manage Browser GPU HandLandmarker <-> Python OpenCV Backend camera handoff cleanly
  useEffect(() => {
    let cancelled = false
    if (!trackerRef.current) {
      trackerRef.current = new BrowserHandTracker()
    }
    const tracker = trackerRef.current

    const runEngine = async () => {
      if (trackingEngine === 'browser_gpu') {
        if (pythonCameraStartedRef.current) {
          await apiClient.controlLocalCamera('stop')
          pythonCameraStartedRef.current = false
          await new Promise((r) => setTimeout(r, 120))
        }
        if (cancelled || !videoRef.current) return

        const profile = useHandWallStore.getState().deviceProfile
        await tracker.start(
          videoRef.current,
          {
            cameraWidth: profile.cameraWidth,
            cameraHeight: profile.cameraHeight,
            cameraFps: profile.cameraFps,
            numHands: profile.numHands,
            preferCpuDelegate: profile.preferCpuDelegate,
            facingMode: useHandWallStore.getState().cameraFacing,
            minInferenceIntervalMs: profile.minInferenceIntervalMs,
          },
          () => {
            const st = useHandWallStore.getState()
            return {
              viewMode: st.viewMode,
              orbitEnabled: st.viewMode === 'studio' || st.arInspectOrbit,
              fistClearEnabled: st.fistClearEnabled,
              pinchThreshold: st.pinchThreshold,
              minCutoff: st.minCutoff,
              beta: st.beta,
              mirrorX: st.cameraFacing === 'user',
              numHands: st.deviceProfile.numHands,
              minInferenceIntervalMs: st.deviceProfile.minInferenceIntervalMs,
              lowLightBoostEnabled: st.lowLightBoost,
            }
          },
          {
            onFrameResult: (res, fps, lowLight, delegate) => {
              if (!cancelled) applyBrowserFrameResult(res, fps, lowLight, delegate)
            },
            onCameraStreamReady: (stream) => {
              if (cancelled) return
              trackerReadyAtRef.current = performance.now()
              lowFpsSinceRef.current = null
              setBrowserStream(stream)
              setBrowserCamState(true, null)
              setNeedsCameraTap(false)
              setAutoMouseMode(false)
            },
            onCameraError: (reason, needsGesture) => {
              if (cancelled) return
              setBrowserStream(null)
              setBrowserCamState(false, reason)
              if (needsGesture) {
                setNeedsCameraTap(true)
              }
              setAutoMouseMode(true)
            },
            onFallbackToBackend: (reason) => {
              if (cancelled) return
              setBrowserCamState(false, reason)
              setAutoMouseMode(true)
              showToast('Browser tracker unavailable — Touch / Mouse fallback active')
            },
          }
        )
      } else {
        tracker.stop()
        setBrowserStream(null)
        setBrowserCamState(false, null)
        await new Promise((r) => setTimeout(r, 120))
        if (cancelled) return
        const ok = await apiClient.controlLocalCamera('start')
        if (ok) {
          pythonCameraStartedRef.current = true
          setAutoMouseMode(false)
          showToast('Switched to Python OpenCV Backend')
        } else {
          showToast('Python camera unavailable — Mouse fallback active')
        }
      }
    }

    void runEngine()

    return () => {
      cancelled = true
      tracker.stop()
      setBrowserStream(null)
    }
  }, [
    trackingEngine,
    cameraFacing,
    cameraRestartTrigger,
    applyBrowserFrameResult,
    setBrowserCamState,
    setNeedsCameraTap,
    setAutoMouseMode,
    showToast,
  ])

  useEffect(() => {
    return () => {
      trackerRef.current?.dispose()
      trackerRef.current = null
    }
  }, [])

  // Blend hardware UVC zoom smoothly when zooming in (> 1.0); clamp to 1.0 on zoom-out (< 1.0)
  useEffect(() => {
    let active = true
    trackerRef.current?.applyHardwareZoom(Math.max(1.0, arZoom)).then((ratio) => {
      if (active) setHwZoomRatio(ratio)
    })
    return () => {
      active = false
    }
  }, [arZoom])

  // Keep One-Euro Filter calibration sliders synced live
  useEffect(() => {
    trackerRef.current?.processor.setFilterParams(minCutoff, beta)
  }, [minCutoff, beta])

  // Apply live hardware camera constraints & numHands when Performance Tier changes
  useEffect(() => {
    void trackerRef.current?.applyProfileConstraints(
      deviceProfile.cameraWidth,
      deviceProfile.cameraHeight,
      deviceProfile.cameraFps,
      deviceProfile.numHands
    )
  }, [deviceProfile])

  // Expose real-pipeline simulation & diagnostic hooks
  useEffect(() => {
    window.__HANDWALL_SIMULATE_HAND__ = (landmarks, confidence = 0.92, timestampMs) => {
      if (!trackerRef.current) {
        trackerRef.current = new BrowserHandTracker()
      }
      const proc = trackerRef.current.processor
      const st = useHandWallStore.getState()
      const ts = timestampMs ?? performance.now()
      const res = landmarks
        ? proc.processHand(
            landmarks,
            confidence,
            ts,
            {
              viewMode: st.viewMode,
              orbitEnabled: st.viewMode === 'studio' || st.arInspectOrbit,
              fistClearEnabled: st.fistClearEnabled,
              pinchThreshold: st.pinchThreshold,
              mirrorX: st.cameraFacing === 'user',
              numHands: st.deviceProfile.numHands,
            },
            true
          )
        : proc.processNoHand(ts)

      applyBrowserFrameResult(res, 60, st.lowLightActive, st.gpuDelegate)
      return res
    }
    window.__HANDWALL_GET_STATE__ = () => ({
      ...useHandWallStore.getState(),
      liveRefs: {
        ...liveRefs,
        landmarksCount: liveRefs.landmarks.length,
        arMirroredCount: liveRefs.arMirroredLandmarks.length,
      },
    })
    return () => {
      delete window.__HANDWALL_SIMULATE_HAND__
      delete window.__HANDWALL_GET_STATE__
    }
  }, [applyBrowserFrameResult])

  const fetchSessions = useCallback(async () => {
    const data = await apiClient.listSessions()
    setSessions(data)
  }, [setSessions])

  useEffect(() => {
    void fetchSessions()
  }, [fetchSessions])

  const handleSaveSession = useCallback(async () => {
    if (strokes.length === 0 && textStamps.length === 0) return
    const name = `Artwork ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`
    const { source } = await apiClient.createSession(name, strokes, textStamps)
    await fetchSessions()
    showToast(source === 'api' ? `Saved "${name}"` : `Saved offline "${name}"`)
  }, [strokes, textStamps, fetchSessions, showToast])

  const handleLoadSession = useCallback(
    (session: Session) => {
      clearStrokes(true)
      const loaded: Stroke3D[] = session.strokes.map((s: any) => ({
        id: s.id,
        color: s.color,
        strokeKind: s.strokeKind ?? s.kind ?? 'neon',
        points: s.points,
        brushSize: s.brush_size ?? s.brushSize ?? 0.022,
        createdAt: s.created_at ?? s.createdAt ?? Date.now(),
      }))
      loaded.forEach((stroke) => pushStroke(stroke))
      ;(session.textStamps ?? []).forEach((stamp) => addTextStamp(stamp))
      setLoadedSession(session.id)
      useHandWallStore.getState().toggleGestureGuide()
      showToast(`Loaded "${session.name}"`)
    },
    [clearStrokes, pushStroke, addTextStamp, setLoadedSession, showToast]
  )

  const handleRenameSession = useCallback(
    async (id: string | number, name: string) => {
      await apiClient.renameSession(id, name)
      await fetchSessions()
      showToast('Session renamed')
    },
    [fetchSessions, showToast]
  )

  const handleDeleteSession = useCallback(
    async (id: string | number) => {
      await apiClient.deleteSession(id)
      await fetchSessions()
      showToast('Session deleted')
    },
    [fetchSessions, showToast]
  )

  const showThreeScene = viewMode === 'studio' || arInspectOrbit
  // Scale BOTH live <video> AND ARNeonCanvas in 1:1 lockstep across 50%-250% zoom
  const activeHwZoom = arZoom >= 1.0 ? Math.max(1, hwZoomRatio) : 1.0
  const videoCssScale = Number((arZoom / activeHwZoom).toFixed(3))
  const videoTransform =
    cameraFacing === 'user' ? `scale(${videoCssScale}) scaleX(-1)` : `scale(${videoCssScale})`
  const videoFilter = `brightness(${cameraBrightness}) contrast(1.04) saturate(1.05)`

  return (
    <div
      className={`fixed inset-0 overflow-hidden canvas-stage ${
        viewMode === 'ar'
          ? 'bg-[radial-gradient(ellipse_at_center,_rgba(15,23,42,0.58)_0%,_#05070E_78%)]'
          : 'bg-obsidian'
      }`}
    >
      {/* Full-screen edge-to-edge object-cover AR camera layer with iOS playsInline support */}
      {trackingEngine === 'browser_gpu' && (
        <video
          ref={videoRef}
          playsInline
          muted
          autoPlay
          aria-label="Live AR camera feed"
          className={`fixed inset-0 w-full h-full object-cover z-0 pointer-events-none transition-[opacity,transform] duration-75 ease-out ${
            viewMode === 'ar' ? 'opacity-100' : 'opacity-0'
          }`}
          style={{
            transform: videoTransform,
            transformOrigin: 'center center',
            filter: videoFilter,
          }}
        />
      )}

      {/* Optional Python OpenCV full-screen AR feed */}
      {viewMode === 'ar' && trackingEngine === 'python_backend' && cameraActive && (
        <img
          src="/api/video/feed"
          alt="Live Python AR camera feed"
          className="fixed inset-0 w-full h-full object-cover z-0 pointer-events-none transition-transform duration-75 ease-out"
          style={{
            transform: `scale(${arZoom})`,
            transformOrigin: 'center center',
            filter: videoFilter,
          }}
        />
      )}

      {/* Zero-contention 2D Neon Canvas in AR Space; WebGL Three.js mounts only in 3D Studio / Inspect */}
      {showThreeScene ? (
        <HandWallScene glRef={glRef} />
      ) : (
        <ARNeonCanvas arCanvasRef={arCanvasRef} videoRef={videoRef} />
      )}

      <TopStatusBar onLogout={onLogout} />
      <StatusBanner />
      <ActionToast />
      <AirKeyboardOverlay />
      <FloatingDock
        glRef={glRef}
        arCanvasRef={arCanvasRef}
        videoRef={videoRef}
        onSaveSession={handleSaveSession}
      />
      <CameraPiP browserStream={browserStream} />
      <GestureGuideDrawer
        onLoadSession={handleLoadSession}
        onRenameSession={handleRenameSession}
        onDeleteSession={handleDeleteSession}
        onSwitchTrackingEngine={handleSwitchTrackingEngine}
      />
      <OnboardingToast />
      <HandCursorOverlay />
    </div>
  )
}

export function App() {
  const authUser = useHandWallStore((s) => s.authUser)
  const authChecked = useHandWallStore((s) => s.authChecked)
  const deviceProfile = useHandWallStore((s) => s.deviceProfile)
  const setAuth = useHandWallStore((s) => s.setAuth)
  const setAuthChecked = useHandWallStore((s) => s.setAuthChecked)
  const logoutStore = useHandWallStore((s) => s.logout)
  const showToast = useHandWallStore((s) => s.showToast)

  // Ensure document root reflects active performance tier
  useEffect(() => {
    document.documentElement.setAttribute('data-perf-tier', deviceProfile.activeTier)
  }, [deviceProfile.activeTier])

  const handleLogout = useCallback(async () => {
    await apiClient.authLogout()
    logoutStore()
  }, [logoutStore])

  useEffect(() => {
    setUnauthorizedHandler(() => {
      logoutStore()
      showToast('Session expired — please sign in again')
    })
    return () => setUnauthorizedHandler(null)
  }, [logoutStore, showToast])

  // Verify persisted session token on startup cleanly
  useEffect(() => {
    let active = true
    const bootstrapAuth = async () => {
      const token = getStoredAuthToken()
      if (!token) {
        if (active) setAuthChecked(true)
        return
      }
      const user = await apiClient.authMe()
      if (!active) return
      if (user) {
        setLocalSessionScope(user.id)
        setAuth(user, token)
      } else {
        setStoredAuthToken(null)
        setAuth(null, null)
      }
      setAuthChecked(true)
    }
    void bootstrapAuth()
    return () => {
      active = false
    }
  }, [setAuth, setAuthChecked])

  if (!authChecked) {
    return (
      <div className="fixed inset-0 bg-obsidian text-primary-text flex flex-col items-center justify-center gap-3 p-4">
        <Loader2 size={26} className="animate-spin text-neon-cyan" />
        <span className="font-mono text-xs text-muted-slate tracking-wide">
          Restoring HandWall session...
        </span>
      </div>
    )
  }

  if (!authUser) {
    return <AuthGate />
  }

  return <HandWallWorkspace onLogout={handleLogout} />
}
