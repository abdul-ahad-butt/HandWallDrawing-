import { useEffect, useRef, useCallback } from 'react'
import { useHandWallStore, applyTrackingPacket, liveRefs } from '@/store/useHandWallStore'
import type { GestureType, HandLockState, TrackingPacket } from '@/types/handwall'

const RECONNECT_DELAY_MS = 1500
const MAX_RECONNECT_DELAY = 10000
const HUD_SYNC_INTERVAL_MS = 200
const DIAG_SYNC_INTERVAL_MS = 100

export function isRemoteHost(): boolean {
  if (typeof window === 'undefined') return false
  return !['localhost', '127.0.0.1', '::1'].includes(window.location.hostname)
}

export function getWsBaseUrl(): string {
  const explicit = (import.meta.env.VITE_WS_URL || '').trim().replace(/\/$/, '')
  if (explicit) return explicit
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
  if (window.location.port === '5173') {
    return `${proto}//${window.location.host}`
  }
  return `${proto}//${window.location.hostname}:8000`
}

export function useHandTrackingWS() {
  const wsRef = useRef<WebSocket | null>(null)
  const reconnectDelay = useRef(RECONNECT_DELAY_MS)
  const reconnectTimeout = useRef<ReturnType<typeof setTimeout>>()
  const mountedRef = useRef(true)
  const lastHudSync = useRef<number>(0)
  const lastDiagSync = useRef<number>(0)
  const smoothedLatency = useRef<number>(3)
  const lastGesture = useRef<GestureType>('IDLE')
  const lastHold = useRef<number>(0)
  const lastLockState = useRef<HandLockState>('WAITING_FOR_HAND')

  const trackingEngine = useHandWallStore((s) => s.trackingEngine)
  const setWsConnected = useHandWallStore((s) => s.setWsConnected)
  const setWsTelemetry = useHandWallStore((s) => s.setWsTelemetry)
  const setGestureState = useHandWallStore((s) => s.setGestureState)
  const setHandLockState = useHandWallStore((s) => s.setHandLockState)
  const setDiagnostics = useHandWallStore((s) => s.setDiagnostics)
  const setAutoMouseMode = useHandWallStore((s) => s.setAutoMouseMode)
  const cycleColor = useHandWallStore((s) => s.cycleColor)
  const undoStroke = useHandWallStore((s) => s.undoStroke)
  const clearStrokes = useHandWallStore((s) => s.clearStrokes)
  const showToast = useHandWallStore((s) => s.showToast)

  const handlePacket = useCallback(
    (packet: TrackingPacket) => {
      const storeState = useHandWallStore.getState()
      const rawLatency = Math.max(1, Math.min(250, Math.round(Date.now() - packet.timestamp)))
      smoothedLatency.current = Math.round(smoothedLatency.current * 0.8 + rawLatency * 0.2)
      liveRefs.latency = smoothedLatency.current

      // Only let Python WS packets drive drawing/cursor when Python backend engine is active
      if (storeState.trackingEngine !== 'python_backend') {
        const now = performance.now()
        if (now - lastHudSync.current >= HUD_SYNC_INTERVAL_MS && !storeState.browserCamActive) {
          lastHudSync.current = now
          setWsTelemetry(smoothedLatency.current, packet.fps, packet.camera_active)
        }
        return
      }

      const preserveMouse =
        !packet.hand_detected && (storeState.mouseMode || liveRefs.mouseActive)

      // In AR Space mode (unless Inspect Orbit is enabled), block accidental hand-triggered Orbit/Clear
      const safePacket: TrackingPacket = { ...packet }
      if (storeState.viewMode === 'ar' && !storeState.arInspectOrbit && safePacket.gesture === 'ORBIT_3D') {
        safePacket.gesture = 'HOVER'
        safePacket.orbit_delta = { dx: 0, dy: 0 }
      }
      if (!storeState.fistClearEnabled && safePacket.trigger_event === 'CLEAR_CANVAS') {
        safePacket.trigger_event = null
      }
      if (!storeState.fistClearEnabled && safePacket.gesture === 'CLEAR_CANVAS') {
        safePacket.gesture = 'HOVER'
        safePacket.hold_progress = 0
      }

      if (!preserveMouse) {
        applyTrackingPacket(safePacket)
      } else {
        liveRefs.fps = safePacket.fps
        liveRefs.cameraActive = safePacket.camera_active
        liveRefs.handDetected = false
        liveRefs.landmarks = []
        if (safePacket.finger_states) liveRefs.fingerStates = safePacket.finger_states
        if (typeof safePacket.pinch_ratio === 'number') liveRefs.pinchRatio = safePacket.pinch_ratio
      }

      const nextLock: HandLockState = !safePacket.hand_detected
        ? 'WAITING_FOR_HAND'
        : safePacket.gesture === 'DRAW_3D'
          ? 'WRITING'
          : 'HAND_READY'
      if (nextLock !== lastLockState.current) {
        lastLockState.current = nextLock
        setHandLockState(nextLock)
      }

      if (safePacket.camera_active && safePacket.hand_detected) {
        setAutoMouseMode(false)
      }

      if (safePacket.trigger_event === 'SWITCH_COLOR') {
        cycleColor()
        showToast('Ink color switched')
      } else if (safePacket.trigger_event === 'UNDO_STROKE') {
        undoStroke()
        showToast('Undid last stroke')
      } else if (safePacket.trigger_event === 'CLEAR_CANVAS') {
        clearStrokes()
        showToast('Canvas cleared')
      }

      if (
        !preserveMouse &&
        (safePacket.gesture !== lastGesture.current ||
          Math.abs(safePacket.hold_progress - lastHold.current) > 0.025)
      ) {
        lastGesture.current = safePacket.gesture
        lastHold.current = safePacket.hold_progress
        setGestureState(safePacket.gesture, safePacket.hold_progress)
      }

      const now = performance.now()
      if (now - lastHudSync.current >= HUD_SYNC_INTERVAL_MS) {
        lastHudSync.current = now
        setWsTelemetry(smoothedLatency.current, safePacket.fps, safePacket.camera_active)
      }

      if (
        storeState.showGestureGuide &&
        storeState.drawerTab === 'calibration' &&
        now - lastDiagSync.current >= DIAG_SYNC_INTERVAL_MS
      ) {
        lastDiagSync.current = now
        setDiagnostics(
          safePacket.finger_states ?? [false, false, false, false, false],
          safePacket.pinch_ratio ?? 1.0
        )
      }
    },
    [
      setWsTelemetry,
      setGestureState,
      setHandLockState,
      setDiagnostics,
      setAutoMouseMode,
      cycleColor,
      undoStroke,
      clearStrokes,
      showToast,
    ]
  )

  const connect = useCallback(() => {
    if (!mountedRef.current) return
    const explicitWs = (import.meta.env.VITE_WS_URL || '').trim()
    const canUseWs = Boolean(explicitWs) || (!isRemoteHost() && trackingEngine === 'python_backend')
    if (!canUseWs) {
      setWsConnected(false)
      return
    }

    try {
      const url = explicitWs ? `${explicitWs.replace(/\/$/, '')}` : `${getWsBaseUrl()}/ws/tracking`
      const ws = new WebSocket(url.endsWith('/ws/tracking') ? url : `${url}/ws/tracking`)
      wsRef.current = ws

      ws.onopen = () => {
        if (!mountedRef.current) {
          ws.close()
          return
        }
        reconnectDelay.current = RECONNECT_DELAY_MS
        setWsConnected(true)
      }

      ws.onmessage = (event) => {
        try {
          const packet: TrackingPacket = JSON.parse(event.data as string)
          handlePacket(packet)
        } catch {
          // ignore malformed packet
        }
      }

      ws.onclose = () => {
        setWsConnected(false)
        if (!mountedRef.current) return
        const stillAllowed =
          Boolean((import.meta.env.VITE_WS_URL || '').trim()) ||
          (!isRemoteHost() && useHandWallStore.getState().trackingEngine === 'python_backend')
        if (!stillAllowed) return
        reconnectTimeout.current = setTimeout(() => {
          reconnectDelay.current = Math.min(reconnectDelay.current * 1.5, MAX_RECONNECT_DELAY)
          connect()
        }, reconnectDelay.current)
      }

      ws.onerror = () => {
        ws.close()
      }
    } catch {
      setWsConnected(false)
    }
  }, [trackingEngine, setWsConnected, handlePacket])

  useEffect(() => {
    mountedRef.current = true
    const initTimer = setTimeout(() => {
      if (mountedRef.current) connect()
    }, 30)
    return () => {
      mountedRef.current = false
      clearTimeout(initTimer)
      clearTimeout(reconnectTimeout.current)
      const ws = wsRef.current
      if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
        ws.close()
      }
      wsRef.current = null
    }
  }, [connect, trackingEngine])

  return { wsRef, getWsBaseUrl, handlePacket }
}
