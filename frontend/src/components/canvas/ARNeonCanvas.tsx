import React, { useEffect, useRef } from 'react'
import { liveRefs, useHandWallStore } from '@/store/useHandWallStore'
import {
  normalizedViewportToARWorld,
  worldToNormalizedViewport,
} from '@/utils/arProjection'
import {
  getRenderedVideoRect,
  screenPxToNormalized,
  toScreenPx,
} from '@/vision/coordinateMapper'
import { chaikinSmoothPoints } from '@/vision/oneEuroFilter'
import type { StrokePoint } from '@/types/handwall'

interface ARNeonCanvasProps {
  arCanvasRef?: React.MutableRefObject<HTMLCanvasElement | null>
  videoRef?: React.RefObject<HTMLVideoElement | null>
}

interface ActivePoint2D {
  nx: number
  ny: number
  z: number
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
const MAX_HAND_JUMP_NORM = 0.12

function brushWorldToPx(brushSize: number, viewportH: number): number {
  return Math.max(2.5, ((brushSize * 2) / AR_VISIBLE_HEIGHT) * viewportH)
}

function traceQuadraticMidpoints(
  ctx: CanvasRenderingContext2D,
  pts: ReadonlyArray<{ px: number; py: number }>
) {
  if (pts.length === 0) return
  ctx.beginPath()
  if (pts.length === 1) {
    ctx.moveTo(pts[0].px, pts[0].py)
    ctx.lineTo(pts[0].px + 0.01, pts[0].py + 0.01)
    return
  }
  ctx.moveTo(pts[0].px, pts[0].py)
  if (pts.length === 2) {
    ctx.lineTo(pts[1].px, pts[1].py)
    return
  }
  for (let i = 1; i < pts.length - 1; i++) {
    const midX = (pts[i].px + pts[i + 1].px) * 0.5
    const midY = (pts[i].py + pts[i + 1].py) * 0.5
    ctx.quadraticCurveTo(pts[i].px, pts[i].py, midX, midY)
  }
  const last = pts[pts.length - 1]
  ctx.lineTo(last.px, last.py)
}

function drawThreePassNeonStroke(
  ctx: CanvasRenderingContext2D,
  pts: ReadonlyArray<{ px: number; py: number }>,
  color: string,
  brushPx: number,
  bloomIntensity: number
) {
  if (pts.length === 0) return

  let strokeStyle: string | CanvasGradient = color
  const isAurora = color === 'aurora'
  const glowColor = isAurora ? '#8B5CF6' : color

  if (isAurora && pts.length >= 2) {
    const first = pts[0]
    const last = pts[pts.length - 1]
    const grad = ctx.createLinearGradient(first.px, first.py, last.px, last.py)
    grad.addColorStop(0, '#00F0FF')
    grad.addColorStop(0.5, '#8B5CF6')
    grad.addColorStop(1, '#FF2E93')
    strokeStyle = grad
  } else if (isAurora) {
    strokeStyle = '#00F0FF'
  }

  ctx.save()
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'

  // Pass 1: Outer Neon Halo
  traceQuadraticMidpoints(ctx, pts)
  ctx.strokeStyle = strokeStyle
  ctx.lineWidth = brushPx * 2.2
  ctx.globalAlpha = 0.28
  ctx.shadowColor = glowColor
  ctx.shadowBlur = Math.max(0, 18 * bloomIntensity)
  ctx.stroke()

  // Pass 2: Vibrant Neon Body
  traceQuadraticMidpoints(ctx, pts)
  ctx.strokeStyle = strokeStyle
  ctx.lineWidth = brushPx
  ctx.globalAlpha = 0.95
  ctx.shadowColor = glowColor
  ctx.shadowBlur = Math.max(0, 8 * bloomIntensity)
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

export function ARNeonCanvas({ arCanvasRef, videoRef }: ARNeonCanvasProps) {
  const localCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const activePtsRef = useRef<ActivePoint2D[]>([])
  const wasDrawingRef = useRef(false)
  const strokeSeqRef = useRef(0)

  const pointerDownRef = useRef(false)
  const pointerInsideRef = useRef(false)
  const pointerNormRef = useRef<{ nx: number; ny: number }>({ nx: 0.5, ny: 0.5 })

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
    let dpr = Math.min(window.devicePixelRatio || 1, 1.5)

    const resize = () => {
      viewW = Math.max(1, window.innerWidth)
      viewH = Math.max(1, window.innerHeight)
      dpr = Math.min(window.devicePixelRatio || 1, 1.5)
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
      activePtsRef.current = []
      wasDrawingRef.current = false
      if (pts.length === 0) return

      const st = useHandWallStore.getState()
      const base = pts.length === 1 ? [pts[0], { ...pts[0], nx: pts[0].nx + 0.0008 }] : pts
      const smoothed2d = chaikinSmoothPoints(base, 2)
      const worldPts: StrokePoint[] = smoothed2d.map((p) => {
        const w = normalizedViewportToARWorld(p.nx, p.ny, p.z, viewW, viewH)
        return { x: w.x, y: w.y, z: w.z, nx: p.nx, ny: p.ny }
      })

      st.pushStroke({
        id: `stroke-${Date.now()}-${++strokeSeqRef.current}`,
        color: st.activeColor,
        points: worldPts,
        brushSize: st.brushSize,
        createdAt: Date.now(),
      })
    }

    let rafId = 0
    const renderLoop = (nowMs: number) => {
      rafId = requestAnimationFrame(renderLoop)
      const st = useHandWallStore.getState()

      // Live exact video bounding rect accounting for object-contain + arZoom
      const vRect = getRenderedVideoRect(videoRef?.current ?? null, st.arZoom, viewW, viewH)
      liveRefs.videoRect = vRect

      if (liveRefs.cancelActiveStroke) {
        liveRefs.cancelActiveStroke = false
        activePtsRef.current = []
        wasDrawingRef.current = false
      }
      if (liveRefs.breakActiveStroke) {
        liveRefs.breakActiveStroke = false
        if (wasDrawingRef.current) {
          commitStroke()
        }
      }

      // Compute exact fingertip viewport coordinates via unified coordinateMapper
      const usingHand = !st.mouseMode && liveRefs.handDetected
      let penNx = pointerNormRef.current.nx
      let penNy = pointerNormRef.current.ny
      let penZ = 0

      if (usingHand && liveRefs.tipMirrored) {
        const screenPt = toScreenPx(
          liveRefs.tipMirrored.x,
          liveRefs.tipMirrored.y,
          vRect,
          { viewportW: viewW, viewportH: viewH }
        )
        const normPt = screenPxToNormalized(screenPt.x, screenPt.y, viewW, viewH)
        penNx = normPt.nx
        penNy = normPt.ny
        penZ = liveRefs.tipMirrored.z
        liveRefs.cursorNorm = { sx: penNx, sy: penNy, z: penZ }
      }

      const drawingNow =
        (usingHand && liveRefs.gestureState === 'DRAWING_SINGLE_FINGER') ||
        (!usingHand && liveRefs.isDrawing && pointerDownRef.current)

      if (drawingNow) {
        const active = activePtsRef.current
        if (!wasDrawingRef.current) {
          activePtsRef.current = [{ nx: penNx, ny: penNy, z: penZ }]
          wasDrawingRef.current = true
        } else if (active.length > 0) {
          const prev = active[active.length - 1]
          const distNorm = Math.hypot(penNx - prev.nx, penNy - prev.ny)
          const distPx = Math.hypot((penNx - prev.nx) * viewW, (penNy - prev.ny) * viewH)

          if (usingHand && !pointerDownRef.current && distNorm > MAX_HAND_JUMP_NORM) {
            commitStroke()
            activePtsRef.current = [{ nx: penNx, ny: penNy, z: penZ }]
            wasDrawingRef.current = true
          } else if (distPx >= 2.5) {
            active.push({ nx: penNx, ny: penNy, z: penZ })
            if (active.length > 1024) {
              active.shift()
            }
          }
        }
      } else if (wasDrawingRef.current) {
        commitStroke()
      }

      ctx.clearRect(0, 0, viewW, viewH)

      // 1. Committed strokes
      for (const stroke of st.strokes) {
        const pxPts = stroke.points.map((pt) => {
          if (typeof pt.nx === 'number' && typeof pt.ny === 'number') {
            return { px: pt.nx * viewW, py: pt.ny * viewH }
          }
          const n = worldToNormalizedViewport(pt.x, pt.y, pt.z, viewW, viewH)
          return { px: n.sx * viewW, py: n.sy * viewH }
        })
        const bPx = brushWorldToPx(stroke.brushSize, viewH)
        drawThreePassNeonStroke(ctx, pxPts, stroke.color, bPx, st.bloomIntensity)
      }

      // 2. Active stroke
      if (activePtsRef.current.length > 0) {
        const livePxPts = activePtsRef.current.map((p) => ({
          px: p.nx * viewW,
          py: p.ny * viewH,
        }))
        const bPx = brushWorldToPx(st.brushSize, viewH)
        drawThreePassNeonStroke(ctx, livePxPts, st.activeColor, bPx, st.bloomIntensity)
      }

      // 3. Exact pixel-aligned 2D hand skeleton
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

      // 4. Pen-state reticle (hidden during CURSOR_PINCH since HandCursorOverlay draws pinch cursor)
      const showPenReticle =
        liveRefs.gestureState !== 'CURSOR_PINCH' &&
        (usingHand || pointerInsideRef.current || pointerDownRef.current)

      if (showPenReticle) {
        const rx = penNx * viewW
        const ry = penNy * viewH
        const reticleColor = st.activeColor === 'aurora' ? '#00F0FF' : st.activeColor
        const bPx = brushWorldToPx(st.brushSize, viewH)

        ctx.save()
        if (drawingNow) {
          // Solid glowing neon fingertip dot + pulse while writing
          const pulse = 1 + Math.sin(nowMs * 0.012) * 0.18
          ctx.beginPath()
          ctx.strokeStyle = reticleColor
          ctx.globalAlpha = 0.5
          ctx.lineWidth = 1.5
          ctx.arc(rx, ry, Math.max(8, bPx * 1.1) * pulse, 0, Math.PI * 2)
          ctx.stroke()

          ctx.beginPath()
          ctx.globalAlpha = 1
          ctx.fillStyle = reticleColor
          ctx.shadowColor = reticleColor
          ctx.shadowBlur = 12
          ctx.arc(rx, ry, Math.max(4.5, bPx * 0.6), 0, Math.PI * 2)
          ctx.fill()

          ctx.beginPath()
          ctx.fillStyle = '#FFFFFF'
          ctx.shadowBlur = 0
          ctx.arc(rx, ry, Math.max(2, bPx * 0.25), 0, Math.PI * 2)
          ctx.fill()
        } else {
          // Hollow white/slate idle reticle when Hand Detected — Drawing Off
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
    const nx = clientX / w
    const ny = clientY / h
    pointerNormRef.current = { nx, ny }
    liveRefs.cursorNorm = { sx: nx, sy: ny, z: 0 }
    liveRefs.cursor3d = normalizedViewportToARWorld(nx, ny, 0, w, h)
  }

  const canPointerDrive = () => {
    const st = useHandWallStore.getState()
    return st.mouseMode || !liveRefs.handDetected
  }

  return (
    <canvas
      ref={bindCanvasRef}
      aria-label="AR Neon Handwriting Canvas"
      className="fixed inset-0 w-full h-full z-10 touch-none cursor-crosshair"
      onMouseDown={(e) => {
        if (e.button !== 0 || !canPointerDrive()) return
        pointerInsideRef.current = true
        pointerDownRef.current = true
        liveRefs.mouseActive = true
        updatePointerPos(e.clientX, e.clientY)
        liveRefs.isDrawing = true
        liveRefs.gesture = 'DRAW_3D'
        useHandWallStore.getState().setGestureState('DRAW_3D', 0)
      }}
      onMouseMove={(e) => {
        pointerInsideRef.current = true
        if (!canPointerDrive()) return
        liveRefs.mouseActive = true
        updatePointerPos(e.clientX, e.clientY)
      }}
      onMouseUp={() => {
        if (!pointerDownRef.current) return
        pointerDownRef.current = false
        liveRefs.isDrawing = false
        liveRefs.gesture = 'IDLE'
        useHandWallStore.getState().setGestureState('IDLE', 0)
      }}
      onMouseLeave={() => {
        pointerInsideRef.current = false
        if (pointerDownRef.current) {
          pointerDownRef.current = false
          liveRefs.isDrawing = false
          liveRefs.gesture = 'IDLE'
          useHandWallStore.getState().setGestureState('IDLE', 0)
        }
      }}
      onTouchStart={(e) => {
        if (e.touches.length !== 1 || !canPointerDrive()) return
        pointerInsideRef.current = true
        pointerDownRef.current = true
        liveRefs.mouseActive = true
        const t = e.touches[0]
        updatePointerPos(t.clientX, t.clientY)
        liveRefs.isDrawing = true
        liveRefs.gesture = 'DRAW_3D'
        useHandWallStore.getState().setGestureState('DRAW_3D', 0)
      }}
      onTouchMove={(e) => {
        if (e.touches.length !== 1 || !pointerDownRef.current || !canPointerDrive()) return
        const t = e.touches[0]
        updatePointerPos(t.clientX, t.clientY)
      }}
      onTouchEnd={() => {
        if (!pointerDownRef.current) return
        pointerDownRef.current = false
        pointerInsideRef.current = false
        liveRefs.isDrawing = false
        liveRefs.gesture = 'IDLE'
        useHandWallStore.getState().setGestureState('IDLE', 0)
      }}
      onTouchCancel={() => {
        pointerDownRef.current = false
        pointerInsideRef.current = false
        liveRefs.isDrawing = false
        liveRefs.gesture = 'IDLE'
      }}
    />
  )
}
