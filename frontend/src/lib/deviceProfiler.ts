export type PerfTier = 'low' | 'medium' | 'high'
export type PerfTierOverride = 'auto' | PerfTier
export type DeviceClass = 'phone' | 'tablet' | 'desktop' | 'tv'
export type ArGlowMode = 'fast' | 'medium' | 'full'

export interface DeviceHardwareMeta {
  cores: number
  memoryGb: number
  gpuRenderer: string
  isSoftwareOrLowGpu: boolean
  isTouch: boolean
  isIOS: boolean
  isAndroid: boolean
  isSafari: boolean
  isTV: boolean
  deviceClass: DeviceClass
  osName: string
  browserName: string
  detectedTier: PerfTier
}

export interface DeviceProfile extends DeviceHardwareMeta {
  activeTier: PerfTier
  cameraWidth: number
  cameraHeight: number
  cameraFps: number
  numHands: 1 | 2
  minInferenceIntervalMs: number
  preferCpuDelegate: boolean
  arMaxDpr: number
  arGlowMode: ArGlowMode
  studioMaxDpr: number
  studioEnableBloom: boolean
  studioTubeRadialSegments: number
  studioParticleCount: number
}

const LOW_GPU_PATTERN = /SwiftShader|llvmpipe|Software|Microsoft Basic Render/i

let cachedMeta: DeviceHardwareMeta | null = null

function probeGpuRenderer(): { renderer: string; isLowGpu: boolean } {
  if (typeof document === 'undefined') {
    return { renderer: 'Unknown', isLowGpu: false }
  }
  const canvas = document.createElement('canvas')
  canvas.width = 2
  canvas.height = 2
  try {
    // Prefer hardware-accelerated WebGL2 check first so standard 4c/8GB laptops never false-flag as software
    const hwGl2 = canvas.getContext('webgl2', {
      powerPreference: 'high-performance',
      failIfMajorPerformanceCaveat: true,
    }) as WebGL2RenderingContext | null

    const gl =
      hwGl2 ||
      (canvas.getContext('webgl2', { powerPreference: 'high-performance' }) as WebGL2RenderingContext | null) ||
      (canvas.getContext('webgl', { powerPreference: 'high-performance' }) as WebGLRenderingContext | null) ||
      (canvas.getContext('experimental-webgl') as WebGLRenderingContext | null)

    if (!gl) {
      return { renderer: 'NoWebGL', isLowGpu: true }
    }
    const ext = gl.getExtension('WEBGL_debug_renderer_info')
    const rawRenderer = ext
      ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || gl.getParameter(gl.RENDERER) || 'WebGL')
      : String(gl.getParameter(gl.RENDERER) || 'WebGL')
    const loseExt = gl.getExtension('WEBGL_lose_context')
    loseExt?.loseContext()

    const isLowGpu = !hwGl2 && LOW_GPU_PATTERN.test(rawRenderer)
    return {
      renderer: rawRenderer,
      isLowGpu,
    }
  } catch {
    return { renderer: 'RestrictedWebGL', isLowGpu: false }
  }
}

