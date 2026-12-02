import { useState, useRef, useEffect, useCallback } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { Maximize2, Minimize2, CameraOff, Video, Camera } from 'lucide-react'
import { useHandWallStore, applyTrackingPacket, liveRefs } from '@/store/useHandWallStore'
import { getWsBaseUrl, isRemoteHost } from '@/hooks/useHandTrackingWS'
import type { TrackingPacket } from '@/types/handwall'

const getMjpegUrl = () => '/api/video/feed'

interface CameraPiPProps {
  browserStream?: MediaStream | null
}

export function CameraPiP({ browserStream = null }: CameraPiPProps) {
  const viewMode = useHandWallStore((s) => s.viewMode)
  const trackingEngine = useHandWallStore((s) => s.trackingEngine)
  const browserCamActive = useHandWallStore((s) => s.browserCamActive)
  const lowLightActive = useHandWallStore((s) => s.lowLightActive)
  const cameraFacing = useHandWallStore((s) => s.cameraFacing)
  const showCameraPiP = useHandWallStore((s) => s.showCameraPiP)
  const setCameraPiP = useHandWallStore((s) => s.setCameraPiP)
  const cameraActive = useHandWallStore((s) => s.cameraActive)
  const browserRelayActive = useHandWallStore((s) => s.browserRelayActive)
  const setBrowserRelayActive = useHandWallStore((s) => s.setBrowserRelayActive)
  const setAutoMouseMode = useHandWallStore((s) => s.setAutoMouseMode)
  const gesture = useHandWallStore((s) => s.gesture)
  const showToast = useHandWallStore((s) => s.showToast)

  const [expanded, setExpanded] = useState(false)
  const [streamError, setStreamError] = useState(false)
  const [streamReady, setStreamReady] = useState(false)
  const [isMobile, setIsMobile] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 768 : false
  )

  const videoRef = useRef<HTMLVideoElement>(null)
  const pipVideoRef = useRef<HTMLVideoElement>(null)
  const relayWsRef = useRef<WebSocket | null>(null)
  const relayStreamRef = useRef<MediaStream | null>(null)
  const relayTimerRef = useRef<number | null>(null)

  useEffect(() => {
    const onResize = () => setIsMobile(window.innerWidth < 768)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  // Bind shared browser camera stream to Studio PiP video element when in 3D Studio mode
  useEffect(() => {
    if (viewMode !== 'studio' || !showCameraPiP || !pipVideoRef.current) return
    if (trackingEngine === 'browser_gpu' && browserStream) {
      if (pipVideoRef.current.srcObject !== browserStream) {
        pipVideoRef.current.srcObject = browserStream
      }
      pipVideoRef.current.play().catch(() => {})
    } else {
      pipVideoRef.current.srcObject = null
    }
  }, [viewMode, showCameraPiP, trackingEngine, browserStream, browserCamActive])

  useEffect(() => {
    if (!cameraActive || !showCameraPiP || viewMode !== 'studio') {
      setStreamReady(false)
      return
    }
    setStreamError(false)
    const timer = window.setTimeout(() => setStreamReady(true), 60)
    return () => {
      window.clearTimeout(timer)
      setStreamReady(false)
    }
  }, [cameraActive, showCameraPiP, viewMode])

  const stopRelay = useCallback(() => {
    if (relayTimerRef.current !== null) {
      window.clearInterval(relayTimerRef.current)
      relayTimerRef.current = null
    }
    relayWsRef.current?.close()
    relayWsRef.current = null
    relayStreamRef.current?.getTracks().forEach((t) => t.stop())
    relayStreamRef.current = null
    setBrowserRelayActive(false)
  }, [setBrowserRelayActive])

  const startRelay = useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: 'user',
          width: { ideal: 640 },
          height: { ideal: 480 },
        },
        audio: false,
      })
      relayStreamRef.current = stream
      if (videoRef.current) {
        videoRef.current.srcObject = stream
        await videoRef.current.play()
      }

      const ws = new WebSocket(`${getWsBaseUrl()}/ws/frame-relay`)
      ws.binaryType = 'arraybuffer'
      relayWsRef.current = ws

      const offscreen = document.createElement('canvas')
      offscreen.width = 480
      offscreen.height = 360
      const ctx = offscreen.getContext('2d')

      ws.onopen = () => {
        setBrowserRelayActive(true)
        setAutoMouseMode(false)
        showToast('Device camera relay active')
        relayTimerRef.current = window.setInterval(() => {
          if (ws.readyState !== WebSocket.OPEN || !videoRef.current || !ctx) return
          ctx.drawImage(videoRef.current, 0, 0, 480, 360)
          offscreen.toBlob(
            (blob) => {
              if (blob && ws.readyState === WebSocket.OPEN) {
                ws.send(blob)
              }
            },
            'image/jpeg',
            0.6
          )
        }, 50)
      }

      ws.onmessage = (event) => {
        try {
          const packet: TrackingPacket = JSON.parse(event.data as string)
          applyTrackingPacket(packet)
        } catch {
          // ignore
        }
      }

      ws.onerror = () => stopRelay()
      ws.onclose = () => stopRelay()
    } catch {
      showToast('Camera permission denied — staying in Mouse/Touch Mode')
      stopRelay()
    }
  }, [setBrowserRelayActive, setAutoMouseMode, showToast, stopRelay])

  useEffect(() => {
    return () => stopRelay()
  }, [stopRelay])

  // In full-screen AR Space mode, the full viewport IS the camera feed — never render PiP
  if (viewMode === 'ar') {
    return null
  }

  const isDrawing = gesture === 'DRAW_3D'
  const usingBrowserFeed = trackingEngine === 'browser_gpu' && browserCamActive && Boolean(browserStream)
  const activeFeed = usingBrowserFeed || cameraActive || browserRelayActive
  const borderColor = isDrawing ? '#00F0FF' : activeFeed ? '#00FF9D' : '#94A3B8'
  const preferDeviceCam = isRemoteHost() || (!cameraActive && !usingBrowserFeed)

  if (!showCameraPiP && isMobile) {
    return (
      <button
        onClick={() => setCameraPiP(true)}
        aria-label="Open Camera Preview"
        className="fixed safe-pip-bottom right-3 z-40 glass-panel-sm min-w-[44px] min-h-[44px] px-3 flex items-center gap-1.5 text-xs text-primary-text"
        style={{ border: `1px solid ${borderColor}66` }}
      >
        <Camera size={16} style={{ color: borderColor }} />
        <span className="font-mono text-[10px]">CAM</span>
      </button>
    )
  }

  const w = isMobile ? (expanded ? 240 : 180) : expanded ? 300 : window.innerWidth >= 768 && window.innerWidth < 1024 ? 220 : 192
  const h = Math.round(w * 0.75)

  return (
    <AnimatePresence>
      {showCameraPiP && (
        <motion.div
          className="fixed safe-pip-bottom right-3 sm:right-5 z-40"
          initial={{ scale: 0.85, opacity: 0, y: 20 }}
          animate={{ scale: 1, opacity: 1, y: 0 }}
          exit={{ scale: 0.85, opacity: 0, y: 20 }}
          transition={{ type: 'spring', stiffness: 400, damping: 30 }}
        >
          <div
            className="relative rounded-2xl overflow-hidden glass-panel-sm transition-all duration-300"
            style={{
              width: w,
              height: h,
              border: `1px solid ${borderColor}`,
              boxShadow: `0 0 ${isDrawing ? 20 : 10}px ${borderColor}44`,
            }}
          >
            {usingBrowserFeed ? (
              <video
                ref={pipVideoRef}
                muted
                playsInline
                autoPlay
                className="w-full h-full object-cover"
                style={{
                  transform: cameraFacing === 'user' ? 'scaleX(-1)' : undefined,
                  filter: lowLightActive ? 'brightness(1.25) contrast(1.12)' : undefined,
                }}
              />
            ) : browserRelayActive ? (
              <video
                ref={videoRef}
                muted
                playsInline
                autoPlay
                className="w-full h-full object-cover"
                style={{ transform: 'scaleX(-1)' }}
              />
            ) : cameraActive && streamReady && !streamError && !isRemoteHost() ? (
              <img
                src={getMjpegUrl()}
                alt="Webcam preview"
                className="w-full h-full object-cover"
                onError={() => setStreamError(true)}
              />
            ) : (
              <div className="w-full h-full flex flex-col items-center justify-center gap-1.5 bg-obsidian/85 px-2.5">
                <CameraOff size={20} className="text-muted-slate" />
                <span className="font-sans text-[11px] text-muted-slate text-center leading-tight">
                  {preferDeviceCam ? 'Touch / Mouse Mode' : 'No local camera'}
                </span>
                {trackingEngine === 'python_backend' && typeof navigator !== 'undefined' && navigator.mediaDevices && (
                  <button
                    onClick={startRelay}
                    className="mt-0.5 inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[10px] font-medium text-neon-cyan bg-cyan-950/60 border border-neon-cyan/30 hover:bg-cyan-900/50 transition-colors"
                  >
                    <Video size={11} /> Use Device Camera
                  </button>
                )}
              </div>
            )}

            <div className="absolute inset-0 pointer-events-none">
              <div className="absolute bottom-0 left-0 right-0 h-1 bg-black/50">
                <div
                  className="h-full transition-all duration-100"
                  style={{
                    width: `${liveRefs.gesture !== 'IDLE' ? 85 : 18}%`,
                    background: borderColor,
                    boxShadow: `0 0 4px ${borderColor}`,
                  }}
                />
              </div>

              <div className="absolute top-2 left-2">
                <div
                  className="flex items-center gap-1 px-1.5 py-0.5 rounded-md"
                  style={{ background: 'rgba(5,7,14,0.82)' }}
                >
                  <div
                    className={`w-1.5 h-1.5 rounded-full ${activeFeed ? 'animate-pulse' : ''}`}
                    style={{ background: activeFeed ? '#00FF9D' : '#94A3B8' }}
                  />
                  <span
                    className="font-mono text-[9px]"
                    style={{ color: activeFeed ? '#00FF9D' : '#94A3B8' }}
                  >
                    {usingBrowserFeed ? 'AR CAM' : browserRelayActive ? 'RELAY' : cameraActive ? 'LIVE' : 'STANDBY'}
                  </span>
                </div>
              </div>
            </div>

            {browserRelayActive && (
              <button
                onClick={stopRelay}
                className="absolute top-2 right-9 px-1.5 py-0.5 rounded-md text-[9px] font-mono text-red-300 hover:text-red-200"
                style={{ background: 'rgba(5,7,14,0.8)' }}
              >
                STOP
              </button>
            )}

            <button
              onClick={() => (isMobile ? setCameraPiP(false) : setExpanded((v) => !v))}
              aria-label={isMobile ? 'Collapse Camera PiP' : expanded ? 'Shrink Camera PiP' : 'Expand Camera PiP'}
              className="absolute top-2 right-2 p-1 rounded-md text-primary-text/70 hover:text-primary-text transition-colors"
              style={{ background: 'rgba(5,7,14,0.72)' }}
            >
              {isMobile || expanded ? <Minimize2 size={11} /> : <Maximize2 size={11} />}
            </button>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}
