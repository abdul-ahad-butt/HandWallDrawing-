import type { Session, Stroke3D, TrackingSettings } from '@/types/handwall'

const DEFAULT_PROD_API = 'https://handwalldrawing.ahad35738.workers.dev'
const API_BASE = (
  import.meta.env.VITE_API_BASE_URL ||
  (import.meta.env.PROD ? DEFAULT_PROD_API : '')
).replace(/\/$/, '')
const LOCAL_SESSIONS_KEY = 'handwall_local_sessions_v1'

function isLocalhost(): boolean {
  if (typeof window === 'undefined') return true
  return ['localhost', '127.0.0.1', '::1'].includes(window.location.hostname)
}

function shouldUseRemoteApi(): boolean {
  // On static hosts (*.pages.dev) with no VITE_API_BASE_URL set, skip /api fetches that return SPA HTML
  return Boolean(API_BASE) || isLocalhost()
}

function normalizeStrokes(raw: unknown): Stroke3D[] {
  let list: unknown = raw
  if (typeof raw === 'string') {
    try {
      list = JSON.parse(raw)
    } catch {
      return []
    }
  }
  if (!Array.isArray(list)) return []
  return list.map((s: any, idx: number) => ({
    id: String(s?.id ?? `stroke-${Date.now()}-${idx}`),
    color: String(s?.color ?? '#00F0FF'),
    points: Array.isArray(s?.points)
      ? s.points.map((p: any) => ({
          x: Number(p?.x ?? 0),
          y: Number(p?.y ?? 0),
          z: Number(p?.z ?? 0),
          ...(typeof p?.nx === 'number' ? { nx: p.nx } : {}),
          ...(typeof p?.ny === 'number' ? { ny: p.ny } : {}),
        }))
      : [],
    brushSize: Number(s?.brushSize ?? s?.brush_size ?? 0.022),
    createdAt: Number(s?.createdAt ?? s?.created_at ?? Date.now()),
  }))
}

function normalizeSession(raw: any): Session {
  const strokes = normalizeStrokes(raw?.strokes ?? raw?.strokes_json ?? [])
  return {
    id: raw?.id ?? `local-${Date.now()}`,
    name: String(raw?.name ?? 'Untitled Artwork'),
    strokes,
    stroke_count: Number(raw?.stroke_count ?? strokes.length),
    created_at: raw?.created_at ?? Date.now(),
    updated_at: raw?.updated_at ?? Date.now(),
  }
}

function readLocalSessions(): Session[] {
  try {
    const raw = localStorage.getItem(LOCAL_SESSIONS_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.map(normalizeSession) : []
  } catch {
    return []
  }
}

function writeLocalSessions(sessions: Session[]): void {
  try {
    localStorage.setItem(LOCAL_SESSIONS_KEY, JSON.stringify(sessions))
  } catch {
    // quota full or private browsing
  }
}

async function fetchWithRetry(
  url: string,
  init?: RequestInit,
  retries = 2
): Promise<Response> {
  let lastError: unknown = null
  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController()
    const timeoutId = window.setTimeout(() => controller.abort(), 8000)
    try {
      const res = await fetch(url, {
        ...init,
        cache: 'no-store',
        signal: controller.signal,
      })
      window.clearTimeout(timeoutId)
      return res
    } catch (err) {
      window.clearTimeout(timeoutId)
      lastError = err
      if (attempt < retries) {
        await new Promise((resolve) => window.setTimeout(resolve, 350))
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error('Network request failed')
}

async function fetchJsonSafe(path: string, init?: RequestInit): Promise<any | null> {
  if (!shouldUseRemoteApi()) return null
  try {
    const res = await fetchWithRetry(`${API_BASE}${path}`, init, 2)
    if (!res.ok) return null
    const ct = res.headers.get('content-type') || ''
    if (!ct.includes('application/json')) return null
    return await res.json()
  } catch {
    return null
  }
}

export const apiClient = {
  getApiBase(): string {
    return API_BASE
  },

  async listSessions(): Promise<Session[]> {
    const remote = await fetchJsonSafe('/api/sessions')
    if (Array.isArray(remote)) {
      const normalized = remote.map(normalizeSession)
      writeLocalSessions(normalized)
      return normalized
    }
    return readLocalSessions()
  },

  async createSession(name: string, strokes: Stroke3D[]): Promise<{ session: Session; source: 'api' | 'local' }> {
    const payload = {
      name,
      strokes: strokes.map((s) => ({
        id: s.id,
        color: s.color,
        points: s.points,
        brush_size: s.brushSize,
        created_at: s.createdAt,
      })),
    }
    const remote = await fetchJsonSafe('/api/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
    if (remote && remote.id !== undefined) {
      const saved = normalizeSession(remote)
      const current = readLocalSessions().filter((s) => String(s.id) !== String(saved.id))
      writeLocalSessions([saved, ...current])
      return { session: saved, source: 'api' }
    }

    const now = new Date().toISOString()
    const localSession: Session = {
      id: `local-${Date.now()}`,
      name,
      strokes,
      stroke_count: strokes.length,
      created_at: now,
      updated_at: now,
    }
    writeLocalSessions([localSession, ...readLocalSessions()])
    return { session: localSession, source: 'local' }
  },

  async renameSession(id: string | number, name: string): Promise<boolean> {
    const remote = await fetchJsonSafe(`/api/sessions/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    })
    const local = readLocalSessions().map((s) =>
      String(s.id) === String(id) ? { ...s, name, updated_at: new Date().toISOString() } : s
    )
    writeLocalSessions(local)
    return Boolean(remote) || true
  },

  async deleteSession(id: string | number): Promise<void> {
    await fetchJsonSafe(`/api/sessions/${id}`, { method: 'DELETE' })
    const remaining = readLocalSessions().filter((s) => String(s.id) !== String(id))
    writeLocalSessions(remaining)
  },

  async getSettings(): Promise<Partial<TrackingSettings> | null> {
    if (!isLocalhost() || import.meta.env.PROD) return null
    return await fetchJsonSafe('/api/settings')
  },

  async patchSettings(payload: Record<string, number | boolean>): Promise<void> {
    if (!isLocalhost() || import.meta.env.PROD) return
    await fetchJsonSafe('/api/settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
  },

  async controlLocalCamera(action: 'start' | 'stop'): Promise<boolean> {
    if (!isLocalhost() || import.meta.env.PROD) return false
    const res = await fetchJsonSafe(`/api/camera/${action}`, { method: 'POST' })
    return Boolean(res)
  },
}
