import { Hono, type MiddlewareHandler } from 'hono'
import { cors } from 'hono/cors'
import {
  extractBearerToken,
  getAuthSecret,
  hashPassword,
  signAuthToken,
  validateCredentials,
  verifyAuthToken,
  verifyPassword,
} from './auth'

export interface Env {
  DB?: D1Database
  ALLOWED_ORIGIN?: string
  AUTH_SECRET?: string
}

interface AuthUserContext {
  id: string
  username: string
}

interface AppBindings {
  Bindings: Env
  Variables: {
    authUser: AuthUserContext
  }
}

interface UserRow {
  id: string
  username: string
  password_hash: string
  salt: string
  created_at: string
}

interface SessionRow {
  id: string
  name: string
  strokes_json: string
  stroke_count: number
  user_id?: string | null
  created_at: string
  updated_at: string
}

const CREATE_USERS_TABLE_SQL = `CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  salt TEXT NOT NULL,
  created_at TEXT NOT NULL
)`

const CREATE_SESSIONS_TABLE_SQL = `CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  strokes_json TEXT NOT NULL,
  stroke_count INTEGER NOT NULL DEFAULT 0,
  user_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
)`

const CREATE_UPDATED_INDEX_SQL = `CREATE INDEX IF NOT EXISTS idx_sessions_updated_at ON sessions(updated_at DESC)`
const CREATE_USER_UPDATED_INDEX_SQL = `CREATE INDEX IF NOT EXISTS idx_sessions_user_updated ON sessions(user_id, updated_at DESC)`

let schemaReady = false

async function ensureSchema(db: D1Database): Promise<void> {
  if (schemaReady) return
  await db.batch([db.prepare(CREATE_USERS_TABLE_SQL), db.prepare(CREATE_SESSIONS_TABLE_SQL)])

  // Safely migrate pre-existing D1 sessions table before creating composite user index
  try {
    await db.prepare('ALTER TABLE sessions ADD COLUMN user_id TEXT').run()
  } catch {
    // Column user_id already exists on existing hand-wall-db table
  }

  await db.batch([db.prepare(CREATE_UPDATED_INDEX_SQL), db.prepare(CREATE_USER_UPDATED_INDEX_SQL)])
  schemaReady = true
}

function isAllowedOrigin(origin: string, extraOriginsRaw?: string): boolean {
  if (!origin) return false
  if (
    origin === 'http://localhost:5173' ||
    origin === 'http://127.0.0.1:5173' ||
    origin === 'http://localhost:4173'
  ) {
    return true
  }
  if (/^https:\/\/([a-z0-9-]+\.)+pages\.dev$/i.test(origin)) {
    return true
  }
  if (extraOriginsRaw) {
    const extras = extraOriginsRaw
      .split(',')
      .map((s) => s.trim().replace(/\/$/, ''))
      .filter(Boolean)
    if (extras.includes(origin.replace(/\/$/, ''))) {
      return true
    }
  }
  return false
}

function formatSession(row: SessionRow) {
  let strokes: unknown[] = []
  try {
    const parsed = JSON.parse(row.strokes_json)
    if (Array.isArray(parsed)) strokes = parsed
  } catch {
    strokes = []
  }
  return {
    id: row.id,
    name: row.name,
    strokes,
    stroke_count: row.stroke_count ?? strokes.length,
    created_at: row.created_at,
    updated_at: row.updated_at,
  }
}

const requireAuth: MiddlewareHandler<AppBindings> = async (c, next) => {
  const db = c.env.DB
  if (!db) {
    return c.json({ error: "D1 database binding 'DB' not configured yet" }, 503)
  }
  await ensureSchema(db)

  const token = extractBearerToken(c.req.header('Authorization'))
  if (!token) {
    return c.json({ error: 'Authentication required' }, 401)
  }

  const payload = await verifyAuthToken(token, getAuthSecret(c.env.AUTH_SECRET))
  if (!payload) {
    return c.json({ error: 'Session expired or invalid token' }, 401)
  }

  const user = await db
    .prepare('SELECT id, username FROM users WHERE id = ?')
    .bind(payload.sub)
    .first<{ id: string; username: string }>()

  if (!user) {
    return c.json({ error: 'Account not found' }, 401)
  }

  c.set('authUser', user)
  await next()
}

const app = new Hono<AppBindings>()

