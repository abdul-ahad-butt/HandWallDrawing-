import * as THREE from 'three'
import type { LandmarkPoint, VideoDisplayRect } from '@/types/handwall'

const _rightAxis = new THREE.Vector3()
const _upAxis = new THREE.Vector3()
const _forwardAxis = new THREE.Vector3()

/**
 * Compute exact rendered object-cover video rectangle inside the full viewport,
 * accounting for arZoom center transform (1.00x - 2.60x) so there are zero black bars.
 */
export function getRenderedVideoRect(
  videoEl: HTMLVideoElement | null,
  arZoom = 1.0,
  viewportW = typeof window !== 'undefined' ? window.innerWidth : 1280,
  viewportH = typeof window !== 'undefined' ? window.innerHeight : 720
): VideoDisplayRect {
  const safeW = Math.max(1, viewportW)
  const safeH = Math.max(1, viewportH)

  if (videoEl && videoEl.videoWidth > 0 && videoEl.videoHeight > 0) {
    const elRect = videoEl.getBoundingClientRect()
    const boxW = elRect.width > 0 ? elRect.width : safeW * arZoom
    const boxH = elRect.height > 0 ? elRect.height : safeH * arZoom
    const boxLeft = elRect.width > 0 ? elRect.left : (safeW - boxW) * 0.5
    const boxTop = elRect.height > 0 ? elRect.top : (safeH - boxH) * 0.5

    const videoAspect = videoEl.videoWidth / videoEl.videoHeight
    const boxAspect = boxW / Math.max(1, boxH)

    // object-cover: fill BOTH dimensions of the stage box without black bars
    if (videoAspect > boxAspect) {
      const renderedW = boxH * videoAspect
      return {
        left: boxLeft + (boxW - renderedW) * 0.5,
        top: boxTop,
        width: renderedW,
        height: boxH,
      }
    }
    const renderedH = boxW / videoAspect
    return {
      left: boxLeft,
      top: boxTop + (boxH - renderedH) * 0.5,
      width: boxW,
      height: renderedH,
    }
  }

  const w = safeW * arZoom
  const h = safeH * arZoom
  return {
    left: (safeW - w) * 0.5,
    top: (safeH - h) * 0.5,
    width: w,
    height: h,
  }
}

export function rawToMirrored(lm: LandmarkPoint): { mx: number; y: number; z: number } {
  return { mx: 1.0 - lm.x, y: lm.y, z: lm.z }
}

/**
 * Map mirrored normalized coordinates [0..1] to live viewport pixels.
 * When expandEdgeForCursor is enabled (CURSOR_PINCH / 1-finger Air Keyboard pointer),
 * maps the ergonomic reach zone ([0.12..0.88] X, [0.12..0.84] Y) across 100% of
 * window.innerWidth x window.innerHeight so the cursor easily reaches both Top Bar and Bottom Dock.
 */
export function toScreenPx(
  mx: number,
  y: number,
  videoRect: VideoDisplayRect,
  options?: {
    expandEdgeForCursor?: boolean
    viewportW?: number
    viewportH?: number
  }
): { x: number; y: number } {
  const vw = Math.max(
    1,
    options?.viewportW ?? (typeof window !== 'undefined' ? window.innerWidth : 1280)
  )
  const vh = Math.max(
    1,
    options?.viewportH ?? (typeof window !== 'undefined' ? window.innerHeight : 720)
  )

  if (options?.expandEdgeForCursor) {
    const normX = Math.max(0, Math.min(1, (mx - 0.12) / 0.76))
    const normY = Math.max(0, Math.min(1, (y - 0.12) / 0.72))
    return {
      x: Math.max(2, Math.min(vw - 2, normX * vw)),
      y: Math.max(2, Math.min(vh - 2, normY * vh)),
    }
  }

  return {
    x: videoRect.left + mx * videoRect.width,
    y: videoRect.top + y * videoRect.height,
  }
}

