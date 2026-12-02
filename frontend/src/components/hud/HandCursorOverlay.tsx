import { useEffect, useRef } from 'react'
import { liveRefs, useHandWallStore } from '@/store/useHandWallStore'
import { toScreenPx } from '@/vision/coordinateMapper'

const DEFAULT_DWELL_MS = 380
const KEYBOARD_FINGER_DWELL_MS = 300
const CLICK_COOLDOWN_MS = 480
const KEYBOARD_DIFF_KEY_COOLDOWN_MS = 180
const KEYBOARD_SAME_KEY_COOLDOWN_MS = 650
const HOLD_REPEAT_INTERVAL_MS = 180
const HIT_PAD_PX = 10
const RING_RADIUS = 18
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS

const INTERACTIVE_SELECTOR =
  'button:not(:disabled), [role="button"]:not([aria-disabled="true"]), input[type="range"], [data-hand-clickable="true"]'

function findTargetAtPoint(x: number, y: number): HTMLElement | null {
  const probeOffsets: ReadonlyArray<[number, number]> = [
    [0, 0],
    [HIT_PAD_PX, 0],
    [-HIT_PAD_PX, 0],
    [0, HIT_PAD_PX],
    [0, -HIT_PAD_PX],
    [7, 7],
    [-7, 7],
    [7, -7],
    [-7, -7],
  ]

  for (const [dx, dy] of probeOffsets) {
    const els = document.elementsFromPoint(x + dx, y + dy)
    for (const raw of els) {
      if (!(raw instanceof HTMLElement)) continue
      const candidate = raw.closest(INTERACTIVE_SELECTOR)
      if (candidate instanceof HTMLElement) {
        if ((candidate as HTMLButtonElement).disabled) continue
        return candidate
      }
    }
  }
  return null
}

function scrubRangeSlider(slider: HTMLInputElement, clientX: number) {
  const rect = slider.getBoundingClientRect()
  if (rect.width <= 0) return

  const min = parseFloat(slider.min || '0')
  const max = parseFloat(slider.max || '100')
  const step = parseFloat(slider.step || '0.01')
  const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width))
  let nextVal = min + ratio * (max - min)
  if (step > 0) {
    nextVal = Math.round((nextVal - min) / step) * step + min
  }
  nextVal = Math.max(min, Math.min(max, Number(nextVal.toFixed(5))))

  if (Math.abs(parseFloat(slider.value) - nextVal) < 1e-6) return

  const nativeSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  if (nativeSetter) {
    nativeSetter.call(slider, String(nextVal))
  } else {
    slider.value = String(nextVal)
  }
  slider.dispatchEvent(new Event('input', { bubbles: true }))
  slider.dispatchEvent(new Event('change', { bubbles: true }))
}

