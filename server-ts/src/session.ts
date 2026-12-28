/**
 * Signed HTTP cookie session middleware matching Python Starlette SessionMiddleware:
 * cookie name "iwanttowatch_session", 30-day Max-Age, HttpOnly, SameSite=Lax.
 */

import crypto from 'node:crypto'
import type { Context, MiddlewareHandler } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'

export const SESSION_COOKIE_NAME = 'iwanttowatch_session'
export const SESSION_MAX_AGE_SECONDS = 30 * 24 * 3600

export interface SessionData {
  user_id?: number
  child_id?: number
}

interface SignedPayload {
  d: SessionData
  exp: number
}

export interface SessionStore {
  data: SessionData
  setUserId(userId: number): void
  setChildId(childId: number | undefined): void
  clear(): void
  readonly dirty: boolean
  readonly cleared: boolean
}

function sign(encoded: string, key: Buffer): string {
  return crypto.createHmac('sha256', key).update(encoded).digest('base64url')
}

export function encodeSessionCookie(data: SessionData, secretKey: string, nowMs = Date.now()): string {
  const key = crypto.createHash('sha256').update(`iwanttowatch:session:v1:${secretKey}`).digest()
  const payload: SignedPayload = {
    d: data,
    exp: Math.floor(nowMs / 1000) + SESSION_MAX_AGE_SECONDS,
  }
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
  const sig = sign(encoded, key)
  return `${encoded}.${sig}`
}

export function decodeSessionCookie(
  raw: string | undefined,
  secretKey: string,
  nowMs = Date.now(),
): SessionData | null {
  if (!raw) return null
  const dot = raw.indexOf('.')
  if (dot <= 0) return null
  const encoded = raw.slice(0, dot)
  const providedSig = raw.slice(dot + 1)
  if (!providedSig) return null

  const key = crypto.createHash('sha256').update(`iwanttowatch:session:v1:${secretKey}`).digest()
  const expectedSig = sign(encoded, key)
  const a = Buffer.from(providedSig, 'utf8')
  const b = Buffer.from(expectedSig, 'utf8')
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return null
  }

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as SignedPayload
    if (!parsed || typeof parsed !== 'object' || typeof parsed.exp !== 'number') return null
    if (parsed.exp < Math.floor(nowMs / 1000)) return null
    const d = parsed.d
    if (!d || typeof d !== 'object') return {}
    const out: SessionData = {}
    if (typeof d.user_id === 'number' && Number.isInteger(d.user_id)) out.user_id = d.user_id
    if (typeof d.child_id === 'number' && Number.isInteger(d.child_id)) out.child_id = d.child_id
    return out
  } catch {
    return null
  }
}

const SESSION_CTX_KEY = 'iwanttowatch_session_store'

export function getSession(c: Context): SessionStore {
  const store = c.get(SESSION_CTX_KEY) as SessionStore | undefined
  if (!store) {
    throw new Error('Session middleware is not mounted')
  }
  return store
}

export function sessionMiddleware(secretKey: string): MiddlewareHandler {
  return async (c, next) => {
    const existing = decodeSessionCookie(getCookie(c, SESSION_COOKIE_NAME), secretKey)
    const state: SessionData = existing ? { ...existing } : {}
    let dirty = false
    let cleared = false

    const store: SessionStore = {
      get data() {
        return state
      },
      setUserId(userId: number) {
        state.user_id = userId
        delete state.child_id
        dirty = true
        cleared = false
      },
      setChildId(childId: number | undefined) {
        if (childId === undefined) {
          if (state.child_id !== undefined) {
            delete state.child_id
            dirty = true
          }
        } else {
          state.child_id = childId
          dirty = true
          cleared = false
        }
      },
      clear() {
        delete state.user_id
        delete state.child_id
        dirty = true
        cleared = true
      },
      get dirty() {
        return dirty
      },
      get cleared() {
        return cleared
      },
    }

    c.set(SESSION_CTX_KEY, store)
    await next()

    if (cleared) {
      deleteCookie(c, SESSION_COOKIE_NAME, {
        path: '/',
        httpOnly: true,
        sameSite: 'Lax',
      })
    } else if (dirty) {
      setCookie(c, SESSION_COOKIE_NAME, encodeSessionCookie(state, secretKey), {
        path: '/',
        maxAge: SESSION_MAX_AGE_SECONDS,
        httpOnly: true,
        sameSite: 'Lax',
      })
    }
  }
}
