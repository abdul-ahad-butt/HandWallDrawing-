import type {
  Session,
  Stroke3D,
  StrokeKind,
  TextStamp,
  TrackingSettings,
} from '@/types/handwall'

const DEFAULT_PROD_API = 'https://handwalldrawing.ahad35738.workers.dev'
const API_BASE = (
  import.meta.env.VITE_API_BASE_URL ||
  (import.meta.env.PROD ? DEFAULT_PROD_API : '')
).replace(/\/$/, '')

const AUTH_TOKEN_KEY = 'handwall_auth_token_v1'
const LOCAL_SESSIONS_PREFIX = 'handwall_local_sessions_v2'

export interface AuthUser {
  id: string
  username: string
}

export type AuthResult =
  | { ok: true; user: AuthUser; token: string }
  | { ok: false; error: string }

let activeLocalUserId = 'guest'
let unauthorizedHandler: (() => void) | null = null

export function setLocalSessionScope(userId: string | null) {
  activeLocalUserId = userId || 'guest'
}

export function setUnauthorizedHandler(handler: (() => void) | null) {
  unauthorizedHandler = handler
}

export function getStoredAuthToken(): string | null {
  try {
    return localStorage.getItem(AUTH_TOKEN_KEY)
  } catch {
    return null
  }
}

export function setStoredAuthToken(token: string | null): void {
  try {
    if (token) {
      localStorage.setItem(AUTH_TOKEN_KEY, token)
    } else {
      localStorage.removeItem(AUTH_TOKEN_KEY)
    }
  } catch {
    // private browsing or storage disabled
  }
}

function getLocalSessionsKey(): string {
  return `${LOCAL_SESSIONS_PREFIX}_${activeLocalUserId}`
}

function isLocalhost(): boolean {
  if (typeof window === 'undefined') return true
  return ['localhost', '127.0.0.1', '::1'].includes(window.location.hostname)
}

function shouldUseRemoteApi(): boolean {
  return Boolean(API_BASE) || isLocalhost()
}

function normalizeSessionPayload(rawList: unknown): {
  strokes: Stroke3D[]
  textStamps: TextStamp[]
} {
  let list: unknown = rawList
  if (typeof rawList === 'string') {
    try {
      list = JSON.parse(rawList)
    } catch {
      return { strokes: [], textStamps: [] }
    }
  }
  if (!Array.isArray(list)) return { strokes: [], textStamps: [] }

  const strokes: Stroke3D[] = []
  const textStamps: TextStamp[] = []

  list.forEach((s: any, idx: number) => {
    const idStr = String(s?.id ?? '')
    if (s?.text_stamp || idStr.startsWith('__handwall_text_stamp__')) {
      const ts = s?.text_stamp ?? {}
      const pt = Array.isArray(s?.points) && s.points[0] ? s.points[0] : {}
      textStamps.push({
        id: String(ts.id ?? idStr.replace('__handwall_text_stamp__', '')),
        text: String(ts.text ?? ''),
        color: String(ts.color ?? s?.color ?? '#00F0FF'),
        x: Number(ts.x ?? pt.x ?? 0),
        y: Number(ts.y ?? pt.y ?? 0),
        z: Number(ts.z ?? pt.z ?? 0),
        nx: Number(ts.nx ?? pt.nx ?? 0.5),
        ny: Number(ts.ny ?? pt.ny ?? 0.35),
        fontSize: Number(ts.fontSize ?? s?.brush_size ?? 0.32),
        createdAt: Number(ts.createdAt ?? s?.created_at ?? Date.now()),
      })
      return
    }

    const kindRaw = s?.kind ?? s?.strokeKind
    const strokeKind: StrokeKind =
      kindRaw === 'sketch' || kindRaw === 'color' ? kindRaw : 'neon'

    strokes.push({
      id: idStr || `stroke-${Date.now()}-${idx}`,
      color: String(s?.color ?? '#00F0FF'),
      strokeKind,
      points: Array.isArray(s?.points)
        ? s.points.map((p: any) => ({
            x: Number(p?.x ?? 0),
            y: Number(p?.y ?? 0),
            z: Number(p?.z ?? 0),
            ...(typeof p?.nx === 'number' ? { nx: p.nx } : {}),
            ...(typeof p?.ny === 'number' ? { ny: p.ny } : {}),
            ...(typeof p?.v === 'number' ? { v: p.v } : {}),
          }))
        : [],
      brushSize: Number(s?.brushSize ?? s?.brush_size ?? 0.022),
      createdAt: Number(s?.createdAt ?? s?.created_at ?? Date.now()),
    })
  })

  return { strokes, textStamps }
}

function normalizeSession(raw: any): Session {
  const { strokes, textStamps: parsedStamps } = normalizeSessionPayload(
    raw?.strokes ?? raw?.strokes_json ?? []
  )
  const explicitStamps = Array.isArray(raw?.textStamps) ? raw.textStamps : []
  const textStamps = explicitStamps.length > 0 ? explicitStamps : parsedStamps
  return {
    id: raw?.id ?? `local-${Date.now()}`,
    name: String(raw?.name ?? 'Untitled Artwork'),
    strokes,
    textStamps,
    stroke_count: Number(raw?.stroke_count ?? strokes.length),
    created_at: raw?.created_at ?? Date.now(),
    updated_at: raw?.updated_at ?? Date.now(),
  }
}