app.use('/*', async (c, next) => {
  const corsMiddleware = cors({
    origin: (origin) => (isAllowedOrigin(origin, c.env.ALLOWED_ORIGIN) ? origin : null),
    allowMethods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
    allowHeaders: ['Content-Type', 'Authorization'],
    maxAge: 86400,
  })
  return corsMiddleware(c, next)
})

app.options('/*', (c) => c.body(null, 204))

app.get('/favicon.ico', (c) =>
  c.body(null, 204, { 'Cache-Control': 'public, max-age=86400' })
)

app.use('/api/*', async (c, next) => {
  c.header('Cache-Control', 'no-store')
  await next()
  if (c.res && !c.res.headers.has('Cache-Control')) {
    c.res.headers.set('Cache-Control', 'no-store')
  }
})

app.get('/', (c) => {
  return c.json({
    service: 'HandWall API',
    status: 'ok',
    d1_bound: Boolean(c.env.DB),
    endpoints: [
      '/api/health',
      '/api/auth/register',
      '/api/auth/login',
      '/api/auth/me',
      '/api/auth/logout',
      '/api/sessions',
    ],
  })
})

app.get('/api/health', async (c) => {
  if (c.env.DB) {
    await ensureSchema(c.env.DB)
    return c.json({
      status: 'ok',
      runtime: 'cloudflare-worker',
      database: 'd1',
      schema_ready: schemaReady,
    })
  }
  return c.json({
    status: 'ok',
    runtime: 'cloudflare-worker',
    database: 'not_bound',
    schema_ready: false,
  })
})

// ---- Authentication Routes ----

app.post('/api/auth/register', async (c) => {
  const db = c.env.DB
  if (!db) {
    return c.json({ error: "D1 database binding 'DB' not configured yet" }, 503)
  }
  await ensureSchema(db)

  const body = await c.req.json<{ username?: unknown; password?: unknown }>().catch(() => null)
  const check = validateCredentials(body?.username, body?.password)
  if (!check.ok) {
    return c.json({ error: check.error }, 400)
  }

  const existing = await db
    .prepare('SELECT id FROM users WHERE username = ? COLLATE NOCASE')
    .bind(check.username)
    .first<{ id: string }>()
  if (existing) {
    return c.json({ error: 'Username is already taken' }, 409)
  }

  const id = crypto.randomUUID()
  const now = new Date().toISOString()
  const { saltHex, hashHex } = await hashPassword(check.password)

  try {
    await db
      .prepare(
        'INSERT INTO users (id, username, password_hash, salt, created_at) VALUES (?, ?, ?, ?, ?)'
      )
      .bind(id, check.username, hashHex, saltHex, now)
      .run()
  } catch {
    return c.json({ error: 'Username is already taken' }, 409)
  }

  const token = await signAuthToken(id, check.username, getAuthSecret(c.env.AUTH_SECRET))
  return c.json(
    {
      token,
      user: { id, username: check.username },
    },
    201
  )
})

app.post('/api/auth/login', async (c) => {
  const db = c.env.DB
  if (!db) {
    return c.json({ error: "D1 database binding 'DB' not configured yet" }, 503)
  }
  await ensureSchema(db)

  const body = await c.req.json<{ username?: unknown; password?: unknown }>().catch(() => null)
  const username = typeof body?.username === 'string' ? body.username.trim() : ''
  const password = typeof body?.password === 'string' ? body.password : ''

  if (!username || !password) {
    return c.json({ error: 'Username and password are required' }, 400)
  }

  const user = await db
    .prepare(
      'SELECT id, username, password_hash, salt, created_at FROM users WHERE username = ? COLLATE NOCASE'
    )
    .bind(username)
    .first<UserRow>()

  if (!user) {
    return c.json({ error: 'Invalid username or password' }, 401)
  }

  const valid = await verifyPassword(password, user.salt, user.password_hash)
  if (!valid) {
    return c.json({ error: 'Invalid username or password' }, 401)
  }

  const token = await signAuthToken(user.id, user.username, getAuthSecret(c.env.AUTH_SECRET))
  return c.json({
    token,
    user: { id: user.id, username: user.username },
  })
})

app.get('/api/auth/me', requireAuth, async (c) => {
  const user = c.get('authUser')
  return c.json({ user })
})

