import { useState, useEffect, useCallback } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { X, Trash2, Download, FolderOpen, Pencil, Check, Sliders, Cpu } from 'lucide-react'
import { useHandWallStore, liveRefs, type DrawerTab } from '@/store/useHandWallStore'
import { apiClient } from '@/lib/apiClient'
import {
  SMOOTHING_PRESETS,
  type Session,
  type SmoothingPreset,
  type TrackingEngine,
} from '@/types/handwall'
import type { PerfTierOverride } from '@/lib/deviceProfiler'

const GESTURES = [
  {
    gesture: '☝️',
    name: 'Writing (Single Index Up)',
    desc: 'Extend ONLY your index finger with middle curled to paint smooth glowing ink aligned pixel-for-pixel to your fingertip.',
    color: '#00F0FF',
  },
  {
    gesture: '✊',
    name: 'Hand Detected — Drawing Off',
    desc: 'Make a fist, close your fingers, or lift 2+ fingers to stop writing immediately with zero stray lines.',
    color: '#00FF9D',
  },
  {
    gesture: '🤏',
    name: 'Hand Cursor (Thumb + Index Pinch)',
    desc: 'Touch thumb & index tips together (< 0.22) at equal height to hover & hold-click any UI button or slider.',
    color: '#FFB800',
  },
  {
    gesture: '🙌',
    name: '2-Hand Pinch Zoom & Dock (- / + / 0)',
    desc: 'Pinch both hands and spread apart / bring together to zoom smoothly (Medium/High), or use Zoom - / + in AR Space (100%–260%) & 3D Studio.',
    color: '#8B5CF6',
  },
]

const FINGER_LABELS = ['T', 'I', 'M', 'R', 'P']
const FINGER_NAMES = ['Thumb', 'Index', 'Middle', 'Ring', 'Pinky']

interface GestureGuideDrawerProps {
  onLoadSession: (session: Session) => void
  onRenameSession: (id: string | number, name: string) => void
  onDeleteSession: (id: string | number) => void
  onSwitchTrackingEngine?: (engine: TrackingEngine) => void
}

