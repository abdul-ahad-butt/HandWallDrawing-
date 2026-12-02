const PBKDF2_ITERATIONS = 100_000
const TOKEN_TTL_SECONDS = 60 * 60 * 24 * 365 // 365 days for seamless multi-device concurrent sessions
const USERNAME_PATTERN = /^[a-zA-Z0-9_-]{3,32}$/
const FALLBACK_HMAC_SEED = 'handwall-d1-stateless-session-signing-key-v1'

export interface AuthTokenPayload {
  sub: string
  username: string
  jti?: string
  iat: number
  exp: number
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

function hexToBytes(hex: string): Uint8Array<ArrayBuffer> {
  const clean = hex.length % 2 === 0 ? hex : `0${hex}`
  const out = new Uint8Array(new ArrayBuffer(clean.length / 2))
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16) || 0
  }
  return out
}

function base64UrlEncodeBytes(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i])
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

function base64UrlEncodeText(text: string): string {
  return base64UrlEncodeBytes(new TextEncoder().encode(text))
}

function base64UrlDecodeToBytes(input: string): Uint8Array<ArrayBuffer> | null {
  try {
    const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((input.length + 3) % 4)
    const binary = atob(padded)
    const out = new Uint8Array(new ArrayBuffer(binary.length))
    for (let i = 0; i < binary.length; i++) {
      out[i] = binary.charCodeAt(i)
    }
    return out
  } catch {
    return null
  }
}

export function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  }
  return diff === 0
}

export function validateCredentials(
  usernameRaw: unknown,
  passwordRaw: unknown
): { ok: true; username: string; password: string } | { ok: false; error: string } {
  const username = typeof usernameRaw === 'string' ? usernameRaw.trim() : ''
  const password = typeof passwordRaw === 'string' ? passwordRaw : ''

  if (!USERNAME_PATTERN.test(username)) {
    return {
      ok: false,
      error: 'Username must be 3–32 characters using letters, numbers, underscores, or hyphens.',
    }
  }
  if (password.length < 6 || password.length > 128) {
    return {
      ok: false,
      error: 'Password must be at least 6 characters long.',
    }
  }
  return { ok: true, username, password }
}

async function derivePasswordHex(password: string, saltBytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const baseKey = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveBits']
  )
  const derived = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: saltBytes,
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256',
    },
    baseKey,
    256
  )
  return bytesToHex(new Uint8Array(derived))
}

export async function hashPassword(password: string): Promise<{ saltHex: string; hashHex: string }> {
  const saltBytes = new Uint8Array(new ArrayBuffer(16))
  crypto.getRandomValues(saltBytes)
  const hashHex = await derivePasswordHex(password, saltBytes)
  return { saltHex: bytesToHex(saltBytes), hashHex }
}

export async function verifyPassword(
  password: string,
  saltHex: string,
  expectedHashHex: string
): Promise<boolean> {
  const saltBytes = hexToBytes(saltHex)
  const actualHashHex = await derivePasswordHex(password, saltBytes)
  return constantTimeEqual(actualHashHex, expectedHashHex)
}

export function getAuthSecret(envSecret?: string): string {
  const trimmed = envSecret?.trim()
  return trimmed && trimmed.length >= 16 ? trimmed : FALLBACK_HMAC_SEED
}

async function getHmacKey(secret: string, usage: 'sign' | 'verify'): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    [usage]
  )
}

export async function signAuthToken(
  userId: string,
  username: string,
  secret: string
): Promise<string> {
  const nowSec = Math.floor(Date.now() / 1000)
  const payload: AuthTokenPayload = {
    sub: userId,
    username,
    jti: crypto.randomUUID(),
    iat: nowSec,
    exp: nowSec + TOKEN_TTL_SECONDS,
  }
  const headerPart = base64UrlEncodeText(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
  const payloadPart = base64UrlEncodeText(JSON.stringify(payload))
  const signingInput = `${headerPart}.${payloadPart}`
  const key = await getHmacKey(secret, 'sign')
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(signingInput))
  const sigPart = base64UrlEncodeBytes(new Uint8Array(signature))
  return `${signingInput}.${sigPart}`
}

export async function verifyAuthToken(
  token: string,
  secret: string
): Promise<AuthTokenPayload | null> {
  const parts = token.split('.')
  if (parts.length !== 3) return null
  const [headerPart, payloadPart, sigPart] = parts
  const sigBytes = base64UrlDecodeToBytes(sigPart)
  const payloadBytes = base64UrlDecodeToBytes(payloadPart)
  if (!sigBytes || !payloadBytes) return null

  const key = await getHmacKey(secret, 'verify')
  const signingInput = `${headerPart}.${payloadPart}`
  const valid = await crypto.subtle.verify(
    'HMAC',
    key,
    sigBytes,
    new TextEncoder().encode(signingInput)
  )
  if (!valid) return null

  try {
    const parsed = JSON.parse(new TextDecoder().decode(payloadBytes)) as Partial<AuthTokenPayload>
    if (
      typeof parsed.sub !== 'string' ||
      typeof parsed.username !== 'string' ||
      typeof parsed.exp !== 'number'
    ) {
      return null
    }
    if (parsed.exp <= Math.floor(Date.now() / 1000)) {
      return null
    }
    return {
      sub: parsed.sub,
      username: parsed.username,
      iat: typeof parsed.iat === 'number' ? parsed.iat : 0,
      exp: parsed.exp,
    }
  } catch {
    return null
  }
}

export function extractBearerToken(header?: string | null): string | null {
  if (!header) return null
  const match = /^Bearer\s+(.+)$/i.exec(header.trim())
  return match ? match[1].trim() : null
}
