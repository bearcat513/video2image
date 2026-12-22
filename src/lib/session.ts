// Browser sessions for the web UI. Users sign in with their PocketBase `users`
// account; the PocketBase auth token is kept in an httpOnly cookie.

import type { Context } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { ClientResponseError, getTokenPayload, type RecordModel } from 'pocketbase'
import { newClient, pb } from './pb'

export interface User extends RecordModel {
  email: string
  name?: string
}

// The limits of PocketBase's own `users` collection
export const MAX_NAME_LENGTH = 255
export const MIN_PASSWORD_LENGTH = 8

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

/** Change the name shown for a user. Returns the updated user. */
export async function updateName(userId: string, name: string): Promise<User> {
  const user = await pb.collection('users').update<User>(userId, { name })
  // Every session of this user shows the new name right away
  for (const v of verified.values()) if (v.user.id === userId) v.user = user
  return user
}

/**
 * Change a user's password, after checking the current one. PocketBase then
 * rejects all of the user's tokens, so this session gets a new one.
 * Returns what is wrong, or null when the password was changed.
 */
export async function changePassword(c: Context, user: User, current: string, password: string): Promise<string | null> {
  try {
    await newClient().collection('users').authWithPassword(user.email, current)
  } catch (err) {
    if (err instanceof ClientResponseError && err.status === 400) return 'The current password is wrong.'
    throw err
  }
  try {
    await pb.collection('users').update(user.id, { password, passwordConfirm: password })
  } catch (err) {
    // PocketBase's own rules, e.g. { password: { message: 'Must be at least 8 character(s)' } }
    const problem = err instanceof ClientResponseError ? err.response?.data?.password?.message : undefined
    if (problem) return `New password: ${problem}`
    throw err
  }
  for (const [token, v] of verified) if (v.user.id === user.id) verified.delete(token)
  // If this fails, the old cookie no longer works and the next page asks to sign in
  await signIn(c, user.email, password)
  return null
}