export function screenPxToNormalized(
  px: number,
  py: number,
  viewportW: number,
  viewportH: number
): { nx: number; ny: number } {
  return {
    nx: px / Math.max(1, viewportW),
    ny: py / Math.max(1, viewportH),
  }
}

/**
 * Exact inverse of the arZoom center transform: maps a viewport screen pixel (px, py)
 * back into canonical 1.0x unscaled normalized coordinates [nx, ny], keeping drawn strokes
 * and placed text locked pixel-for-pixel to the zoomed room & hand across 0.40x - 3.00x.
 */
export function screenPxToCanonicalNormalized(
  px: number,
  py: number,
  arZoom: number,
  viewportW: number,
  viewportH: number
): { nx: number; ny: number } {
  const safeZoom = Math.max(0.1, arZoom)
  const safeW = Math.max(1, viewportW)
  const safeH = Math.max(1, viewportH)
  const cx = safeW * 0.5
  const cy = safeH * 0.5

  const canonPx = cx + (px - cx) / safeZoom
  const canonPy = cy + (py - cy) / safeZoom
  return {
    nx: canonPx / safeW,
    ny: canonPy / safeH,
  }
}

export function canonicalNormalizedToScreenPx(
  nx: number,
  ny: number,
  arZoom: number,
  viewportW: number,
  viewportH: number
): { px: number; py: number } {
  const cx = viewportW * 0.5
  const cy = viewportH * 0.5
  return {
    px: cx + (nx * viewportW - cx) * arZoom,
    py: cy + (ny * viewportH - cy) * arZoom,
  }
}

/**
 * Convert Studio zoom factor [0.40..2.50] (default 1.0) <-> Three.js camera distance [2.0..18.0] (default 6.5).
 */
export function studioZoomToDistance(studioZoom: number): number {
  const z = Math.max(0.4, Math.min(2.5, studioZoom))
  if (z <= 1.0) {
    return 18.0 - ((z - 0.4) / 0.6) * (18.0 - 6.5)
  }
  return 6.5 - ((z - 1.0) / 1.5) * (6.5 - 2.0)
}

export function distanceToStudioZoom(dist: number): number {
  const d = Math.max(2.0, Math.min(18.0, dist))
  if (d >= 6.5) {
    return 0.4 + ((18.0 - d) / (18.0 - 6.5)) * 0.6
  }
  return 1.0 + ((6.5 - d) / (6.5 - 2.0)) * 1.5
}

/**
 * Project mirrored normalized hand coordinates (mx in [0..1], y in [0..1])
 * onto the active Three.js camera's right/up focus plane at origin (0,0,0).
 */
export function toStudioWorld3D(
  mx: number,
  y: number,
  z: number,
  camera: THREE.Camera,
  out = new THREE.Vector3()
): THREE.Vector3 {
  const ndcX = mx * 2.0 - 1.0
  const ndcY = (1.0 - y) * 2.0 - 1.0

  camera.updateMatrixWorld()
  _rightAxis.setFromMatrixColumn(camera.matrixWorld, 0).normalize()
  _upAxis.setFromMatrixColumn(camera.matrixWorld, 1).normalize()
  camera.getWorldDirection(_forwardAxis).normalize()

  const persp = camera as THREE.PerspectiveCamera
  const fovRad = THREE.MathUtils.degToRad(persp.fov || 55)
  const dist = Math.max(2.0, camera.position.length())
  const aspect =
    persp.aspect ||
    (typeof window !== 'undefined' ? window.innerWidth / Math.max(1, window.innerHeight) : 16 / 9)

  const halfH = Math.tan(fovRad * 0.5) * dist
  const halfW = halfH * aspect
  const depthOffset = Math.max(-0.9, Math.min(0.9, z * 1.5))

  out
    .set(0, 0, 0)
    .addScaledVector(_rightAxis, ndcX * halfW * 0.85)
    .addScaledVector(_upAxis, ndcY * halfH * 0.85)
    .addScaledVector(_forwardAxis, depthOffset)

  return out
}