export function GestureGuideDrawer({
  onLoadSession,
  onRenameSession,
  onDeleteSession,
  onSwitchTrackingEngine,
}: GestureGuideDrawerProps) {
  const showGestureGuide = useHandWallStore((s) => s.showGestureGuide)
  const toggleGestureGuide = useHandWallStore((s) => s.toggleGestureGuide)
  const drawerTab = useHandWallStore((s) => s.drawerTab)
  const setDrawerTab = useHandWallStore((s) => s.setDrawerTab)
  const sessions = useHandWallStore((s) => s.sessions)

  const trackingEngine = useHandWallStore((s) => s.trackingEngine)
  const setTrackingEngine = useHandWallStore((s) => s.setTrackingEngine)
  const gpuDelegate = useHandWallStore((s) => s.gpuDelegate)
  const deviceProfile = useHandWallStore((s) => s.deviceProfile)
  const perfTierOverride = useHandWallStore((s) => s.perfTierOverride)
  const setPerfTierOverride = useHandWallStore((s) => s.setPerfTierOverride)
  const fistClearEnabled = useHandWallStore((s) => s.fistClearEnabled)
  const setFistClearEnabled = useHandWallStore((s) => s.setFistClearEnabled)

  const fingerStates = useHandWallStore((s) => s.fingerStates)
  const pinchRatio = useHandWallStore((s) => s.pinchRatio)
  const smoothingPreset = useHandWallStore((s) => s.smoothingPreset)
  const minCutoff = useHandWallStore((s) => s.minCutoff)
  const beta = useHandWallStore((s) => s.beta)
  const pinchThreshold = useHandWallStore((s) => s.pinchThreshold)
  const lowLightBoost = useHandWallStore((s) => s.lowLightBoost)
  const setCalibration = useHandWallStore((s) => s.setCalibration)
  const showToast = useHandWallStore((s) => s.showToast)

  const [editingId, setEditingId] = useState<string | number | null>(null)
  const [editName, setEditName] = useState('')
  const [liveTelemetry, setLiveTelemetry] = useState<{
    fingers: boolean[]
    pinchRatio: number
  }>(() => ({ fingers: [...fingerStates], pinchRatio }))
  const [isMobile, setIsMobile] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 768 : false
  )

  const isLocalDevHost =
    typeof window !== 'undefined' &&
    ['localhost', '127.0.0.1', '::1'].includes(window.location.hostname)

  useEffect(() => {
    const onResize = () => setIsMobile(window.innerWidth < 768)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  // Lightweight 10 Hz poll of liveRefs while Calibration tab is visible
  useEffect(() => {
    if (!showGestureGuide || drawerTab !== 'calibration') return
    const syncNow = () => {
      setLiveTelemetry({
        fingers: [...liveRefs.fingerStates],
        pinchRatio: liveRefs.pinchRatio,
      })
    }
    syncNow()
    const timer = window.setInterval(syncNow, 100)
    return () => window.clearInterval(timer)
  }, [showGestureGuide, drawerTab])

  // Sync calibration with Python backend only when Python OpenCV engine is selected
  useEffect(() => {
    if (!showGestureGuide || trackingEngine !== 'python_backend' || !isLocalDevHost) return
    apiClient.getSettings().then((data) => {
      if (!data) return
      setCalibration({
        minCutoff: data.one_euro_min_cutoff ?? 1.6,
        beta: data.one_euro_beta ?? 0.05,
        pinchThreshold: data.pinch_threshold ?? 0.24,
        lowLightBoost: data.low_light_boost ?? false,
      })
    })
  }, [showGestureGuide, trackingEngine, isLocalDevHost, setCalibration])

  const patchSettings = useCallback(
    async (payload: Record<string, number | boolean>) => {
      if (trackingEngine !== 'python_backend' || !isLocalDevHost) return
      await apiClient.patchSettings(payload)
    },
    [trackingEngine, isLocalDevHost]
  )

  const applyPreset = (preset: SmoothingPreset) => {
    const cfg = SMOOTHING_PRESETS[preset]
    setCalibration({ smoothingPreset: preset, minCutoff: cfg.minCutoff, beta: cfg.beta })
    patchSettings({ one_euro_min_cutoff: cfg.minCutoff, one_euro_beta: cfg.beta })
    showToast(`Preset: ${cfg.label}`)
  }

  const handleEngineSelect = (engine: TrackingEngine) => {
    if (engine === trackingEngine) return
    if (onSwitchTrackingEngine) {
      onSwitchTrackingEngine(engine)
    } else {
      setTrackingEngine(engine)
    }
  }

  const startRename = (s: Session) => {
    setEditingId(s.id)
    setEditName(s.name)
  }

  const commitRename = (id: string | number) => {
    const trimmed = editName.trim()
    if (trimmed) {
      onRenameSession(id, trimmed)
    }
    setEditingId(null)
  }

  const drawerMotion = isMobile
    ? { initial: { y: '100%' }, animate: { y: 0 }, exit: { y: '100%' } }
    : { initial: { x: 360 }, animate: { x: 0 }, exit: { x: 360 } }

  return (
    <AnimatePresence>
      {showGestureGuide && (
        <>
          <motion.div
            className="fixed inset-0 z-40 bg-black/45 backdrop-blur-sm"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={toggleGestureGuide}
          />

          <motion.div
            className={
              isMobile
                ? 'fixed inset-x-0 bottom-0 max-h-[75dvh] z-50 glass-panel rounded-t-2xl rounded-b-none flex flex-col safe-drawer-bottom'
                : 'fixed right-0 top-0 bottom-0 w-[360px] max-w-[90vw] z-50 glass-panel rounded-l-2xl rounded-r-none flex flex-col'
            }
            initial={drawerMotion.initial}
            animate={drawerMotion.animate}
            exit={drawerMotion.exit}
            transition={{ type: 'spring', stiffness: 400, damping: 36 }}
          >
            {isMobile && (
              <div className="w-10 h-1 bg-white/25 rounded-full mx-auto mt-2.5 shrink-0" />
            )}

            <div className="flex items-center justify-between px-5 py-3.5 border-b border-white/[0.08] shrink-0">
              <span className="font-display font-semibold text-sm text-primary-text">
                Studio Guide &amp; Vault
              </span>
              <button
                onClick={toggleGestureGuide}
                aria-label="Close drawer"
                className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg text-muted-slate hover:text-primary-text"
              >
                <X size={16} />
              </button>
            </div>

            <div className="flex border-b border-white/[0.08] shrink-0">
              {(
                [
                  { key: 'gestures', label: 'Gestures' },
                  { key: 'calibration', label: 'Calibration' },
                  { key: 'sessions', label: `Saved (${sessions.length})` },
                ] as { key: DrawerTab; label: string }[]
              ).map((t) => (
                <button
                  key={t.key}
                  onClick={() => setDrawerTab(t.key)}
                  className={`flex-1 py-2.5 font-sans text-xs font-medium transition-colors ${
                    drawerTab === t.key
                      ? 'text-neon-cyan border-b-2 border-neon-cyan'
                      : 'text-muted-slate hover:text-primary-text'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            <div className="flex-1 overflow-y-auto py-3">
              {drawerTab === 'gestures' && (
                <div className="flex flex-col gap-1 px-3">
                  {GESTURES.map((g) => (
                    <div
                      key={g.name}
                      className="p-3 rounded-xl hover:bg-white/[0.04] transition-colors"
                    >
                      <div className="flex items-center gap-2 mb-1">
                        <span className="text-lg">{g.gesture}</span>
                        <span className="font-sans text-xs font-semibold" style={{ color: g.color }}>
                          {g.name}
                        </span>
                      </div>
                      <p className="font-sans text-[11px] text-muted-slate leading-relaxed">
                        {g.desc}
                      </p>
                    </div>
                  ))}
                  <div className="mt-2 p-3 rounded-xl border border-white/[0.06] bg-white/[0.02]">
                    <p className="font-sans text-xs font-semibold text-neon-cyan mb-1">
                      🖱️ Touch &amp; Mouse Fallback
                    </p>
                    <p className="font-sans text-[11px] text-muted-slate leading-relaxed">
                      1-finger / Left-drag writes 3D neon strokes · Right-drag (or 2-finger pinch in 3D Inspect / Studio) orbits &amp; zooms.
                    </p>
                  </div>
                </div>
              )}

              {drawerTab === 'calibration' && (
                <div className="flex flex-col gap-4 px-4 py-1">
                  {/* Device & Performance Profile Selector */}
                  <div className="p-3 rounded-xl border border-white/[0.08] bg-white/[0.02]">
                    <div className="flex items-center justify-between gap-2 mb-1">
                      <span className="font-sans text-xs font-semibold text-primary-text">
                        Device Performance Tier
                      </span>
                      <span className="font-mono text-[10px] text-neon-cyan uppercase">
                        {deviceProfile.activeTier}
                      </span>
                    </div>
                    <p className="font-mono text-[10px] text-muted-slate mb-2.5 truncate">
                      {deviceProfile.deviceClass.toUpperCase()} · {deviceProfile.osName} · {deviceProfile.browserName} · {deviceProfile.cores}c/{deviceProfile.memoryGb}GB
                    </p>
                    <div className="grid grid-cols-4 gap-1.5">
                      {(
                        [
                          { id: 'auto', label: 'Auto' },
                          { id: 'low', label: 'Low' },
                          { id: 'medium', label: 'Balanced' },
                          { id: 'high', label: 'High' },
                        ] as ReadonlyArray<{ id: PerfTierOverride; label: string }>
                      ).map(({ id, label }) => {
                        const active = perfTierOverride === id
                        return (
                          <button
                            type="button"
                            key={id}
                            onClick={() => {
                              setPerfTierOverride(id)
                              showToast(`Performance: ${label}`)
                            }}
                            aria-pressed={active}
                            className={`py-1.5 px-1 rounded-lg text-[10px] font-medium border transition-all ${
                              active
                                ? 'border-neon-cyan/60 bg-cyan-950/50 text-neon-cyan'
                                : 'border-white/10 bg-white/[0.03] text-muted-slate hover:text-primary-text'
                            }`}
                          >
                            {label}
                          </button>
                        )
                      })}
                    </div>
                  </div>

                  {/* Tracking Engine Selector */}
                  <div className="p-3 rounded-xl border border-white/[0.08] bg-white/[0.02]">
                    <div className="flex items-center justify-between mb-2">
                      <span className="font-sans text-xs font-semibold text-primary-text flex items-center gap-1.5">
                        <Cpu size={13} className="text-matrix-emerald" /> Tracking Engine
                      </span>
                      <span className="font-mono text-[10px] text-matrix-emerald">
                        {trackingEngine === 'browser_gpu' ? `Browser ${gpuDelegate}` : 'Python CV'}
                      </span>
                    </div>
                    <div className="grid grid-cols-1 gap-1.5">
                      <button
                        type="button"
                        onClick={() => handleEngineSelect('browser_gpu')}
                        aria-pressed={trackingEngine === 'browser_gpu'}
                        className={`text-left px-2.5 py-2 rounded-lg text-[11px] font-medium border transition-all ${
                          trackingEngine === 'browser_gpu'
                            ? 'border-matrix-emerald/60 bg-emerald-950/40 text-matrix-emerald'
                            : 'border-white/10 bg-white/[0.02] text-muted-slate hover:text-primary-text'
                        }`}
                      >
                        Browser GPU (60 FPS — Recommended)
                      </button>
                      <button
                        type="button"
                        disabled={!isLocalDevHost}
                        onClick={() => handleEngineSelect('python_backend')}
                        aria-pressed={trackingEngine === 'python_backend'}
                        className={`text-left px-2.5 py-2 rounded-lg text-[11px] font-medium border transition-all flex items-center justify-between ${
                          !isLocalDevHost
                            ? 'border-white/5 bg-white/[0.01] text-muted-slate/50 cursor-not-allowed'
                            : trackingEngine === 'python_backend'
                              ? 'border-neon-cyan/60 bg-cyan-950/40 text-neon-cyan'
                              : 'border-white/10 bg-white/[0.02] text-muted-slate hover:text-primary-text'
                        }`}
                      >
                        <span>Python OpenCV Backend</span>
                        <span className="font-mono text-[9px] uppercase px-1.5 py-0.5 rounded bg-white/5 border border-white/10">
                          {isLocalDevHost ? 'Optional' : 'Local Dev Only'}
                        </span>
                      </button>
                    </div>
                  </div>

                  {/* Live 5-finger visual state indicator */}
                  <div className="p-3 rounded-xl border border-white/[0.08] bg-white/[0.02]">
                    <div className="flex items-center justify-between mb-2">
                      <span className="font-sans text-xs font-semibold text-primary-text flex items-center gap-1.5">
                        <Sliders size={13} className="text-neon-cyan" /> Live Finger Telemetry
                      </span>
                      <span className="font-mono text-[10px] text-muted-slate">
                        Pinch: {liveTelemetry.pinchRatio.toFixed(2)}
                      </span>
                    </div>

                    <div className="grid grid-cols-5 gap-1.5 mb-3">
                      {FINGER_LABELS.map((lbl, idx) => {
                        const active = liveTelemetry.fingers[idx] ?? false
                        return (
                          <div
                            key={lbl}
                            title={FINGER_NAMES[idx]}
                            className={`py-1.5 rounded-lg text-center font-mono text-xs font-semibold border transition-all ${
                              active
                                ? 'bg-emerald-950/70 border-matrix-emerald text-matrix-emerald shadow-[0_0_10px_rgba(0,255,157,0.3)]'
                                : 'bg-white/[0.03] border-white/10 text-muted-slate'
                            }`}
                          >
                            {lbl}
                          </div>
                        )
                      })}
                    </div>

                    {/* Live pinch ratio bar */}
                    <div className="relative h-2 rounded-full bg-white/10 overflow-hidden">
                      <div
                        className="h-full transition-all duration-75 rounded-full"
                        style={{
                          width: `${Math.min(100, Math.round(liveTelemetry.pinchRatio * 100))}%`,
                          background: liveTelemetry.pinchRatio < pinchThreshold ? '#8B5CF6' : '#00F0FF',
                        }}
                      />
                      <div
                        className="absolute top-0 bottom-0 w-0.5 bg-solar-gold"
                        style={{ left: `${Math.min(100, Math.round(pinchThreshold * 100))}%` }}
                        title="Pinch trigger threshold"
                      />
                    </div>
                  </div>

                  {/* Smoothing presets */}
                  <div>
                    <p className="font-sans text-xs font-semibold text-primary-text mb-2">
                      One-Euro Smoothing Preset
                    </p>
                    <div className="grid grid-cols-3 gap-1.5">
                      {(Object.keys(SMOOTHING_PRESETS) as SmoothingPreset[]).map((key) => {
                        const active = smoothingPreset === key
                        return (
                          <button
                            key={key}
                            onClick={() => applyPreset(key)}
                            className={`py-2 px-1.5 rounded-lg text-[11px] font-medium border transition-all ${
                              active
                                ? 'border-neon-cyan bg-cyan-950/50 text-neon-cyan'
                                : 'border-white/10 bg-white/[0.03] text-muted-slate hover:text-primary-text'
                            }`}
                          >
                            {SMOOTHING_PRESETS[key].label}
                          </button>
                        )
                      })}
                    </div>
                  </div>

                  {/* Fine-tuning sliders */}
                  <div className="flex flex-col gap-3">
                    <div>
                      <div className="flex justify-between text-[11px] mb-1">
                        <span className="text-muted-slate">Min Cutoff (Stability)</span>
                        <span className="font-mono text-primary-text">{minCutoff.toFixed(2)} Hz</span>
                      </div>
                      <input
                        type="range"
                        min="0.4"
                        max="3.0"
                        step="0.05"
                        value={minCutoff}
                        onChange={(e) => {
                          const v = parseFloat(e.target.value)
                          setCalibration({ minCutoff: v })
                          patchSettings({ one_euro_min_cutoff: v })
                        }}
                        className="w-full"
                      />
                    </div>

                    <div>
                      <div className="flex justify-between text-[11px] mb-1">
                        <span className="text-muted-slate">Speed Beta (Responsiveness)</span>
                        <span className="font-mono text-primary-text">{beta.toFixed(3)}</span>
                      </div>
                      <input
                        type="range"
                        min="0.005"
                        max="0.15"
                        step="0.005"
                        value={beta}
                        onChange={(e) => {
                          const v = parseFloat(e.target.value)
                          setCalibration({ beta: v })
                          patchSettings({ one_euro_beta: v })
                        }}
                        className="w-full"
                      />
                    </div>

                    <div>
                      <div className="flex justify-between text-[11px] mb-1">
                        <span className="text-muted-slate">Pinch Sensitivity</span>
                        <span className="font-mono text-primary-text">{pinchThreshold.toFixed(2)}</span>
                      </div>
                      <input
                        type="range"
                        min="0.15"
                        max="0.45"
                        step="0.01"
                        value={pinchThreshold}
                        onChange={(e) => {
                          const v = parseFloat(e.target.value)
                          setCalibration({ pinchThreshold: v })
                          patchSettings({ pinch_threshold: v })
                        }}
                        className="w-full"
                      />
                    </div>
                  </div>

                  {/* Low-light boost toggle */}
                  <div className="flex items-center justify-between p-3 rounded-xl border border-white/[0.08] bg-white/[0.02]">
                    <div>
                      <p className="font-sans text-xs font-medium text-primary-text">
                        Low-Light Gamma Boost
                      </p>
                      <p className="font-sans text-[10px] text-muted-slate">
                        Auto-brightens dim rooms for MediaPipe
                      </p>
                    </div>
                    <button
                      onClick={() => {
                        const next = !lowLightBoost
                        setCalibration({ lowLightBoost: next })
                        patchSettings({ low_light_boost: next })
                      }}
                      className={`px-3 py-1.5 rounded-lg font-mono text-xs border transition-all ${
                        lowLightBoost
                          ? 'bg-emerald-950/60 border-matrix-emerald text-matrix-emerald'
                          : 'bg-white/[0.04] border-white/15 text-muted-slate'
                      }`}
                    >
                      {lowLightBoost ? 'ON' : 'OFF'}
                    </button>
                  </div>

                  {/* Opt-in Fist Hold Clear toggle (OFF by default to prevent false dark-room clears) */}
                  <div className="flex items-center justify-between p-3 rounded-xl border border-white/[0.08] bg-white/[0.02]">
                    <div>
                      <p className="font-sans text-xs font-medium text-primary-text">
                        Fist Hold Clear Gesture
                      </p>
                      <p className="font-sans text-[10px] text-muted-slate">
                        Require 1.4s steady closed fist (OFF prevents accidental clears)
                      </p>
                    </div>
                    <button
                      onClick={() => setFistClearEnabled(!fistClearEnabled)}
                      aria-pressed={fistClearEnabled}
                      className={`px-3 py-1.5 rounded-lg font-mono text-xs border transition-all ${
                        fistClearEnabled
                          ? 'bg-red-950/60 border-red-400 text-red-300'
                          : 'bg-white/[0.04] border-white/15 text-muted-slate'
                      }`}
                    >
                      {fistClearEnabled ? 'ON' : 'OFF'}
                    </button>
                  </div>
                </div>
              )}

              {drawerTab === 'sessions' && (
                <div className="flex flex-col gap-2 px-3">
                  {sessions.length === 0 && (
                    <div className="flex flex-col items-center gap-3 py-10 text-center">
                      <FolderOpen size={36} className="text-muted-slate/50" />
                      <span className="font-sans text-xs text-muted-slate">
                        No saved sessions yet.<br />Press Save in the dock to store your 3D artwork.
                      </span>
                    </div>
                  )}
                  {sessions.map((session) => (
                    <div
                      key={session.id}
                      className="p-3 rounded-xl border border-white/[0.06] hover:border-white/[0.12] transition-all"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          {editingId === session.id ? (
                            <div className="flex items-center gap-1">
                              <input
                                value={editName}
                                onChange={(e) => setEditName(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') commitRename(session.id)
                                  if (e.key === 'Escape') setEditingId(null)
                                }}
                                autoFocus
                                className="w-full bg-black/40 border border-neon-cyan/40 rounded px-1.5 py-0.5 text-xs text-primary-text outline-none"
                              />
                              <button
                                onClick={() => commitRename(session.id)}
                                aria-label="Confirm rename"
                                className="p-1 text-matrix-emerald hover:bg-emerald-900/20 rounded"
                              >
                                <Check size={12} />
                              </button>
                            </div>
                          ) : (
                            <p className="font-sans text-xs font-medium text-primary-text truncate">
                              {session.name}
                            </p>
                          )}
                          <p className="font-mono text-[10px] text-muted-slate mt-0.5">
                            {session.strokes?.length ?? 0} strokes ·{' '}
                            {new Date(session.created_at).toLocaleDateString()}
                          </p>
                        </div>
                        <div className="flex gap-1 shrink-0">
                          <button
                            onClick={() => onLoadSession(session)}
                            aria-label="Load session"
                            className="p-1.5 rounded-lg text-muted-slate hover:text-neon-cyan hover:bg-cyan-900/20 transition-all"
                            data-tooltip="Load"
                          >
                            <Download size={12} />
                          </button>
                          <button
                            onClick={() => startRename(session)}
                            aria-label="Rename session"
                            className="p-1.5 rounded-lg text-muted-slate hover:text-solar-gold hover:bg-yellow-900/20 transition-all"
                            data-tooltip="Rename"
                          >
                            <Pencil size={12} />
                          </button>
                          <button
                            onClick={() => onDeleteSession(session.id)}
                            aria-label="Delete session"
                            className="p-1.5 rounded-lg text-muted-slate hover:text-red-400 hover:bg-red-900/20 transition-all"
                            data-tooltip="Delete"
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </motion.div>
        </>
      )}
    </AnimatePresence>
  )
}
