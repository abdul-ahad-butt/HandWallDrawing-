/**
 * 3D One-Euro Filter + jump-spike filter + Chaikin corner-cutting curve smoother.
 */

class LowPassFilter {
  private alpha = 1.0
  private s = 0.0
  private initialized = false

  setAlpha(alpha: number) {
    this.alpha = Math.max(0.0, Math.min(1.0, alpha))
  }

  filter(value: number, alpha?: number): number {
    if (alpha !== undefined) this.setAlpha(alpha)
    if (!this.initialized) {
      this.s = value
      this.initialized = true
      return value
    }
    const result = this.alpha * value + (1.0 - this.alpha) * this.s
    this.s = result
    return result
  }

  get lastValue(): number {
    return this.s
  }

  get isInitialized(): boolean {
    return this.initialized
  }

  reset() {
    this.s = 0.0
    this.initialized = false
  }
}

export class OneEuroFilter {
  public minCutoff: number
  public beta: number
  public dCutoff: number
  private freq: number
  private xFilter = new LowPassFilter()
  private dxFilter = new LowPassFilter()
  private lastTime: number | null = null
  public lastEdx = 0.0

  constructor(minCutoff = 1.6, beta = 0.05, dCutoff = 1.0, freq = 60.0) {
    this.minCutoff = minCutoff
    this.beta = beta
    this.dCutoff = dCutoff
    this.freq = freq
  }

  private static alpha(cutoff: number, freq: number): number {
    const te = 1.0 / Math.max(freq, 1e-3)
    const tau = 1.0 / (2.0 * Math.PI * Math.max(cutoff, 1e-4))
    return 1.0 / (1.0 + tau / te)
  }

  filter(value: number, timestampSec?: number): number {
    const now = timestampSec ?? performance.now() / 1000.0
    if (this.lastTime !== null) {
      const dt = now - this.lastTime
      if (dt > 1e-4) {
        this.freq = 1.0 / dt
      }
    }
    this.lastTime = now

    const dx = this.xFilter.isInitialized
      ? (value - this.xFilter.lastValue) * this.freq
      : 0.0
    const edx = this.dxFilter.filter(dx, OneEuroFilter.alpha(this.dCutoff, this.freq))
    this.lastEdx = Math.abs(edx)

    const cutoff = this.minCutoff + this.beta * this.lastEdx
    return this.xFilter.filter(value, OneEuroFilter.alpha(cutoff, this.freq))
  }

  reset() {
    this.xFilter.reset()
    this.dxFilter.reset()
    this.lastTime = null
    this.lastEdx = 0.0
  }
}

export class OneEuroFilter3D {
  public x: OneEuroFilter
  public y: OneEuroFilter
  public z: OneEuroFilter
  public deadzone: number
  private held: [number, number, number] | null = null

  constructor(
    minCutoff = 1.6,
    beta = 0.05,
    dCutoff = 1.0,
    freq = 60.0,
    deadzone = 0.003
  ) {
    this.x = new OneEuroFilter(minCutoff, beta, dCutoff, freq)
    this.y = new OneEuroFilter(minCutoff, beta, dCutoff, freq)
    this.z = new OneEuroFilter(minCutoff, beta, dCutoff, freq)
    this.deadzone = deadzone
  }

  setParams(minCutoff: number, beta: number, dCutoff = 1.0, deadzone = 0.003) {
    for (const axis of [this.x, this.y, this.z]) {
      axis.minCutoff = minCutoff
      axis.beta = beta
      axis.dCutoff = dCutoff
    }
    this.deadzone = deadzone
  }

  filter(x: number, y: number, z: number, timestampSec?: number): [number, number, number] {
    const ts = timestampSec ?? performance.now() / 1000.0
    const fx = this.x.filter(x, ts)
    const fy = this.y.filter(y, ts)
    const fz = this.z.filter(z, ts)

    if (this.held !== null && this.deadzone > 0) {
      const dist = Math.hypot(fx - this.held[0], fy - this.held[1], fz - this.held[2])
      const speed3d = Math.hypot(this.x.lastEdx, this.y.lastEdx, this.z.lastEdx)
      if (dist < this.deadzone && speed3d < this.deadzone * 12.0) {
        return this.held
      }
    }

    this.held = [fx, fy, fz]
    return this.held
  }

  reset() {
    this.x.reset()
    this.y.reset()
    this.z.reset()
    this.held = null
  }
}

export interface Point2DLike {
  nx: number
  ny: number
}

/**
 * Chaikin corner-cutting curve smoothing preserving exact start & end points.
 */
export function chaikinSmoothPoints<T extends Point2DLike>(points: T[], passes = 2): T[] {
  if (points.length < 3 || passes <= 0) return points
  let cur: T[] = points
  for (let p = 0; p < passes; p++) {
    const next: T[] = [cur[0]]
    for (let i = 0; i < cur.length - 1; i++) {
      const a = cur[i]
      const b = cur[i + 1]
      next.push({
        ...a,
        nx: a.nx * 0.75 + b.nx * 0.25,
        ny: a.ny * 0.75 + b.ny * 0.25,
      })
      next.push({
        ...a,
        nx: a.nx * 0.25 + b.nx * 0.75,
        ny: a.ny * 0.25 + b.ny * 0.75,
      })
    }
    next.push(cur[cur.length - 1])
    cur = next
  }
  return cur
}
