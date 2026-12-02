import React, { useEffect, useRef } from 'react'
import { liveRefs, useHandWallStore } from '@/store/useHandWallStore'
import {
  normalizedViewportToARWorld,
  worldToNormalizedViewport,
} from '@/utils/arProjection'
import {
  getRenderedVideoRect,
  screenPxToCanonicalNormalized,
  toScreenPx,
} from '@/vision/coordinateMapper'
import { chaikinSmoothPoints } from '@/vision/oneEuroFilter'
import type { StrokeKind, StrokePoint, TextStamp } from '@/types/handwall'
import type { ArGlowMode } from '@/lib/deviceProfiler'

interface ARNeonCanvasProps {
  arCanvasRef?: React.MutableRefObject<HTMLCanvasElement | null>
  videoRef?: React.RefObject<HTMLVideoElement | null>
}

interface ActivePoint2D {
  nx: number
  ny: number
  z: number
  v: number // 0 (slow/thick) -> 1 (fast/thin)
}

const HAND_CONNECTIONS: ReadonlyArray<[number, number]> = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [0, 9], [9, 10], [10, 11], [11, 12],
  [0, 13], [13, 14], [14, 15], [15, 16],
  [0, 17], [17, 18], [18, 19], [19, 20],
  [5, 9], [9, 13], [13, 17],
]
const TIP_SET = new Set([4, 8, 12, 16, 20])
const AR_VISIBLE_HEIGHT = 2 * Math.tan((45 * Math.PI) / 360) * 5
const MAX_HAND_JUMP_NORM = 0.18

function brushWorldToPx(brushSize: number, viewportH: number): number {
  return Math.max(2.5, ((brushSize * 2) / AR_VISIBLE_HEIGHT) * viewportH)
}

function resolveColorStyle(
  ctx: CanvasRenderingContext2D,
  color: string,
  pts: ReadonlyArray<{ px: number; py: number }>
): { strokeStyle: string | CanvasGradient; glowColor: string } {
  const isAurora = color === 'aurora'
  const glowColor = isAurora ? '#8B5CF6' : color
  if (isAurora && pts.length >= 2) {
    const first = pts[0]
    const last = pts[pts.length - 1]
    const grad = ctx.createLinearGradient(first.px, first.py, last.px, last.py)
    grad.addColorStop(0, '#00F0FF')
    grad.addColorStop(0.5, '#8B5CF6')
    grad.addColorStop(1, '#FF2E93')
    return { strokeStyle: grad, glowColor }
  }
  return { strokeStyle: isAurora ? '#00F0FF' : color, glowColor }
}

function traceQuadraticMidpoints(
  ctx: CanvasRenderingContext2D,
  pts: ReadonlyArray<{ px: number; py: number }>,
  offsetX = 0,
  offsetY = 0
) {
  if (pts.length === 0) return
  ctx.beginPath()
  if (pts.length === 1) {
    ctx.moveTo(pts[0].px + offsetX, pts[0].py + offsetY)
    ctx.lineTo(pts[0].px + offsetX + 0.01, pts[0].py + offsetY + 0.01)
    return
  }
  ctx.moveTo(pts[0].px + offsetX, pts[0].py + offsetY)
  if (pts.length === 2) {
    ctx.lineTo(pts[1].px + offsetX, pts[1].py + offsetY)
    return
  }
  for (let i = 1; i < pts.length - 1; i++) {
    const midX = (pts[i].px + pts[i + 1].px) * 0.5 + offsetX
    const midY = (pts[i].py + pts[i + 1].py) * 0.5 + offsetY
    ctx.quadraticCurveTo(pts[i].px + offsetX, pts[i].py + offsetY, midX, midY)
  }
  const last = pts[pts.length - 1]
  ctx.lineTo(last.px + offsetX, last.py + offsetY)
}