app.post('/api/auth/logout', (c) => {
  return c.json({ ok: true })
})

// ---- User-Scoped Saved Sessions CRUD ----

app.get('/api/sessions', requireAuth, async (c) => {
  const db = c.env.DB!
  const user = c.get('authUser')
  const { results } = await db
    .prepare(
      'SELECT id, name, strokes_json, stroke_count, user_id, created_at, updated_at FROM sessions WHERE user_id = ? ORDER BY updated_at DESC'
    )
    .bind(user.id)
    .all<SessionRow>()
  return c.json((results ?? []).map(formatSession))
})

app.post('/api/sessions', requireAuth, async (c) => {
  const db = c.env.DB!
  const user = c.get('authUser')

  const body = await c.req.json<{ name?: unknown; strokes?: unknown }>().catch(() => null)
  if (!body || typeof body.name !== 'string' || !body.name.trim()) {
    return c.json({ error: 'Valid session name is required' }, 400)
  }

  const strokes = Array.isArray(body.strokes) ? body.strokes : []
  const id = crypto.randomUUID()
  const now = new Date().toISOString()
  const name = body.name.trim()
  const strokesJson = JSON.stringify(strokes)
  const strokeCount = strokes.length

  await db
    .prepare(
      'INSERT INTO sessions (id, name, strokes_json, stroke_count, user_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    )
    .bind(id, name, strokesJson, strokeCount, user.id, now, now)
    .run()

  return c.json(
    {
      id,
      name,
      strokes,
      stroke_count: strokeCount,
      created_at: now,
      updated_at: now,
    },
    201
  )
})

app.get('/api/sessions/:id', requireAuth, async (c) => {
  const db = c.env.DB!
  const user = c.get('authUser')
  const id = c.req.param('id')

  const row = await db
    .prepare(
      'SELECT id, name, strokes_json, stroke_count, user_id, created_at, updated_at FROM sessions WHERE id = ? AND user_id = ?'
    )
    .bind(id, user.id)
    .first<SessionRow>()

  if (!row) {
    return c.json({ error: 'Session not found' }, 404)
  }
  return c.json(formatSession(row))
})

app.patch('/api/sessions/:id', requireAuth, async (c) => {
  const db = c.env.DB!
  const user = c.get('authUser')
  const id = c.req.param('id')

  const existing = await db
    .prepare(
      'SELECT id, name, strokes_json, stroke_count, user_id, created_at, updated_at FROM sessions WHERE id = ? AND user_id = ?'
    )
    .bind(id, user.id)
    .first<SessionRow>()

  if (!existing) {
    return c.json({ error: 'Session not found' }, 404)
  }

  const body = await c.req.json<{ name?: unknown; strokes?: unknown }>().catch(() => ({}))
  const nextName =
    typeof (body as { name?: unknown }).name === 'string' && (body as { name: string }).name.trim()
      ? (body as { name: string }).name.trim()
      : existing.name

  const rawStrokes = (body as { strokes?: unknown }).strokes
  const hasStrokesUpdate = Array.isArray(rawStrokes)
  const nextStrokesJson = hasStrokesUpdate ? JSON.stringify(rawStrokes) : existing.strokes_json
  const nextStrokeCount = hasStrokesUpdate ? rawStrokes.length : existing.stroke_count
  const now = new Date().toISOString()

  await db
    .prepare(
      'UPDATE sessions SET name = ?, strokes_json = ?, stroke_count = ?, updated_at = ? WHERE id = ? AND user_id = ?'
    )
    .bind(nextName, nextStrokesJson, nextStrokeCount, now, id, user.id)
    .run()

  return c.json(
    formatSession({
      id,
      name: nextName,
      strokes_json: nextStrokesJson,
      stroke_count: nextStrokeCount,
      user_id: user.id,
      created_at: existing.created_at,
      updated_at: now,
    })
  )
})

app.delete('/api/sessions/:id', requireAuth, async (c) => {
  const db = c.env.DB!
  const user = c.get('authUser')
  const id = c.req.param('id')

  const result = await db
    .prepare('DELETE FROM sessions WHERE id = ? AND user_id = ?')
    .bind(id, user.id)
    .run()
  if ((result.meta?.changes ?? 0) === 0) {
    return c.json({ error: 'Session not found' }, 404)
  }
  return c.json({ deleted: true })
})

export default app
