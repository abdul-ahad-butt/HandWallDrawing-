import { useState, useRef } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { Check, Delete, CornerDownLeft, X, Eraser, ArrowUp } from 'lucide-react'
import { useHandWallStore, liveRefs } from '@/store/useHandWallStore'
import { screenPxToCanonicalNormalized } from '@/vision/coordinateMapper'
import { normalizedViewportToARWorld } from '@/utils/arProjection'

const ROW_NUMBERS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0']
const ROW_TOP = ['q', 'w', 'e', 'r', 't', 'y', 'u', 'i', 'o', 'p']
const ROW_MID = ['a', 's', 'd', 'f', 'g', 'h', 'j', 'k', 'l']
const ROW_BOT = ['z', 'x', 'c', 'v', 'b', 'n', 'm', '.', '?', '!']

let sharedAudioCtx: AudioContext | null = null

function playKeyTick() {
  try {
    const AudioCtor =
      window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
    if (!AudioCtor) return
    if (!sharedAudioCtx) {
      sharedAudioCtx = new AudioCtor()
    }
    if (sharedAudioCtx.state === 'suspended') {
      void sharedAudioCtx.resume()
    }
    const osc = sharedAudioCtx.createOscillator()
    const gain = sharedAudioCtx.createGain()
    osc.type = 'sine'
    osc.frequency.setValueAtTime(740, sharedAudioCtx.currentTime)
    osc.frequency.exponentialRampToValueAtTime(1120, sharedAudioCtx.currentTime + 0.035)
    gain.gain.setValueAtTime(0.055, sharedAudioCtx.currentTime)
    gain.gain.exponentialRampToValueAtTime(0.001, sharedAudioCtx.currentTime + 0.045)
    osc.connect(gain)
    gain.connect(sharedAudioCtx.destination)
    osc.start()
    osc.stop(sharedAudioCtx.currentTime + 0.05)
  } catch {
    // Web Audio unavailable or blocked
  }
}