function drawThreePassNeonStroke(
  ctx: CanvasRenderingContext2D,
  pts: ReadonlyArray<{ px: number; py: number }>,
  color: string,
  brushPx: number,
  bloomIntensity: number,
  glowMode: ArGlowMode
) {
  if (pts.length === 0) return
  const { strokeStyle, glowColor } = resolveColorStyle(ctx, color, pts)
  const blurScale = glowMode === 'fast' ? 0 : glowMode === 'medium' ? 0.55 : 1.0

  ctx.save()
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'

  // Pass 1: Outer Neon Halo (blur-free translucent wide pass on 'fast'/low tier)
  traceQuadraticMidpoints(ctx, pts)
  ctx.strokeStyle = strokeStyle
  ctx.lineWidth = brushPx * (glowMode === 'fast' ? 2.45 : 2.2)
  ctx.globalAlpha = glowMode === 'fast' ? 0.24 : 0.28
  ctx.shadowColor = glowColor
  ctx.shadowBlur = blurScale > 0 ? Math.max(0, 18 * bloomIntensity * blurScale) : 0
  ctx.stroke()

  // Pass 2: Vibrant Neon Body
  traceQuadraticMidpoints(ctx, pts)
  ctx.strokeStyle = strokeStyle
  ctx.lineWidth = brushPx
  ctx.globalAlpha = 0.95
  ctx.shadowColor = glowColor
  ctx.shadowBlur = blurScale > 0 ? Math.max(0, 8 * bloomIntensity * blurScale) : 0
  ctx.stroke()

  // Pass 3: Luminous White Core
  traceQuadraticMidpoints(ctx, pts)
  ctx.strokeStyle = '#FFFFFF'
  ctx.lineWidth = Math.max(1.2, brushPx * 0.35)
  ctx.globalAlpha = 0.85
  ctx.shadowBlur = 0
  ctx.stroke()

  ctx.restore()
}

function drawSketchStroke(
  ctx: CanvasRenderingContext2D,
  pts: ReadonlyArray<{ px: number; py: number; v?: number }>,
  color: string,
  brushPx: number,
  bloomIntensity: number,
  glowMode: ArGlowMode
) {
  if (pts.length === 0) return
  const { strokeStyle, glowColor } = resolveColorStyle(ctx, color, pts)
  const blurScale = glowMode === 'fast' ? 0 : glowMode === 'medium' ? 0.5 : 1.0

  ctx.save()
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'

  if (pts.length < 3) {
    traceQuadraticMidpoints(ctx, pts)
    ctx.strokeStyle = strokeStyle
    ctx.lineWidth = Math.max(1.4, brushPx * 0.72)
    ctx.globalAlpha = 0.85
    ctx.stroke()
    ctx.restore()
    return
  }

  // Velocity-sensitive primary expressive stroke segments
  ctx.shadowColor = glowColor
  ctx.shadowBlur = blurScale > 0 ? Math.max(0, 3.5 * bloomIntensity * blurScale) : 0
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]
    const b = pts[i]
    const vel = b.v ?? 0.45
    // Fast strokes -> thin delicate (0.55x); slow deliberate -> rich (1.20x)
    const weight = 1.2 - vel * 0.65
    ctx.beginPath()
    ctx.moveTo(a.px, a.py)
    ctx.lineTo(b.px, b.py)
    ctx.strokeStyle = strokeStyle
    ctx.lineWidth = Math.max(1.1, brushPx * weight)
    ctx.globalAlpha = 0.95 - vel * 0.25
    ctx.stroke()
  }

  // Subtle dual-strand organic sketch texture line
  traceQuadraticMidpoints(ctx, pts, 1.5, -1.2)
  ctx.strokeStyle = strokeStyle
  ctx.lineWidth = Math.max(1.0, brushPx * 0.42)
  ctx.globalAlpha = 0.28
  ctx.shadowBlur = 0
  ctx.stroke()

  ctx.restore()
}

