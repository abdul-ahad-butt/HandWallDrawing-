import { Hono } from 'hono'
import { cors } from 'hono/cors'

export interface Env {
  DB?: D1Database
  ALLOWED_ORIGIN?: string
}

interface SessionRow {
  id: string
  name: string
  strokes_json: string
  stroke_count: number
  created_at: string
  updated_at: string
}

const CREATE_TABLE_SQL = `CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  strokes_json TEXT NOT NULL,
  stroke_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
)`

const CREATE_INDEX_SQL = `CREATE INDEX IF NOT EXISTS idx_sessions_updated_at ON sessions(updated_at DESC)`

let schemaReady = false

async function ensureSchema(db: D1Database): Promise<void> {
  if (schemaReady) return
  await db.batch([db.prepare(CREATE_TABLE_SQL), db.prepare(CREATE_INDEX_SQL)])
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

const app = new Hono<{ Bindings: Env }>()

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
    endpoints: ['/api/health', '/api/sessions'],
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

app.get('/api/sessions', async (c) => {
  const db = c.env.DB
  if (!db) {
    return c.json({ error: "D1 database binding 'DB' not configured yet" }, 503)
  }
  await ensureSchema(db)
  const { results } = await db
    .prepare(
      'SELECT id, name, strokes_json, stroke_count, created_at, updated_at FROM sessions ORDER BY updated_at DESC'
    )
    .all<SessionRow>()
  return c.json((results ?? []).map(formatSession))
})

app.post('/api/sessions', async (c) => {
  const db = c.env.DB
  if (!db) {
    return c.json({ error: "D1 database binding 'DB' not configured yet" }, 503)
  }
  await ensureSchema(db)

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
      'INSERT INTO sessions (id, name, strokes_json, stroke_count, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
    )
    .bind(id, name, strokesJson, strokeCount, now, now)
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

app.get('/api/sessions/:id', async (c) => {
  const db = c.env.DB
  if (!db) {
    return c.json({ error: "D1 database binding 'DB' not configured yet" }, 503)
  }
  await ensureSchema(db)

  const id = c.req.param('id')
  const row = await db
    .prepare(
      'SELECT id, name, strokes_json, stroke_count, created_at, updated_at FROM sessions WHERE id = ?'
    )
    .bind(id)
    .first<SessionRow>()

  if (!row) {
    return c.json({ error: 'Session not found' }, 404)
  }
  return c.json(formatSession(row))
})

app.patch('/api/sessions/:id', async (c) => {
  const db = c.env.DB
  if (!db) {
    return c.json({ error: "D1 database binding 'DB' not configured yet" }, 503)
  }
  await ensureSchema(db)

  const id = c.req.param('id')
  const existing = await db
    .prepare(
      'SELECT id, name, strokes_json, stroke_count, created_at, updated_at FROM sessions WHERE id = ?'
    )
    .bind(id)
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
      'UPDATE sessions SET name = ?, strokes_json = ?, stroke_count = ?, updated_at = ? WHERE id = ?'
    )
    .bind(nextName, nextStrokesJson, nextStrokeCount, now, id)
    .run()

  return c.json(
    formatSession({
      id,
      name: nextName,
      strokes_json: nextStrokesJson,
      stroke_count: nextStrokeCount,
      created_at: existing.created_at,
      updated_at: now,
    })
  )
})

app.delete('/api/sessions/:id', async (c) => {
  const db = c.env.DB
  if (!db) {
    return c.json({ error: "D1 database binding 'DB' not configured yet" }, 503)
  }
  await ensureSchema(db)

  const id = c.req.param('id')
  const result = await db.prepare('DELETE FROM sessions WHERE id = ?').bind(id).run()
  if ((result.meta?.changes ?? 0) === 0) {
    return c.json({ error: 'Session not found' }, 404)
  }
  return c.json({ deleted: true })
})

export default app