export function AirKeyboardOverlay() {
  const keyboardOpen = useHandWallStore((s) => s.keyboardOpen)
  const setKeyboardOpen = useHandWallStore((s) => s.setKeyboardOpen)
  const typedBuffer = useHandWallStore((s) => s.typedBuffer)
  const appendTypedChar = useHandWallStore((s) => s.appendTypedChar)
  const backspaceTypedChar = useHandWallStore((s) => s.backspaceTypedChar)
  const clearTypedBuffer = useHandWallStore((s) => s.clearTypedBuffer)
  const addTextStamp = useHandWallStore((s) => s.addTextStamp)
  const textStamps = useHandWallStore((s) => s.textStamps)
  const activeColor = useHandWallStore((s) => s.activeColor)
  const arZoom = useHandWallStore((s) => s.arZoom)
  const brushSize = useHandWallStore((s) => s.brushSize)
  const showToast = useHandWallStore((s) => s.showToast)

  const [shiftOn, setShiftOn] = useState(true)
  const [flashKey, setFlashKey] = useState<string | null>(null)
  const flashTimer = useRef<number | null>(null)

  const previewColor = activeColor === 'aurora' ? '#00F0FF' : activeColor

  const triggerFlash = (k: string) => {
    setFlashKey(k)
    if (flashTimer.current) window.clearTimeout(flashTimer.current)
    flashTimer.current = window.setTimeout(() => setFlashKey(null), 160)
  }

  const pressKey = (rawChar: string) => {
    playKeyTick()
    triggerFlash(rawChar)
    const ch = shiftOn && /^[a-z]$/.test(rawChar) ? rawChar.toUpperCase() : rawChar
    appendTypedChar(ch)
  }

  const handleStamp = () => {
    const clean = typedBuffer.trim()
    if (!clean) return
    playKeyTick()

    const vw = Math.max(1, window.innerWidth)
    const vh = Math.max(1, window.innerHeight)

    // Place cleanly in upper-middle open canvas (or near current cursor if safely above keyboard)
    const cascade = (textStamps.length % 4) * 0.045
    const defaultPxX = vw * 0.5
    const defaultPxY = vh * (0.28 + cascade)

    const { nx, ny } = screenPxToCanonicalNormalized(defaultPxX, defaultPxY, arZoom, vw, vh)
    const worldPos = normalizedViewportToARWorld(nx, ny, 0, vw, vh)

    const stampId = `stamp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
    addTextStamp({
      id: stampId,
      text: clean,
      color: activeColor,
      x: worldPos.x,
      y: worldPos.y,
      z: liveRefs.cursor3d.z || 0,
      nx,
      ny,
      fontSize: Math.max(0.24, Math.min(0.55, brushSize * 14)),
      createdAt: Date.now(),
    })

    clearTypedBuffer()
    setKeyboardOpen(false)
    showToast('Placed neon text in space')
  }

  const keyClass = (id: string, extra = '') =>
    `min-h-[40px] sm:min-h-[42px] px-2 sm:px-3 rounded-xl font-mono text-xs sm:text-sm font-semibold border transition-all select-none flex items-center justify-center ${
      flashKey === id
        ? 'bg-cyan-500/40 border-neon-cyan text-white scale-95 shadow-[0_0_16px_rgba(0,240,255,0.65)]'
        : 'bg-white/[0.06] border-white/15 text-primary-text hover:bg-white/[0.12] hover:border-neon-cyan/45'
    } ${extra}`

  return (
    <AnimatePresence>
      {keyboardOpen && (
        <motion.div
          className="fixed bottom-24 sm:bottom-28 inset-x-0 z-[55] flex justify-center px-2 pointer-events-none"
          initial={{ opacity: 0, y: 24, scale: 0.96 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 24, scale: 0.96 }}
          transition={{ type: 'spring', stiffness: 360, damping: 30 }}
        >
          <div
            className="pointer-events-auto glass-panel w-[min(96vw,680px)] p-2.5 sm:p-3.5 flex flex-col gap-2 border border-neon-cyan/25 shadow-[0_16px_48px_rgba(0,0,0,0.65)]"
            role="dialog"
            aria-label="Holographic Air Keyboard"
          >
            {/* Live Neon Text Preview Bar */}
            <div className="flex items-center gap-2 px-3 py-2 rounded-xl bg-black/50 border border-white/10">
              <div className="flex-1 min-w-0 font-display text-sm sm:text-base font-semibold tracking-wide truncate">
                {typedBuffer ? (
                  <span
                    style={{
                      color: previewColor,
                      textShadow: `0 0 12px ${previewColor}`,
                    }}
                  >
                    {typedBuffer}
                  </span>
                ) : (
                  <span className="text-muted-slate/70 text-xs sm:text-sm font-normal">
                    Pinch keys in mid-air to type glowing neon text...
                  </span>
                )}
                <span className="inline-block w-0.5 h-4 ml-0.5 bg-neon-cyan animate-pulse align-middle" />
              </div>

              <button
                type="button"
                data-hand-clickable="true"
                data-hand-dwell="320"
                onClick={() => {
                  playKeyTick()
                  clearTypedBuffer()
                }}
                disabled={!typedBuffer}
                aria-label="Clear typed text"
                className="p-2 rounded-lg text-muted-slate hover:text-amber-300 hover:bg-white/10 disabled:opacity-30 transition-colors"
                title="Clear Text"
              >
                <Eraser size={15} />
              </button>
              <button
                type="button"
                data-hand-clickable="true"
                data-hand-dwell="320"
                onClick={handleStamp}
                disabled={!typedBuffer.trim()}
                aria-label="Place Text in Space"
                className="px-2.5 py-1.5 rounded-lg bg-cyan-500/20 border border-neon-cyan/40 text-neon-cyan text-xs font-semibold hover:bg-cyan-500/35 disabled:opacity-30 flex items-center gap-1 transition-all"
              >
                <Check size={14} /> Place Text
              </button>
              <button
                type="button"
                data-hand-clickable="true"
                data-hand-dwell="320"
                onClick={() => setKeyboardOpen(false)}
                aria-label="Close Air Keyboard"
                className="p-2 rounded-lg text-muted-slate hover:text-red-300 hover:bg-white/10 transition-colors"
              >
                <X size={15} />
              </button>
            </div>

            {/* Row 1: Numbers + Hold Backspace */}
            <div className="grid grid-cols-11 gap-1 sm:gap-1.5">
              {ROW_NUMBERS.map((n) => (
                <button
                  type="button"
                  key={n}
                  data-hand-clickable="true"
                  data-hand-dwell="320"
                  onClick={() => pressKey(n)}
                  className={keyClass(n)}
                >
                  {n}
                </button>
              ))}
              <button
                type="button"
                data-hand-clickable="true"
                data-hand-hold="true"
                data-hand-dwell="320"
                onClick={() => {
                  playKeyTick()
                  triggerFlash('BACK')
                  backspaceTypedChar()
                }}
                aria-label="Backspace"
                className={keyClass('BACK', 'text-amber-300 border-amber-400/25')}
              >
                <Delete size={15} />
              </button>
            </div>

            {/* Row 2: Q - P */}
            <div className="grid grid-cols-10 gap-1 sm:gap-1.5">
              {ROW_TOP.map((c) => {
                const lbl = shiftOn ? c.toUpperCase() : c
                return (
                  <button
                    type="button"
                    key={c}
                    data-hand-clickable="true"
                    data-hand-dwell="320"
                    onClick={() => pressKey(c)}
                    className={keyClass(c)}
                  >
                    {lbl}
                  </button>
                )
              })}
            </div>

            {/* Row 3: A - L */}
            <div className="grid grid-cols-9 gap-1 sm:gap-1.5 px-3 sm:px-6">
              {ROW_MID.map((c) => {
                const lbl = shiftOn ? c.toUpperCase() : c
                return (
                  <button
                    type="button"
                    key={c}
                    data-hand-clickable="true"
                    data-hand-dwell="320"
                    onClick={() => pressKey(c)}
                    className={keyClass(c)}
                  >
                    {lbl}
                  </button>
                )
              })}
            </div>

            {/* Row 4: Shift + Z..M + Punctuation */}
            <div className="grid grid-cols-11 gap-1 sm:gap-1.5">
              <button
                type="button"
                data-hand-clickable="true"
                data-hand-dwell="320"
                onClick={() => {
                  playKeyTick()
                  setShiftOn((v) => !v)
                }}
                aria-label="Toggle Shift Case"
                aria-pressed={shiftOn}
                className={`min-h-[40px] sm:min-h-[42px] rounded-xl border flex items-center justify-center transition-all ${
                  shiftOn
                    ? 'bg-cyan-500/25 border-neon-cyan text-neon-cyan'
                    : 'bg-white/[0.06] border-white/15 text-muted-slate'
                }`}
              >
                <ArrowUp size={15} />
              </button>
              {ROW_BOT.map((c) => {
                const lbl = shiftOn && /^[a-z]$/.test(c) ? c.toUpperCase() : c
                return (
                  <button
                    type="button"
                    key={c}
                    data-hand-clickable="true"
                    data-hand-dwell="320"
                    onClick={() => pressKey(c)}
                    className={keyClass(c)}
                  >
                    {lbl}
                  </button>
                )
              })}
            </div>

            {/* Row 5: Space + New Line + Stamp to Canvas */}
            <div className="grid grid-cols-12 gap-1.5">
              <button
                type="button"
                data-hand-clickable="true"
                data-hand-dwell="320"
                onClick={() => {
                  playKeyTick()
                  triggerFlash('SPACE')
                  appendTypedChar(' ')
                }}
                className={`col-span-6 ${keyClass('SPACE')}`}
              >
                SPACE
              </button>
              <button
                type="button"
                data-hand-clickable="true"
                data-hand-dwell="320"
                onClick={() => {
                  playKeyTick()
                  triggerFlash('NL')
                  appendTypedChar('\n')
                }}
                className={`col-span-3 ${keyClass('NL', 'gap-1 text-xs')}`}
              >
                <CornerDownLeft size={14} /> Line
              </button>
              <button
                type="button"
                data-hand-clickable="true"
                data-hand-dwell="320"
                onClick={handleStamp}
                disabled={!typedBuffer.trim()}
                className="col-span-3 min-h-[40px] sm:min-h-[42px] rounded-xl font-sans text-xs font-semibold bg-emerald-500/20 border border-matrix-emerald/45 text-matrix-emerald hover:bg-emerald-500/35 disabled:opacity-35 flex items-center justify-center gap-1 transition-all"
              >
                <Check size={14} /> Stamp
              </button>
            </div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}