function drawColorAirbrushStroke(
  ctx: CanvasRenderingContext2D,
  pts: ReadonlyArray<{ px: number; py: number }>,
  color: string,
  brushPx: number,
  bloomIntensity: number,
  glowMode: ArGlowMode
) {
  if (pts.length === 0) return
  const { strokeStyle, glowColor } = resolveColorStyle(ctx, color, pts)
  const blurScale = glowMode === 'fast' ? 0 : glowMode === 'medium' ? 0.55 : 1.0

  ctx.save()
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'

  // Soft wide feathered airbrush marker layer (overlapping builds rich pigment)
  traceQuadraticMidpoints(ctx, pts)
  ctx.strokeStyle = strokeStyle
  ctx.lineWidth = brushPx * 2.6
  ctx.globalAlpha = glowMode === 'fast' ? 0.28 : 0.32
  ctx.shadowColor = glowColor
  ctx.shadowBlur =
    blurScale > 0 ? Math.max(10, brushPx * 2.2 * Math.max(0.8, bloomIntensity * 0.85) * blurScale) : 0
  ctx.stroke()

  // Soft translucent marker pigment core
  traceQuadraticMidpoints(ctx, pts)
  ctx.strokeStyle = strokeStyle
  ctx.lineWidth = brushPx * 1.45
  ctx.globalAlpha = 0.2
  ctx.shadowBlur = 0
  ctx.stroke()

  ctx.restore()
}

function drawNeonTextStamp(
  ctx: CanvasRenderingContext2D,
  stamp: TextStamp,
  viewW: number,
  viewH: number,
  bloomIntensity: number,
  glowMode: ArGlowMode
) {
  const px = stamp.nx * viewW
  const py = stamp.ny * viewH
  const fontPx = Math.max(22, Math.min(72, (stamp.fontSize / AR_VISIBLE_HEIGHT) * viewH * 0.95))
  const lines = stamp.text.split('\n')
  const lineH = fontPx * 1.2
  const startY = py - ((lines.length - 1) * lineH) * 0.5

  const colorHex = stamp.color === 'aurora' ? '#00F0FF' : stamp.color
  const blurScale = glowMode === 'fast' ? 0 : glowMode === 'medium' ? 0.55 : 1.0

  ctx.save()
  ctx.font = `700 ${Math.round(fontPx)}px "Space Grotesk", "Plus Jakarta Sans", sans-serif`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'

  lines.forEach((line, idx) => {
    const y = startY + idx * lineH
    let fill: string | CanvasGradient = colorHex
    if (stamp.color === 'aurora') {
      const grad = ctx.createLinearGradient(px - 140, y, px + 140, y)
      grad.addColorStop(0, '#00F0FF')
      grad.addColorStop(0.5, '#8B5CF6')
      grad.addColorStop(1, '#FF2E93')
      fill = grad
    }

    if (glowMode === 'fast') {
      ctx.strokeStyle = colorHex
      ctx.lineWidth = Math.max(2, fontPx * 0.08)
      ctx.globalAlpha = 0.45
      ctx.strokeText(line, px, y)
    }

    // Outer neon bloom pass
    ctx.fillStyle = fill
    ctx.shadowColor = colorHex
    ctx.shadowBlur = blurScale > 0 ? Math.max(6, 18 * bloomIntensity * blurScale) : 0
    ctx.globalAlpha = 0.96
    ctx.fillText(line, px, y)

    // Crisp bright center highlight
    ctx.shadowBlur = 0
    ctx.fillStyle = '#FFFFFF'
    ctx.globalAlpha = 0.52
    ctx.fillText(line, px, y)
  })

  ctx.restore()
}