function readLocalSessions(): Session[] {
  try {
    const raw = localStorage.getItem(getLocalSessionsKey())
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.map(normalizeSession) : []
  } catch {
    return []
  }
}

function writeLocalSessions(sessions: Session[]): void {
  try {
    localStorage.setItem(getLocalSessionsKey(), JSON.stringify(sessions))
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
    const timeoutId = window.setTimeout(() => controller.abort(), 8500)
    try {
      const headers = new Headers(init?.headers || {})
      const token = getStoredAuthToken()
      if (token && !headers.has('Authorization')) {
        headers.set('Authorization', `Bearer ${token}`)
      }
      const res = await fetch(url, {
        ...init,
        headers,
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

async function fetchJsonSafe(
  path: string,
  init?: RequestInit,
  notify401 = true
): Promise<any | null> {
  if (!shouldUseRemoteApi()) return null
  try {
    const res = await fetchWithRetry(`${API_BASE}${path}`, init, 2)
    if (res.status === 401 && notify401) {
      setStoredAuthToken(null)
      unauthorizedHandler?.()
      return null
    }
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

  async authRegister(username: string, password: string): Promise<AuthResult> {
    if (!shouldUseRemoteApi()) {
      return { ok: false, error: 'Authentication API endpoint is not configured.' }
    }
    try {
      const res = await fetchWithRetry(
        `${API_BASE}/api/auth/register`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username, password }),
        },
        1
      )
      const data = await res.json().catch(() => ({}))
      if (!res.ok || !data?.token || !data?.user) {
        return {
          ok: false,
          error: typeof data?.error === 'string' ? data.error : 'Registration failed.',
        }
      }
      setStoredAuthToken(data.token)
      setLocalSessionScope(data.user.id)
      return { ok: true, user: data.user, token: data.token }
    } catch {
      return { ok: false, error: 'Unable to reach HandWall server. Please try again.' }
    }
  },

  async authLogin(username: string, password: string): Promise<AuthResult> {
    if (!shouldUseRemoteApi()) {
      return { ok: false, error: 'Authentication API endpoint is not configured.' }
    }
    try {
      const res = await fetchWithRetry(
        `${API_BASE}/api/auth/login`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username, password }),
        },
        1
      )
      const data = await res.json().catch(() => ({}))
      if (!res.ok || !data?.token || !data?.user) {
        return {
          ok: false,
          error: typeof data?.error === 'string' ? data.error : 'Invalid username or password.',
        }
      }
      setStoredAuthToken(data.token)
      setLocalSessionScope(data.user.id)
      return { ok: true, user: data.user, token: data.token }
    } catch {
      return { ok: false, error: 'Unable to reach HandWall server. Please try again.' }
    }
  },

  async authMe(): Promise<AuthUser | null> {
    const token = getStoredAuthToken()
    if (!token || !shouldUseRemoteApi()) return null
    try {
      const res = await fetchWithRetry(`${API_BASE}/api/auth/me`, { method: 'GET' }, 1)
      if (!res.ok) {
        if (res.status === 401) setStoredAuthToken(null)
        return null
      }
      const data = await res.json().catch(() => null)
      if (data?.user?.id && data?.user?.username) {
        setLocalSessionScope(data.user.id)
        return data.user as AuthUser
      }
      return null
    } catch {
      return null
    }
  },

  async authLogout(): Promise<void> {
    try {
      await fetchJsonSafe('/api/auth/logout', { method: 'POST' }, false)
    } finally {
      setStoredAuthToken(null)
      setLocalSessionScope('guest')
    }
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

  async createSession(
    name: string,
    strokes: Stroke3D[],
    textStamps: TextStamp[] = []
  ): Promise<{ session: Session; source: 'api' | 'local' }> {
    const serializedItems = [
      ...strokes.map((s) => ({
        id: s.id,
        color: s.color,
        kind: s.strokeKind ?? 'neon',
        points: s.points,
        brush_size: s.brushSize,
        created_at: s.createdAt,
      })),
      ...textStamps.map((stamp) => ({
        id: `__handwall_text_stamp__${stamp.id}`,
        color: stamp.color,
        points: [{ x: stamp.x, y: stamp.y, z: stamp.z, nx: stamp.nx, ny: stamp.ny }],
        brush_size: stamp.fontSize,
        created_at: stamp.createdAt,
        text_stamp: stamp,
      })),
    ]
    const payload = {
      name,
      strokes: serializedItems,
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
      textStamps,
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
    return await fetchJsonSafe('/api/settings', undefined, false)
  },

  async patchSettings(payload: Record<string, number | boolean>): Promise<void> {
    if (!isLocalhost() || import.meta.env.PROD) return
    await fetchJsonSafe(
      '/api/settings',
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
      false
    )
  },

  async controlLocalCamera(action: 'start' | 'stop'): Promise<boolean> {
    if (!isLocalhost() || import.meta.env.PROD) return false
    const res = await fetchJsonSafe(`/api/camera/${action}`, { method: 'POST' }, false)
    return Boolean(res)
  },
}