function probeHardwareMeta(): DeviceHardwareMeta {
  if (cachedMeta) return cachedMeta

  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    cachedMeta = {
      cores: 4,
      memoryGb: 4,
      gpuRenderer: 'SSR',
      isSoftwareOrLowGpu: false,
      isTouch: false,
      isIOS: false,
      isAndroid: false,
      isSafari: false,
      isTV: false,
      deviceClass: 'desktop',
      osName: 'Desktop',
      browserName: 'Browser',
      detectedTier: 'medium',
    }
    return cachedMeta
  }

  const ua = navigator.userAgent || ''
  const platform = navigator.platform || ''
  const maxTouchPoints = navigator.maxTouchPoints || 0
  const cores = navigator.hardwareConcurrency || 4
  const memoryGb = (navigator as { deviceMemory?: number }).deviceMemory ?? 4
  const isTouch =
    window.matchMedia?.('(pointer: coarse)').matches || 'ontouchstart' in window || maxTouchPoints > 0

  const isIOS = /iPad|iPhone|iPod/i.test(ua) || (platform === 'MacIntel' && maxTouchPoints > 1)
  const isAndroid = /Android/i.test(ua)
  const isTV =
    /SmartTV|Tizen|Web0S|AppleTV|Android TV|BRAVIA|AFT/i.test(ua) ||
    (window.innerWidth >= 1920 && !isTouch && cores <= 4)
  const isSafari = /^((?!chrome|crios|android).)*safari/i.test(ua)

  const osName = isTV
    ? 'TV OS'
    : isIOS
      ? 'iOS'
      : isAndroid
        ? 'Android'
        : /Mac/i.test(platform) || /Mac OS/i.test(ua)
          ? 'macOS'
          : /Win/i.test(platform) || /Windows/i.test(ua)
            ? 'Windows'
            : 'Linux'

  const browserName = /Edg/i.test(ua)
    ? 'Edge'
    : /Firefox|FxiOS/i.test(ua)
      ? 'Firefox'
      : isSafari
        ? 'Safari'
        : /Chrome|CriOS/i.test(ua)
          ? 'Chrome'
          : 'Browser'

  const vw = window.innerWidth || 1280
  const deviceClass: DeviceClass = isTV
    ? 'tv'
    : isTouch && Math.min(vw, window.innerHeight || vw) < 640
      ? 'phone'
      : isTouch
        ? 'tablet'
        : 'desktop'

  const { renderer: gpuRenderer, isLowGpu: isSoftwareOrLowGpu } = probeGpuRenderer()

  const isLow =
    memoryGb <= 2 ||
    cores <= 2 ||
    isSoftwareOrLowGpu ||
    isTV

  // 4c/8GB Windows PCs and standard laptops classify cleanly as 'medium' (Balanced) in Auto mode
  const isHigh = !isLow && cores >= 8 && memoryGb >= 8 && !isSoftwareOrLowGpu && !isTouch

  const detectedTier: PerfTier = isLow ? 'low' : isHigh ? 'high' : 'medium'

  cachedMeta = {
    cores,
    memoryGb,
    gpuRenderer,
    isSoftwareOrLowGpu,
    isTouch,
    isIOS,
    isAndroid,
    isSafari,
    isTV,
    deviceClass,
    osName,
    browserName,
    detectedTier,
  }
  return cachedMeta
}

export function buildProfileForTier(
  meta: DeviceHardwareMeta,
  override: PerfTierOverride = 'auto'
): DeviceProfile {
  const activeTier: PerfTier = override === 'auto' ? meta.detectedTier : override

  if (activeTier === 'low') {
    return {
      ...meta,
      activeTier: 'low',
      cameraWidth: 640,
      cameraHeight: 360,
      cameraFps: 24,
      numHands: 1,
      minInferenceIntervalMs: 0,
      preferCpuDelegate: false,
      arMaxDpr: 1.0,
      arGlowMode: 'fast',
      studioMaxDpr: 1.0,
      studioEnableBloom: false,
      studioTubeRadialSegments: 6,
      studioParticleCount: 30,
    }
  }

  if (activeTier === 'high') {
    return {
      ...meta,
      activeTier: 'high',
      cameraWidth: 1280,
      cameraHeight: 720,
      cameraFps: 30,
      numHands: 2,
      minInferenceIntervalMs: 0,
      preferCpuDelegate: false,
      arMaxDpr: 1.75,
      arGlowMode: 'full',
      studioMaxDpr: 2.0,
      studioEnableBloom: true,
      studioTubeRadialSegments: 12,
      studioParticleCount: 160,
    }
  }

  // medium tier (standard Windows/Mac laptops, mid-range phones & tablets)
  return {
    ...meta,
    activeTier: 'medium',
    cameraWidth: 960,
    cameraHeight: 540,
    cameraFps: 30,
    numHands: 2,
    minInferenceIntervalMs: 0,
    preferCpuDelegate: false,
    arMaxDpr: 1.5,
    arGlowMode: 'medium',
    studioMaxDpr: 1.5,
    studioEnableBloom: true,
    studioTubeRadialSegments: 8,
    studioParticleCount: 80,
  }
}

export function detectDeviceProfile(override: PerfTierOverride = 'auto'): DeviceProfile {
  const meta = probeHardwareMeta()
  const profile = buildProfileForTier(meta, override)
  if (typeof document !== 'undefined') {
    document.documentElement.setAttribute('data-perf-tier', profile.activeTier)
  }
  return profile
}