export function ARNeonCanvas({ arCanvasRef, videoRef }: ARNeonCanvasProps) {
  const keyboardOpen = useHandWallStore((s) => s.keyboardOpen)
  const localCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const activePtsRef = useRef<ActivePoint2D[]>([])
  const activeStrokeKindRef = useRef<StrokeKind>('neon')
  const wasDrawingRef = useRef(false)
  const lastSampleTsRef = useRef<number>(0)
  const lastSamplePxRef = useRef<{ x: number; y: number } | null>(null)
  const smoothVelRef = useRef(0.35)
  const strokeSeqRef = useRef(0)

  const pointerDownRef = useRef(false)
  const isPointerDrawingRef = useRef(false)
  const activePointerIdRef = useRef<number | null>(null)
  const activeTouchPointersRef = useRef<Map<number, { x: number; y: number }>>(new Map())
  const pointerInsideRef = useRef(false)
  const pointerNormRef = useRef<{ nx: number; ny: number }>({ nx: 0.5, ny: 0.5 })
  const touchPinchDistRef = useRef<number | null>(null)

  const bindCanvasRef = (el: HTMLCanvasElement | null) => {
    localCanvasRef.current = el
    if (arCanvasRef) arCanvasRef.current = el
  }

  useEffect(() => {
    const canvas = localCanvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    let viewW = window.innerWidth
    let viewH = window.innerHeight
    let currentMaxDpr = useHandWallStore.getState().deviceProfile.arMaxDpr
    let dpr = Math.min(window.devicePixelRatio || 1, currentMaxDpr)

    const resize = () => {
      currentMaxDpr = useHandWallStore.getState().deviceProfile.arMaxDpr
      viewW = Math.max(1, window.innerWidth)
      viewH = Math.max(1, window.innerHeight)
      dpr = Math.min(window.devicePixelRatio || 1, currentMaxDpr)
      canvas.width = Math.round(viewW * dpr)
      canvas.height = Math.round(viewH * dpr)
      canvas.style.width = `${viewW}px`
      canvas.style.height = `${viewH}px`
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    }
    resize()
    window.addEventListener('resize', resize)

    const commitStroke = () => {
      const pts = activePtsRef.current
      const kind = activeStrokeKindRef.current
      activePtsRef.current = []
      wasDrawingRef.current = false
      lastSamplePxRef.current = null
      if (pts.length === 0) return

      const st = useHandWallStore.getState()
      const base = pts.length === 1 ? [pts[0], { ...pts[0], nx: pts[0].nx + 0.0008 }] : pts
      const smoothed2d = kind === 'sketch' ? chaikinSmoothPoints(base, 1) : chaikinSmoothPoints(base, 2)
      const worldPts: StrokePoint[] = smoothed2d.map((p) => {
        const w = normalizedViewportToARWorld(p.nx, p.ny, p.z, viewW, viewH)
        return { x: w.x, y: w.y, z: w.z, nx: p.nx, ny: p.ny, v: p.v }
      })

      st.pushStroke({
        id: `stroke-${Date.now()}-${++strokeSeqRef.current}`,
        color: st.activeColor,
        points: worldPts,
        brushSize: st.brushSize,
        strokeKind: kind,
        createdAt: Date.now(),
      })
    }

    let rafId = 0
    const renderLoop = (nowMs: number) => {
      rafId = requestAnimationFrame(renderLoop)
      const st = useHandWallStore.getState()
      const glowMode = st.deviceProfile.arGlowMode

      if (st.deviceProfile.arMaxDpr !== currentMaxDpr) {
        resize()
      }

      const vRect = getRenderedVideoRect(
        videoRef?.current ?? null,
        st.arZoom,
        viewW,
        viewH
      )
      liveRefs.videoRect = vRect

      if (liveRefs.cancelActiveStroke) {
        liveRefs.cancelActiveStroke = false
        activePtsRef.current = []
        wasDrawingRef.current = false
        lastSamplePxRef.current = null
      }
      if (liveRefs.breakActiveStroke) {
        liveRefs.breakActiveStroke = false
        if (wasDrawingRef.current && !isPointerDrawingRef.current) {
          commitStroke()
        }
      }

      const activeToolKind: StrokeKind =
        st.toolMode === 'sketch' ? 'sketch' : st.toolMode === 'color' ? 'color' : 'neon'

      // Active pointer dragging ALWAYS takes priority over hand tracking until pointerup
      const usingHand = !st.mouseMode && !isPointerDrawingRef.current && liveRefs.handDetected
      let screenPxX = pointerNormRef.current.nx * viewW
      let screenPxY = pointerNormRef.current.ny * viewH
      let penZ = 0

      if (usingHand && liveRefs.tipMirrored) {
        const screenPt = toScreenPx(liveRefs.tipMirrored.x, liveRefs.tipMirrored.y, vRect, {
          viewportW: viewW,
          viewportH: viewH,
        })
        screenPxX = screenPt.x
        screenPxY = screenPt.y
        penZ = liveRefs.tipMirrored.z
        liveRefs.cursorNorm = { sx: screenPt.x / viewW, sy: screenPt.y / viewH, z: penZ }
      }

      // Canonical 1.0x coords invert arZoom cleanly so zoomed drawing + existing strokes lock 1:1
      const canonicalPt = screenPxToCanonicalNormalized(
        screenPxX,
        screenPxY,
        st.arZoom,
        viewW,
        viewH
      )

      const drawingAllowed = st.toolMode !== 'keyboard' && !st.keyboardOpen
      const drawingNow =
        drawingAllowed &&
        (isPointerDrawingRef.current ||
          (usingHand && liveRefs.gestureState === 'DRAWING_SINGLE_FINGER'))

      if (drawingNow) {
        if (!wasDrawingRef.current) {
          activeStrokeKindRef.current = activeToolKind
          smoothVelRef.current = 0.35
          activePtsRef.current = [{ nx: canonicalPt.nx, ny: canonicalPt.ny, z: penZ, v: 0.35 }]
          wasDrawingRef.current = true
          lastSampleTsRef.current = nowMs
          lastSamplePxRef.current = { x: screenPxX, y: screenPxY }
        } else if (activePtsRef.current.length > 0) {
          const active = activePtsRef.current
          const prev = active[active.length - 1]
          const distCanonical = Math.hypot(canonicalPt.nx - prev.nx, canonicalPt.ny - prev.ny)
          const prevScr = lastSamplePxRef.current ?? { x: screenPxX, y: screenPxY }
          const distScreenPx = Math.hypot(screenPxX - prevScr.x, screenPxY - prevScr.y)

          if (usingHand && !pointerDownRef.current && distCanonical > MAX_HAND_JUMP_NORM / Math.max(0.4, st.arZoom)) {
            commitStroke()
            activeStrokeKindRef.current = activeToolKind
            activePtsRef.current = [{ nx: canonicalPt.nx, ny: canonicalPt.ny, z: penZ, v: 0.35 }]
            wasDrawingRef.current = true
            lastSampleTsRef.current = nowMs
            lastSamplePxRef.current = { x: screenPxX, y: screenPxY }
          } else if (distScreenPx >= 2.2) {
            const dtMs = Math.max(8, nowMs - lastSampleTsRef.current)
            const speedPxPerMs = distScreenPx / dtMs
            const instVel = Math.max(0, Math.min(1, speedPxPerMs / 1.45))
            smoothVelRef.current = smoothVelRef.current * 0.65 + instVel * 0.35

            active.push({
              nx: canonicalPt.nx,
              ny: canonicalPt.ny,
              z: penZ,
              v: Number(smoothVelRef.current.toFixed(3)),
            })
            if (active.length > 1024) {
              active.shift()
            }
            lastSampleTsRef.current = nowMs
            lastSamplePxRef.current = { x: screenPxX, y: screenPxY }
          }
        }
      } else if (wasDrawingRef.current) {
        commitStroke()
      }

      ctx.clearRect(0, 0, viewW, viewH)

      // --- 1. Stage-Zoomed World Layer (Color fills behind -> Sketches/Neon outlines -> Text stamps) ---
      ctx.save()
      ctx.translate(viewW * 0.5, viewH * 0.5)
      ctx.scale(st.arZoom, st.arZoom)
      ctx.translate(-viewW * 0.5, -viewH * 0.5)

      const renderStroke = (
        pts: ReadonlyArray<{ px: number; py: number; v?: number }>,
        color: string,
        brushPx: number,
        kind: StrokeKind
      ) => {
        if (kind === 'color') {
          drawColorAirbrushStroke(ctx, pts, color, brushPx, st.bloomIntensity, glowMode)
        } else if (kind === 'sketch') {
          drawSketchStroke(ctx, pts, color, brushPx, st.bloomIntensity, glowMode)
        } else {
          drawThreePassNeonStroke(ctx, pts, color, brushPx, st.bloomIntensity, glowMode)
        }
      }

      // Pass A: Render 'color' airbrush strokes first so they fill cleanly behind lines
      for (const stroke of st.strokes) {
        if ((stroke.strokeKind ?? 'neon') !== 'color') continue
        const pxPts = stroke.points.map((pt) => {
          if (typeof pt.nx === 'number' && typeof pt.ny === 'number') {
            return { px: pt.nx * viewW, py: pt.ny * viewH, v: pt.v }
          }
          const n = worldToNormalizedViewport(pt.x, pt.y, pt.z, viewW, viewH)
          return { px: n.sx * viewW, py: n.sy * viewH, v: pt.v }
        })
        renderStroke(pxPts, stroke.color, brushWorldToPx(stroke.brushSize, viewH), 'color')
      }

      // Pass B: Render sharp 'neon' and 'sketch' strokes on top
      for (const stroke of st.strokes) {
        const kind = stroke.strokeKind ?? 'neon'
        if (kind === 'color') continue
        const pxPts = stroke.points.map((pt) => {
          if (typeof pt.nx === 'number' && typeof pt.ny === 'number') {
            return { px: pt.nx * viewW, py: pt.ny * viewH, v: pt.v }
          }
          const n = worldToNormalizedViewport(pt.x, pt.y, pt.z, viewW, viewH)
          return { px: n.sx * viewW, py: n.sy * viewH, v: pt.v }
        })
        renderStroke(pxPts, stroke.color, brushWorldToPx(stroke.brushSize, viewH), kind)
      }

      // Active stroke preview
      if (activePtsRef.current.length > 0) {
        const livePxPts = activePtsRef.current.map((p) => ({
          px: p.nx * viewW,
          py: p.ny * viewH,
          v: p.v,
        }))
        renderStroke(
          livePxPts,
          st.activeColor,
          brushWorldToPx(st.brushSize, viewH),
          activeStrokeKindRef.current
        )
      }

      // Placed Glowing Text Stamps
      for (const stamp of st.textStamps) {
        drawNeonTextStamp(ctx, stamp, viewW, viewH, st.bloomIntensity, glowMode)
      }

      ctx.restore()

      // --- 2. Screen-Space Hand Skeleton (always pixel-locked over zoomed <video>) ---
      if (st.showHandRig && liveRefs.handDetected && liveRefs.arMirroredLandmarks.length >= 21) {
        const mapped = liveRefs.arMirroredLandmarks.map((lm) => {
          const p = toScreenPx(lm.x, lm.y, vRect, { viewportW: viewW, viewportH: viewH })
          return { px: p.x, py: p.y }
        })

        ctx.save()
        ctx.strokeStyle =
          liveRefs.gestureState === 'DRAWING_SINGLE_FINGER'
            ? 'rgba(0, 240, 255, 0.42)'
            : 'rgba(148, 163, 184, 0.34)'
        ctx.lineWidth = 1.6
        ctx.lineCap = 'round'
        ctx.beginPath()
        for (const [a, b] of HAND_CONNECTIONS) {
          ctx.moveTo(mapped[a].px, mapped[a].py)
          ctx.lineTo(mapped[b].px, mapped[b].py)
        }
        ctx.stroke()

        for (let i = 0; i < mapped.length; i++) {
          const isTip = TIP_SET.has(i)
          ctx.beginPath()
          ctx.fillStyle = i === 8 ? '#FFFFFF' : isTip ? '#00F0FF' : 'rgba(139, 92, 246, 0.85)'
          ctx.arc(mapped[i].px, mapped[i].py, isTip ? 3.5 : 2.3, 0, Math.PI * 2)
          ctx.fill()
        }
        ctx.restore()
      }

      // --- 3. Crisp Pen-State Reticle ---
      const showPenReticle =
        !st.keyboardOpen &&
        liveRefs.gestureState !== 'CURSOR_PINCH' &&
        (usingHand || pointerInsideRef.current || pointerDownRef.current)

      if (showPenReticle) {
        const rx = screenPxX
        const ry = screenPxY
        const reticleColor = st.activeColor === 'aurora' ? '#00F0FF' : st.activeColor
        const bPx = brushWorldToPx(st.brushSize, viewH) * Math.max(0.65, st.arZoom)

        ctx.save()
        if (drawingNow) {
          const pulse = 1 + Math.sin(nowMs * 0.012) * 0.18
          const ringScale = st.toolMode === 'color' ? 1.8 : st.toolMode === 'sketch' ? 0.85 : 1.1
          ctx.beginPath()
          ctx.strokeStyle = reticleColor
          ctx.globalAlpha = st.toolMode === 'color' ? 0.38 : 0.5
          ctx.lineWidth = 1.5
          ctx.arc(rx, ry, Math.max(7, bPx * ringScale) * pulse, 0, Math.PI * 2)
          ctx.stroke()

          ctx.beginPath()
          ctx.globalAlpha = st.toolMode === 'color' ? 0.55 : 1
          ctx.fillStyle = reticleColor
          ctx.shadowColor = reticleColor
          ctx.shadowBlur = 12
          ctx.arc(rx, ry, Math.max(4, bPx * (st.toolMode === 'color' ? 1.0 : 0.55)), 0, Math.PI * 2)
          ctx.fill()

          ctx.beginPath()
          ctx.fillStyle = '#FFFFFF'
          ctx.shadowBlur = 0
          ctx.arc(rx, ry, Math.max(1.8, bPx * 0.22), 0, Math.PI * 2)
          ctx.fill()
        } else {
          ctx.beginPath()
          ctx.strokeStyle = 'rgba(226, 232, 240, 0.88)'
          ctx.lineWidth = 1.8
          ctx.shadowColor = 'rgba(148, 163, 184, 0.4)'
          ctx.shadowBlur = 5
          ctx.arc(rx, ry, 9, 0, Math.PI * 2)
          ctx.stroke()

          ctx.beginPath()
          ctx.fillStyle = 'rgba(226, 232, 240, 0.9)'
          ctx.shadowBlur = 0
          ctx.arc(rx, ry, 2.2, 0, Math.PI * 2)
          ctx.fill()
        }
        ctx.restore()
      }

      // --- 4. Crimson Fist-Hold Clear Progress Ring ---
      if (
        usingHand &&
        st.fistClearEnabled &&
        liveRefs.holdProgress > 0 &&
        liveRefs.arMirroredLandmarks.length >= 10
      ) {
        const palm = liveRefs.arMirroredLandmarks[9]
        const pPx = toScreenPx(palm.x, palm.y, vRect, { viewportW: viewW, viewportH: viewH })
        ctx.save()
        ctx.beginPath()
        ctx.strokeStyle = 'rgba(255, 59, 48, 0.3)'
        ctx.lineWidth = 4
        ctx.arc(pPx.x, pPx.y, 26, 0, Math.PI * 2)
        ctx.stroke()

        ctx.beginPath()
        ctx.strokeStyle = '#FF3B30'
        ctx.shadowColor = '#FF3B30'
        ctx.shadowBlur = 12
        ctx.lineCap = 'round'
        ctx.lineWidth = 4.5
        ctx.arc(pPx.x, pPx.y, 26, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * liveRefs.holdProgress)
        ctx.stroke()
        ctx.restore()
      }
    }

    rafId = requestAnimationFrame(renderLoop)
    return () => {
      cancelAnimationFrame(rafId)
      window.removeEventListener('resize', resize)
      liveRefs.isDrawing = false
    }
  }, [videoRef])

  const updatePointerPos = (clientX: number, clientY: number) => {
    const w = Math.max(1, window.innerWidth)
    const h = Math.max(1, window.innerHeight)
    const st = useHandWallStore.getState()
    const nx = clientX / w
    const ny = clientY / h
    pointerNormRef.current = { nx, ny }
    liveRefs.cursorNorm = { sx: nx, sy: ny, z: 0 }
    const canon = screenPxToCanonicalNormalized(clientX, clientY, st.arZoom, w, h)
    liveRefs.cursor3d = normalizedViewportToARWorld(canon.nx, canon.ny, 0, w, h)
  }

  const endPointerStroke = (e?: React.PointerEvent<HTMLCanvasElement>) => {
    if (e && e.pointerType === 'touch') {
      activeTouchPointersRef.current.delete(e.pointerId)
      if (activeTouchPointersRef.current.size < 2) {
        touchPinchDistRef.current = null
      }
    }
    if (e && activePointerIdRef.current !== null && e.pointerId !== activePointerIdRef.current) {
      return
    }
    if (e) {
      try {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId)
        }
      } catch {
        // ignore pointer capture release error
      }
    }
    activePointerIdRef.current = null
    if (!isPointerDrawingRef.current && !pointerDownRef.current) return
    isPointerDrawingRef.current = false
    pointerDownRef.current = false
    liveRefs.isDrawing = false
    liveRefs.gesture = 'IDLE'
    useHandWallStore.getState().setGestureState('IDLE', 0)
  }

  return (
    <canvas
      ref={bindCanvasRef}
      aria-label="AR Neon Handwriting Canvas"
      className={`fixed inset-0 w-full h-full z-10 touch-none cursor-crosshair ${
        keyboardOpen ? 'pointer-events-none' : 'pointer-events-auto'
      }`}
      onWheel={(e) => {
        if (Math.abs(e.deltaY) < 1) return
        const st = useHandWallStore.getState()
        if (e.deltaY < 0) st.zoomIn(0.1)
        else st.zoomOut(0.1)
      }}
      onPointerDown={(e) => {
        const st = useHandWallStore.getState()
        if (st.keyboardOpen) return

        if (e.pointerType === 'touch') {
          activeTouchPointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
          if (activeTouchPointersRef.current.size === 2) {
            isPointerDrawingRef.current = false
            pointerDownRef.current = false
            activePointerIdRef.current = null
            liveRefs.isDrawing = false
            liveRefs.cancelActiveStroke = true
            const pts = Array.from(activeTouchPointersRef.current.values())
            touchPinchDistRef.current = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y)
            return
          }
          if (activeTouchPointersRef.current.size > 2) return
        } else if (e.button !== 0) {
          return
        }

        try {
          e.currentTarget.setPointerCapture(e.pointerId)
        } catch {
          // ignore if capture not supported
        }

        touchPinchDistRef.current = null
        activePointerIdRef.current = e.pointerId
        pointerInsideRef.current = true
        pointerDownRef.current = true
        isPointerDrawingRef.current = true
        liveRefs.mouseActive = true
        updatePointerPos(e.clientX, e.clientY)
        liveRefs.isDrawing = true
        liveRefs.gesture = 'DRAW_3D'
        st.setGestureState('DRAW_3D', 0)
      }}
      onPointerMove={(e) => {
        pointerInsideRef.current = true
        const st = useHandWallStore.getState()
        if (st.keyboardOpen) return

        if (e.pointerType === 'touch' && activeTouchPointersRef.current.has(e.pointerId)) {
          activeTouchPointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
          if (activeTouchPointersRef.current.size === 2 && touchPinchDistRef.current !== null) {
            const pts = Array.from(activeTouchPointersRef.current.values())
            const nextDist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y)
            const delta = nextDist - touchPinchDistRef.current
            if (Math.abs(delta) > 1.5) {
              st.setArZoom(st.arZoom + delta * 0.0055)
              touchPinchDistRef.current = nextDist
            }
            return
          }
        }

        if (isPointerDrawingRef.current && e.pointerId === activePointerIdRef.current) {
          liveRefs.mouseActive = true
          updatePointerPos(e.clientX, e.clientY)
        } else if (
          !isPointerDrawingRef.current &&
          e.pointerType === 'mouse' &&
          (st.mouseMode || !liveRefs.handDetected)
        ) {
          liveRefs.mouseActive = true
          updatePointerPos(e.clientX, e.clientY)
        }
      }}
      onPointerUp={endPointerStroke}
      onPointerCancel={endPointerStroke}
      onPointerLeave={() => {
        if (!isPointerDrawingRef.current) {
          pointerInsideRef.current = false
        }
      }}
    />
  )
}
