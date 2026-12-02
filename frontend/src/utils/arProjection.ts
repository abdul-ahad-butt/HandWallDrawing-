/**
 * Exact 1:1 pixel-to-3D projection and inverse mapping shared between
 * 2D ARNeonCanvas and 3D HandWallScene (Studio / 3D Inspect).
 */

export function mapVideoToViewportNormalized(
  mirroredX: number,
  y: number,
  viewportW: number,
  viewportH: number,
  videoW: number,
  videoH: number
): { sx: number; sy: number } {
  const viewAspect = viewportW / Math.max(1, viewportH)
  const videoAspect = videoW > 0 && videoH > 0 ? videoW / videoH : viewAspect

  if (videoAspect > viewAspect) {
    // Video is wider than viewport: cropped horizontally by object-cover
    const ratio = videoAspect / viewAspect
    return {
      sx: (mirroredX - 0.5) * ratio + 0.5,
      sy: y,
    }
  }
  // Video is taller than viewport: cropped vertically by object-cover
  const ratio = viewAspect / videoAspect
  return {
    sx: mirroredX,
    sy: (y - 0.5) * ratio + 0.5,
  }
}

export function normalizedViewportToARWorld(
  sx: number,
  sy: number,
  z = 0,
  viewportW = 1280,
  viewportH = 720,
  fovDeg = 45,
  camZ = 5
): { x: number; y: number; z: number } {
  const viewAspect = viewportW / Math.max(1, viewportH)
  const visibleHeight = 2 * Math.tan((fovDeg * Math.PI) / 360) * camZ
  const visibleWidth = visibleHeight * viewAspect

  const wz = Math.max(-0.8, Math.min(0.8, -z * 1.6))
  const depthScale = (camZ - wz) / camZ

  return {
    x: (sx - 0.5) * visibleWidth * depthScale,
    y: -(sy - 0.5) * visibleHeight * depthScale,
    z: wz,
  }
}

export function worldToNormalizedViewport(
  wx: number,
  wy: number,
  wz = 0,
  viewportW = 1280,
  viewportH = 720,
  fovDeg = 45,
  camZ = 5
): { sx: number; sy: number } {
  const viewAspect = viewportW / Math.max(1, viewportH)
  const visibleHeight = 2 * Math.tan((fovDeg * Math.PI) / 360) * camZ
  const visibleWidth = visibleHeight * viewAspect
  const depthScale = Math.max(0.1, (camZ - wz) / camZ)

  return {
    sx: wx / (visibleWidth * depthScale) + 0.5,
    sy: -(wy / (visibleHeight * depthScale)) + 0.5,
  }
}

export function projectNormalizedToARWorld(
  mirroredX: number,
  y: number,
  z: number,
  viewportW: number,
  viewportH: number,
  videoW: number,
  videoH: number,
  fovDeg = 45,
  camZ = 5
): { x: number; y: number; z: number } {
  const { sx, sy } = mapVideoToViewportNormalized(
    mirroredX,
    y,
    viewportW,
    viewportH,
    videoW,
    videoH
  )
  return normalizedViewportToARWorld(sx, sy, z, viewportW, viewportH, fovDeg, camZ)
}
