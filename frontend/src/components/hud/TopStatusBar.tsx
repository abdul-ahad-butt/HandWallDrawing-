import { useEffect, useRef, useState } from 'react'
import { motion } from 'framer-motion'
import {
  Wifi,
  WifiOff,
  BookOpen,
  Camera,
  Box,
  Sun,
  Cpu,
  SwitchCamera,
  LogOut,
  Minus,
  Plus,
} from 'lucide-react'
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

export function TopStatusBar({ onLogout }: { onLogout?: () => void }) {
  const authUser = useHandWallStore((s) => s.authUser)
  const deviceProfile = useHandWallStore((s) => s.deviceProfile)
  const cameraFacing = useHandWallStore((s) => s.cameraFacing)
  const toggleCameraFacing = useHandWallStore((s) => s.toggleCameraFacing)
  const wsConnected = useHandWallStore((s) => s.wsConnected)
  const wsLatency = useHandWallStore((s) => s.wsLatency)
  const wsFps = useHandWallStore((s) => s.wsFps)
  const cameraActive = useHandWallStore((s) => s.cameraActive)
  const browserRelayActive = useHandWallStore((s) => s.browserRelayActive)
  const browserCamActive = useHandWallStore((s) => s.browserCamActive)
  const trackingEngine = useHandWallStore((s) => s.trackingEngine)
  const gpuDelegate = useHandWallStore((s) => s.gpuDelegate)
  const cameraBrightness = useHandWallStore((s) => s.cameraBrightness)
  const decreaseBrightness = useHandWallStore((s) => s.decreaseBrightness)
  const increaseBrightness = useHandWallStore((s) => s.increaseBrightness)
  const resetBrightness = useHandWallStore((s) => s.resetBrightness)
  const viewMode = useHandWallStore((s) => s.viewMode)
  const setViewMode = useHandWallStore((s) => s.setViewMode)
  const mouseMode = useHandWallStore((s) => s.mouseMode)
  const gesture = useHandWallStore((s) => s.gesture)
  const holdProgress = useHandWallStore((s) => s.holdProgress)
  const gestureState = useHandWallStore((s) => s.gestureState)
  const keyboardOpen = useHandWallStore((s) => s.keyboardOpen)
  const showGestureGuide = useHandWallStore((s) => s.showGestureGuide)
  const setDrawerTab = useHandWallStore((s) => s.setDrawerTab)
  const toggleGestureGuide = useHandWallStore((s) => s.toggleGestureGuide)

  const openPerformanceTab = () => {
    setDrawerTab('calibration')
    if (!showGestureGuide) toggleGestureGuide()
  }

  const [browserFps, setBrowserFps] = useState(0)
  const brightHoldTimerRef = useRef<number | null>(null)

  const startHoldBrightness = (fn: () => void) => {
    if (brightHoldTimerRef.current) window.clearInterval(brightHoldTimerRef.current)
    brightHoldTimerRef.current = window.setInterval(fn, 180)
  }

  const stopHoldBrightness = () => {
    if (brightHoldTimerRef.current) {
      window.clearInterval(brightHoldTimerRef.current)
      brightHoldTimerRef.current = null
    }
  }

  useEffect(() => {
    return () => stopHoldBrightness()
  }, [])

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
  const stateMeta = mouseMode
    ? gesture === 'DRAW_3D'
      ? { color: '#00F0FF', shortLabel: '✏️ Drawing', fullLabel: '🖱️ Mouse Drawing' }
      : { color: '#00F0FF', shortLabel: '🖱️ Mouse', fullLabel: '🖱️ Mouse Mode' }
    : useFourStateBadge && keyboardOpen && gestureState !== 'NO_HAND'
      ? gestureState === 'CURSOR_PINCH'
        ? { color: '#FFB800', shortLabel: '🤏 Pinch Key', fullLabel: '🤏 Pinch Key to Type' }
        : { color: '#00F0FF', shortLabel: '⌨️ Pinch Keys', fullLabel: '⌨️ Air Keyboard (Pinch Keys)' }
      : STATE_DISPLAY[gestureState]
  const badgeColor = mouseMode
    ? stateMeta.color
    : useFourStateBadge
      ? stateMeta.color
      : GESTURE_COLORS[gesture]

  return (
    <div className="fixed safe-top inset-x-0 z-50 flex justify-center px-2 sm:px-4 pointer-events-none">
      <motion.div
        className="pointer-events-auto max-w-[calc(100vw-12px)]"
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

          {/* Hand-clickable Live Brightness (- / 100% / +) Pill */}
          {camReady && (
            <div
              className="hidden sm:flex items-center gap-0.5 rounded-full bg-white/5 border border-white/10 px-1.5 py-0.5 shrink-0"
              role="group"
              aria-label="Live AR Camera Brightness"
            >
              <Sun size={11} className="text-amber-300 mx-0.5 shrink-0" />
              <button
                type="button"
                data-hand-clickable="true"
                data-hand-hold="true"
                onClick={() => decreaseBrightness()}
                onMouseDown={() => startHoldBrightness(() => decreaseBrightness())}
                onMouseUp={stopHoldBrightness}
                onMouseLeave={stopHoldBrightness}
                aria-label="Decrease Camera Brightness"
                title="Decrease Brightness ([)"
                className="p-1 rounded-full text-muted-slate hover:text-amber-300 hover:bg-white/10 transition-colors"
              >
                <Minus size={11} />
              </button>
              <button
                type="button"
                data-hand-clickable="true"
                onClick={resetBrightness}
                aria-label="Reset Camera Brightness"
                title="Reset Brightness to 100%"
                className="px-1 py-0.5 rounded-full font-mono text-[10px] text-primary-text hover:text-amber-300 transition-colors min-w-[34px]"
              >
                {Math.round(cameraBrightness * 100)}%
              </button>
              <button
                type="button"
                data-hand-clickable="true"
                data-hand-hold="true"
                onClick={() => increaseBrightness()}
                onMouseDown={() => startHoldBrightness(() => increaseBrightness())}
                onMouseUp={stopHoldBrightness}
                onMouseLeave={stopHoldBrightness}
                aria-label="Increase Camera Brightness"
                title="Increase Brightness (])"
                className="p-1 rounded-full text-muted-slate hover:text-amber-300 hover:bg-white/10 transition-colors"
              >
                <Plus size={11} />
              </button>
            </div>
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
            {useFourStateBadge || mouseMode ? (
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
            className="flex items-center justify-center gap-1.5 min-w-[44px] min-h-[44px] sm:min-w-[34px] sm:min-h-[30px] sm:px-2 sm:py-1 rounded-lg text-xs text-muted-slate hover:text-primary-text hover:bg-white/5 transition-colors shrink-0"
            aria-label="Open Gesture Guide and Saved Canvases"
            title="Gestures, Performance & Vault"
          >
            <BookOpen size={15} />
            <span className="hidden lg:inline font-sans font-medium hud-text">Guide &amp; Vault</span>
          </button>

          {/* Subtle Performance Tier indicator */}
          <button
            type="button"
            data-hand-clickable="true"
            onClick={openPerformanceTab}
            className={`hidden sm:flex items-center px-2 py-0.5 rounded-md font-mono text-[10px] font-semibold border transition-colors shrink-0 ${
              deviceProfile.activeTier === 'low'
                ? 'border-amber-400/35 bg-amber-500/10 text-amber-300'
                : deviceProfile.activeTier === 'high'
                  ? 'border-neon-cyan/35 bg-cyan-500/10 text-neon-cyan'
                  : 'border-white/15 bg-white/5 text-slate-300'
            }`}
            title={`Performance Tier: ${deviceProfile.activeTier.toUpperCase()} (${deviceProfile.deviceClass})`}
          >
            {deviceProfile.activeTier === 'medium'
              ? 'MED'
              : deviceProfile.activeTier.toUpperCase()}
          </button>

          {/* Mobile / Tablet Front-Rear Camera Flip */}
          {deviceProfile.isTouch && isBrowserEngine && camReady && (
            <button
              type="button"
              data-hand-clickable="true"
              onClick={toggleCameraFacing}
              aria-label={`Switch Camera (Currently ${cameraFacing === 'user' ? 'Front' : 'Rear'})`}
              title="Flip Front/Rear Camera"
              className="flex items-center justify-center min-w-[44px] min-h-[44px] sm:min-w-[34px] sm:min-h-[32px] rounded-lg text-muted-slate hover:text-neon-cyan hover:bg-white/5 transition-colors shrink-0"
            >
              <SwitchCamera size={15} />
            </button>
          )}

          {/* Authenticated Username & Sign Out */}
          {authUser && onLogout && (
            <>
              <div className="w-px h-4 bg-white/10 shrink-0" />
              <div className="flex items-center gap-1 shrink-0">
                <span
                  className="hidden xl:inline font-mono text-[11px] text-slate-300 max-w-[96px] truncate"
                  title={`Signed in as ${authUser.username}`}
                >
                  @{authUser.username}
                </span>
                <button
                  type="button"
                  data-hand-clickable="true"
                  onClick={onLogout}
                  aria-label="Sign Out"
                  title={`Sign Out (@${authUser.username})`}
                  className="flex items-center justify-center min-w-[44px] min-h-[44px] sm:min-w-[32px] sm:min-h-[30px] sm:px-2 rounded-lg text-muted-slate hover:text-red-300 hover:bg-red-500/10 transition-colors shrink-0"
                >
                  <LogOut size={14} />
                </button>
              </div>
            </>
          )}
        </div>
      </motion.div>
    </div>
  )
}
