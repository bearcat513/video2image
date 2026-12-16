// Browser sessions for the web UI. Users sign in with their PocketBase `users`
// account; the PocketBase auth token is kept in an httpOnly cookie.

import type { Context } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { getTokenPayload, type RecordModel } from 'pocketbase'
import { newClient } from './pb'

export interface User extends RecordModel {
  email: string
  name?: string
}

export const SESSION_COOKIE = 'v2i_session'

// A verified token is trusted for this long before PocketBase is asked again.
// This keeps pages with many images from sending PocketBase a request each.
const VERIFY_TTL_MS = 60_000
const verified = new Map<string, { user: User; until: number }>()

function isSecure(c: Context): boolean {
  return new URL(c.req.url).protocol === 'https:' || c.req.header('X-Forwarded-Proto') === 'https'
}

function setSession(c: Context, token: string): void {
  const exp = getTokenPayload(token).exp as number | undefined
  setCookie(c, SESSION_COOKIE, token, {
    path: '/',
    httpOnly: true,
    sameSite: 'Lax',
    secure: isSecure(c),
    expires: exp ? new Date(exp * 1000) : undefined,
  })
}

/** Sign in with email and password. Returns the user, or null if they're wrong. */
export async function signIn(c: Context, email: string, password: string): Promise<User | null> {
  const client = newClient()
  try {
    const { token, record } = await client.collection('users').authWithPassword<User>(email, password)
    setSession(c, token)
    verified.set(token, { user: record, until: Date.now() + VERIFY_TTL_MS })
    return record
  } catch {
    return null
  }
}

export function signOut(c: Context): void {
  const token = getCookie(c, SESSION_COOKIE)
  if (token) verified.delete(token)
  deleteCookie(c, SESSION_COOKIE, { path: '/', secure: isSecure(c) })
}

/**
 * The signed-in user, or null. PocketBase verifies the token (and issues a
 * fresh one, which replaces the cookie) at most once a minute per token.
 */
export async function currentUser(c: Context): Promise<User | null> {
  const token = getCookie(c, SESSION_COOKIE)
  if (!token) return null

  const now = Date.now()
  const hit = verified.get(token)
  if (hit && hit.until > now) return hit.user

  verified.delete(token)
  for (const [t, v] of verified) if (v.until <= now) verified.delete(t)

  const client = newClient()
  client.authStore.save(token)
  if (!client.authStore.isValid) {
    signOut(c)
    return null
  }
  try {
    const { token: fresh, record } = await client.collection('users').authRefresh<User>()
    verified.set(fresh, { user: record, until: now + VERIFY_TTL_MS })
    // Requests already in flight with the old token can still use it briefly
    verified.set(token, { user: record, until: now + VERIFY_TTL_MS })
    setSession(c, fresh)
    return record
  } catch {
    signOut(c)
    return null
  }
}
