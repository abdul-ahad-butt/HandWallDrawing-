import { useEffect, useState } from 'react'
import { motion } from 'framer-motion'
import { Wifi, WifiOff, BookOpen, Camera, Box, Sun, Cpu } from 'lucide-react'
import { useHandWallStore, liveRefs } from '@/store/useHandWallStore'
import { GESTURE_LABELS, GESTURE_COLORS, type HandGestureState } from '@/types/handwall'

const STATE_DISPLAY: Record<
  HandGestureState,
  { color: string; shortLabel: string; fullLabel: string }
> = {
  NO_HAND: {
    color: '#94A3B8',
    shortLabel: 'Show Hand',
    fullLabel: 'Show Hand',
  },
  HAND_DETECTED_IDLE: {
    color: '#00FF9D',
    shortLabel: 'Hand Ready (Off)',
    fullLabel: 'Hand Detected — Drawing Off',
  },
  DRAWING_SINGLE_FINGER: {
    color: '#00F0FF',
    shortLabel: '✍️ Writing',
    fullLabel: '✍️ Writing',
  },
  CURSOR_PINCH: {
    color: '#FFB800',
    shortLabel: '👆 Hand Cursor',
    fullLabel: '👆 Hand Cursor',
  },
}

export function TopStatusBar() {
  const wsConnected = useHandWallStore((s) => s.wsConnected)
  const wsLatency = useHandWallStore((s) => s.wsLatency)
  const wsFps = useHandWallStore((s) => s.wsFps)
  const cameraActive = useHandWallStore((s) => s.cameraActive)
  const browserRelayActive = useHandWallStore((s) => s.browserRelayActive)
  const browserCamActive = useHandWallStore((s) => s.browserCamActive)
  const trackingEngine = useHandWallStore((s) => s.trackingEngine)
  const gpuDelegate = useHandWallStore((s) => s.gpuDelegate)
  const lowLightActive = useHandWallStore((s) => s.lowLightActive)
  const lowLightBoost = useHandWallStore((s) => s.lowLightBoost)
  const setCalibration = useHandWallStore((s) => s.setCalibration)
  const viewMode = useHandWallStore((s) => s.viewMode)
  const setViewMode = useHandWallStore((s) => s.setViewMode)
  const mouseMode = useHandWallStore((s) => s.mouseMode)
  const gesture = useHandWallStore((s) => s.gesture)
  const holdProgress = useHandWallStore((s) => s.holdProgress)
  const gestureState = useHandWallStore((s) => s.gestureState)
  const keyboardOpen = useHandWallStore((s) => s.keyboardOpen)
  const toggleGestureGuide = useHandWallStore((s) => s.toggleGestureGuide)

  const [browserFps, setBrowserFps] = useState(0)

  useEffect(() => {
    if (trackingEngine !== 'browser_gpu') return
    const timer = window.setInterval(() => {
      setBrowserFps(Math.round(liveRefs.fps || 0))
    }, 400)
    return () => window.clearInterval(timer)
  }, [trackingEngine])

  const isBrowserEngine = trackingEngine === 'browser_gpu'
  const camReady = isBrowserEngine ? browserCamActive : cameraActive || browserRelayActive
  const shownFps = isBrowserEngine ? browserFps : Math.round(wsFps)
  const engineLabel = isBrowserEngine ? gpuDelegate : 'PyCV'

  const useFourStateBadge = isBrowserEngine && camReady && !mouseMode
  const isAirTyping = useFourStateBadge && keyboardOpen && gestureState !== 'NO_HAND' && gestureState !== 'CURSOR_PINCH'
  const stateMeta = isAirTyping
    ? { color: '#00F0FF', shortLabel: '⌨️ Air Typing', fullLabel: '⌨️ Air Typing (1 Finger)' }
    : STATE_DISPLAY[gestureState]
  const badgeColor = useFourStateBadge ? stateMeta.color : GESTURE_COLORS[gesture]

  return (
    <div className="fixed safe-top inset-x-0 z-50 flex justify-center px-2 sm:px-4 pointer-events-none">
      <motion.div
        className="pointer-events-auto max-w-full"
        initial={{ y: -60, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        transition={{ type: 'spring', stiffness: 300, damping: 30, delay: 0.2 }}
      >
        <div className="glass-panel px-2.5 sm:px-4 py-1.5 sm:py-2 flex items-center gap-1.5 sm:gap-3 whitespace-nowrap max-w-full overflow-x-auto">
          <span
            className="font-display font-bold hud-brand tracking-tight aurora-text select-none shrink-0"
            style={{ letterSpacing: '-0.02em' }}
          >
            HandWall
          </span>

          <div className="w-px h-4 bg-white/10 shrink-0" />

          {/* AR Space / 3D Studio mode segmented pill */}
          <div
            className="flex items-center p-0.5 rounded-lg bg-white/5 border border-white/10 shrink-0"
            role="group"
            aria-label="Canvas View Mode"
          >
            <button
              type="button"
              data-hand-clickable="true"
              onClick={() => setViewMode('ar')}
              aria-pressed={viewMode === 'ar'}
              className={`flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium transition-all ${
                viewMode === 'ar'
                  ? 'bg-cyan-500/20 text-neon-cyan border border-cyan-400/30 shadow-sm'
                  : 'text-muted-slate hover:text-primary-text border border-transparent'
              }`}
              title="Full-Screen Live Camera AR Mode"
            >
              <Camera size={12} />
              <span>
                AR<span className="hidden sm:inline"> Space</span>
              </span>
            </button>
            <button
              type="button"
              data-hand-clickable="true"
              onClick={() => setViewMode('studio')}
              aria-pressed={viewMode === 'studio'}
              className={`flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium transition-all ${
                viewMode === 'studio'
                  ? 'bg-violet-500/20 text-electric-violet border border-violet-400/30 shadow-sm'
                  : 'text-muted-slate hover:text-primary-text border border-transparent'
              }`}
              title="Dark 3D Studio Grid Mode"
            >
              <Box size={12} />
              <span>
                3D<span className="hidden sm:inline"> Studio</span>
              </span>
            </button>
          </div>

          <div className="hidden sm:block w-px h-4 bg-white/10 shrink-0" />

          {/* Live / Engine Status */}
          <div
            className="hidden sm:flex items-center gap-1.5 shrink-0"
            title={isBrowserEngine ? `Browser ${gpuDelegate} Tracking` : 'Backend WebSocket Telemetry'}
          >
            {isBrowserEngine ? (
              <Cpu size={13} className={camReady ? 'text-matrix-emerald' : 'text-solar-gold'} />
            ) : wsConnected ? (
              <Wifi size={13} className="text-matrix-emerald" />
            ) : (
              <WifiOff size={13} className="text-red-400" />
            )}
            <span
              className={`font-mono text-[11px] ${
                camReady ? 'text-matrix-emerald' : wsConnected ? 'text-solar-gold' : 'text-red-400'
              }`}
            >
              {camReady && !mouseMode ? engineLabel : mouseMode ? 'MOUSE' : wsConnected ? 'VAULT' : 'OFF'}
            </span>
          </div>

          {/* FPS Telemetry */}
          <div className="hidden md:flex items-center gap-2.5 font-mono hud-text text-muted-slate shrink-0">
            <span>
              <span className="text-primary-text">{shownFps}</span> FPS
            </span>
            {!isBrowserEngine && (
              <span>
                <span className="text-primary-text">{wsLatency}</span>ms
              </span>
            )}
          </div>

          {/* Hand-clickable Low-Light Boost toggle pill */}
          {camReady && (
            <button
              type="button"
              data-hand-clickable="true"
              onClick={() => setCalibration({ lowLightBoost: !lowLightBoost })}
              className={`hidden sm:flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-mono shrink-0 border transition-all ${
                lowLightActive || lowLightBoost
                  ? 'bg-amber-500/15 border-amber-400/30 text-amber-300'
                  : 'bg-white/5 border-white/10 text-muted-slate hover:text-primary-text'
              }`}
              title="Toggle Hardware Low-Light CSS Contrast Boost"
            >
              <Sun size={11} />
              <span className="hidden lg:inline">Low-Light Boost</span>
              <span className="lg:hidden">Boost</span>
            </button>
          )}

          <div className="w-px h-4 bg-white/10 shrink-0" />

          {/* Clear 4-State Gesture Pill */}
          <div className="flex items-center gap-1.5 min-w-[78px] sm:min-w-[112px] shrink-0">
            <div
              className="w-2 h-2 rounded-full shrink-0"
              style={{
                background: badgeColor,
                boxShadow: `0 0 6px ${badgeColor}`,
              }}
            />
            {useFourStateBadge ? (
              <span className="font-sans text-[11px] sm:text-xs font-medium text-primary-text">
                <span className="md:hidden">{stateMeta.shortLabel}</span>
                <span className="hidden md:inline">{stateMeta.fullLabel}</span>
              </span>
            ) : (
              <span className="font-sans text-[11px] sm:text-xs font-medium text-primary-text">
                {GESTURE_LABELS[gesture]}
              </span>
            )}
            {holdProgress > 0 && (
              <div className="w-8 sm:w-12 h-1 bg-white/10 rounded-full overflow-hidden">
                <div
                  className="h-full rounded-full transition-all duration-75"
                  style={{ background: badgeColor, width: `${holdProgress * 100}%` }}
                />
              </div>
            )}
          </div>

          <div className="w-px h-4 bg-white/10 shrink-0" />

          <button
            type="button"
            data-hand-clickable="true"
            onClick={toggleGestureGuide}
            className="flex items-center justify-center gap-1.5 min-w-[36px] min-h-[36px] sm:min-h-[30px] sm:px-2.5 sm:py-1 rounded-lg text-xs text-muted-slate hover:text-primary-text hover:bg-white/5 transition-colors shrink-0"
            aria-label="Open Gesture Guide and Saved Canvases"
            title="Gestures, Calibration & Vault"
          >
            <BookOpen size={15} />
            <span className="hidden md:inline font-sans font-medium hud-text">Guide &amp; Vault</span>
          </button>
        </div>
      </motion.div>
    </div>
  )
}