export function HandCursorOverlay() {
  const cursorRef = useRef<HTMLDivElement | null>(null)
  const outerRingRef = useRef<SVGCircleElement | null>(null)
  const ringCircleRef = useRef<SVGCircleElement | null>(null)
  const centerDotRef = useRef<SVGCircleElement | null>(null)
  const rippleRef = useRef<HTMLDivElement | null>(null)
  const labelRef = useRef<HTMLSpanElement | null>(null)

  useEffect(() => {
    let rafId = 0
    let hoveredEl: HTMLElement | null = null
    let dwellTarget: HTMLElement | null = null
    let dwellStartMs: number | null = null
    let lastClickedEl: HTMLElement | null = null
    let holdingRepeats = false
    let nextRepeatMs = 0
    let cooldownUntilMs = 0
    let rippleUntilMs = 0

    const clearHover = () => {
      if (hoveredEl) {
        hoveredEl.removeAttribute('data-hand-hover')
        hoveredEl = null
      }
      dwellTarget = null
      dwellStartMs = null
      holdingRepeats = false
      nextRepeatMs = 0
    }

    const tick = (nowMs: number) => {
      rafId = requestAnimationFrame(tick)
      const st = useHandWallStore.getState()
      const cursorNode = cursorRef.current
      if (!cursorNode) return

      const pinchPointerActive =
        !st.mouseMode &&
        liveRefs.gestureState === 'CURSOR_PINCH' &&
        liveRefs.pinchCursorMirrored !== null

      // When Holographic Air Keyboard is open, pointing your 1 index finger (#8) drives the glowing pointer directly
      const fingerPointActive =
        !st.mouseMode &&
        st.keyboardOpen &&
        liveRefs.handDetected &&
        liveRefs.tipMirrored !== null &&
        (liveRefs.gestureState === 'DRAWING_SINGLE_FINGER' || Boolean(liveRefs.fingerStates[1]))

      const isSingleFingerTypeMode = !pinchPointerActive && fingerPointActive
      const activeNormalized = pinchPointerActive
        ? liveRefs.pinchCursorMirrored
        : isSingleFingerTypeMode
          ? liveRefs.tipMirrored
          : null

      if (!activeNormalized) {
        cursorNode.style.opacity = '0'
        clearHover()
        if (ringCircleRef.current) {
          ringCircleRef.current.style.strokeDashoffset = String(RING_CIRCUMFERENCE)
        }
        return
      }

      if (centerDotRef.current && outerRingRef.current) {
        if (isSingleFingerTypeMode) {
          centerDotRef.current.setAttribute('fill', '#00F0FF')
          centerDotRef.current.style.filter = 'drop-shadow(0 0 10px #00F0FF)'
          outerRingRef.current.setAttribute('stroke', 'rgba(0, 240, 255, 0.55)')
        } else {
          centerDotRef.current.setAttribute('fill', '#FFB800')
          centerDotRef.current.style.filter = 'drop-shadow(0 0 8px #FFB800)'
          outerRingRef.current.setAttribute('stroke', 'rgba(255, 184, 0, 0.42)')
        }
      }

      const vw = window.innerWidth
      const vh = window.innerHeight
      const { x, y } = toScreenPx(
        activeNormalized.x,
        activeNormalized.y,
        liveRefs.videoRect,
        { expandEdgeForCursor: true, viewportW: vw, viewportH: vh }
      )

      cursorNode.style.opacity = '1'
      cursorNode.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`

      const hit = findTargetAtPoint(x, y)
      if (hit !== hoveredEl) {
        if (hoveredEl) hoveredEl.removeAttribute('data-hand-hover')
        hoveredEl = hit
        if (hoveredEl) hoveredEl.setAttribute('data-hand-hover', 'true')
        dwellTarget = hit
        dwellStartMs = hit ? nowMs : null
        holdingRepeats = false
        nextRepeatMs = 0
        // Switching to a different key in Air Typing clears same-key repeat lock immediately
        if (isSingleFingerTypeMode && hit && hit !== lastClickedEl) {
          cooldownUntilMs = Math.min(cooldownUntilMs, nowMs + 80)
        }
      }

      let progress = 0
      const isSlider = hit instanceof HTMLInputElement && hit.type === 'range'
      const isHoldRepeat = hit?.getAttribute('data-hand-hold') === 'true'
      const customDwell = Number(hit?.getAttribute('data-hand-dwell') || 0)
      const dwellDuration =
        customDwell > 0
          ? customDwell
          : isSingleFingerTypeMode
            ? KEYBOARD_FINGER_DWELL_MS
            : DEFAULT_DWELL_MS

      if (hit && isSlider) {
        scrubRangeSlider(hit, x)
        dwellStartMs = null
        if (labelRef.current) labelRef.current.textContent = 'SLIDE'
      } else if (hit && isHoldRepeat && holdingRepeats) {
        progress = 1
        if (labelRef.current) labelRef.current.textContent = st.keyboardOpen ? 'HOLD' : 'ZOOM'
        if (nowMs >= nextRepeatMs) {
          hit.click()
          nextRepeatMs = nowMs + HOLD_REPEAT_INTERVAL_MS
          rippleUntilMs = nowMs + 220
        }
      } else if (hit && nowMs >= cooldownUntilMs) {
        if (dwellTarget !== hit || dwellStartMs === null) {
          dwellTarget = hit
          dwellStartMs = nowMs
        }
        progress = Math.min(1, Math.max(0, (nowMs - dwellStartMs) / dwellDuration))
        if (labelRef.current) {
          labelRef.current.textContent = isSingleFingerTypeMode
            ? 'TYPE'
            : isHoldRepeat
              ? 'HOLD'
              : 'PINCH'
        }

        if (progress >= 1) {
          const sameKey = hit === lastClickedEl
          hit.click()
          lastClickedEl = hit
          rippleUntilMs = nowMs + 280
          if (isHoldRepeat) {
            holdingRepeats = true
            nextRepeatMs = nowMs + HOLD_REPEAT_INTERVAL_MS
          } else {
            cooldownUntilMs =
              nowMs +
              (isSingleFingerTypeMode
                ? sameKey
                  ? KEYBOARD_SAME_KEY_COOLDOWN_MS
                  : KEYBOARD_DIFF_KEY_COOLDOWN_MS
                : CLICK_COOLDOWN_MS)
            dwellStartMs = null
            progress = 0
          }
        }
      } else {
        if (labelRef.current) {
          labelRef.current.textContent = isSingleFingerTypeMode ? 'POINT' : ''
        }
      }

      if (ringCircleRef.current) {
        ringCircleRef.current.style.strokeDashoffset = String(
          RING_CIRCUMFERENCE * (1 - progress)
        )
      }

      if (rippleRef.current) {
        if (nowMs < rippleUntilMs) {
          const t = 1 - (rippleUntilMs - nowMs) / 280
          rippleRef.current.style.opacity = String(Math.max(0, 1 - t))
          rippleRef.current.style.transform = `translate(-50%, -50%) scale(${(1 + t * 1.1).toFixed(2)})`
        } else {
          rippleRef.current.style.opacity = '0'
        }
      }
    }

    rafId = requestAnimationFrame(tick)
    return () => {
      cancelAnimationFrame(rafId)
      clearHover()
    }
  }, [])

  return (
    <div
      className="fixed inset-0 z-[70] pointer-events-none overflow-hidden"
      aria-hidden="true"
    >
      <div
        ref={cursorRef}
        className="fixed top-0 left-0 pointer-events-none"
        style={{
          opacity: 0,
          transition: 'opacity 90ms ease',
          willChange: 'transform',
        }}
      >
        <div
          ref={rippleRef}
          className="absolute top-0 left-0 w-11 h-11 rounded-full border-2 border-neon-cyan"
          style={{
            opacity: 0,
            transform: 'translate(-50%, -50%) scale(1)',
            boxShadow: '0 0 16px rgba(0, 240, 255, 0.8)',
          }}
        />

        <svg
          width="46"
          height="46"
          viewBox="0 0 46 46"
          className="-translate-x-1/2 -translate-y-1/2 overflow-visible"
        >
          <circle
            ref={outerRingRef}
            cx="23"
            cy="23"
            r={RING_RADIUS}
            fill="rgba(5, 7, 14, 0.24)"
            stroke="rgba(255, 184, 0, 0.42)"
            strokeWidth="2.5"
          />
          <circle
            ref={ringCircleRef}
            cx="23"
            cy="23"
            r={RING_RADIUS}
            fill="none"
            stroke="#00F0FF"
            strokeWidth="3.5"
            strokeLinecap="round"
            strokeDasharray={RING_CIRCUMFERENCE}
            strokeDashoffset={RING_CIRCUMFERENCE}
            transform="rotate(-90 23 23)"
            style={{ filter: 'drop-shadow(0 0 6px #00F0FF)' }}
          />
          <circle
            ref={centerDotRef}
            cx="23"
            cy="23"
            r="5"
            fill="#FFB800"
            stroke="#FFFFFF"
            strokeWidth="1.5"
            style={{ filter: 'drop-shadow(0 0 8px #FFB800)' }}
          />
        </svg>

        <span
          ref={labelRef}
          className="block -translate-x-1/2 mt-0.5 text-center font-mono text-[9px] font-bold tracking-wider text-neon-cyan drop-shadow"
        />
      </div>
    </div>
  )
}
