import type { Context } from 'hono'
import { createMiddleware } from 'hono/factory'
import { HTTPException } from 'hono/http-exception'
import { type ApiKey, keyAllows, verifyApiKey } from './lib/apiKeys'
import { clientIp } from './lib/clientIp'
import { UPLOAD_RATE_LIMIT } from './lib/limits'
import { RateLimiter } from './lib/rateLimit'
import { logRequest } from './lib/requestLog'
import { currentUser, type User } from './lib/session'

export type AppEnv = {
  Variables: {
    /** The owner of everything the request touches: from the API key or the session. */
    userId: string
    apiKey?: ApiKey
    user?: User
  }
}

/**
 * Require an API key, sent as `Authorization: Bearer <key>` or `X-API-Key: <key>`.
 * The key is available as c.get('apiKey') and its owner as c.get('userId').
 */
export const requireApiKey = createMiddleware<AppEnv>(async (c, next) => {
  const auth = c.req.header('Authorization')
  const bearer = auth?.match(/^Bearer\s+(.+)$/i)?.[1]
  const key = (bearer ?? c.req.header('X-API-Key'))?.trim()

  if (!key) {
    throw new HTTPException(401, {
      message: 'Missing API key. Send Authorization: Bearer <key> or X-API-Key: <key>',
    })
  }
  const apiKey = await verifyApiKey(key)
  if (!apiKey) {
    throw new HTTPException(401, { message: 'Invalid, expired or revoked API key' })
  }
  c.set('apiKey', apiKey)
  c.set('userId', apiKey.user)
  if (!keyAllows(apiKey, c.req.method)) {
    throw new HTTPException(403, { message: 'This API key is read-only. Use a key with full access.' })
  }
  await next()
})

/**
 * Require a signed-in user (web UI). Pages redirect to /login; other requests
 * (files, form posts) get 401.
 */
export const requireUser = createMiddleware<AppEnv>(async (c, next) => {
  const user = await currentUser(c)
  if (!user) {
    if (c.req.method === 'GET' && c.req.header('Accept')?.includes('text/html')) {
      const next = c.req.path + new URL(c.req.url).search
      return c.redirect(`/login?next=${encodeURIComponent(next)}`)
    }
    throw new HTTPException(401, { message: 'Sign in first' })
  }
  c.set('user', user)
  c.set('userId', user.id)
  await next()
})

/** Record every request (including rejected ones) in the PocketBase `requests` collection. */
export const trackRequests = createMiddleware<AppEnv>(async (c, next) => {
  const start = performance.now()
  try {
    await next()
  } finally {
    const url = new URL(c.req.url)
    logRequest({
      method: c.req.method,
      path: url.pathname,
      query: url.search ? url.search.slice(1) : null,
      status: c.res.status,
      durationMs: Math.round((performance.now() - start) * 100) / 100,
      apiKeyId: c.get('apiKey')?.id ?? null,
      userId: c.get('userId') ?? null,
      ip: clientIp(c),
      userAgent: c.req.header('User-Agent') ?? null,
    })
  }
})

const uploads = new RateLimiter(UPLOAD_RATE_LIMIT, 60 * 60_000)

/**
 * Count an upload or retry against UPLOAD_RATE_LIMIT per user per hour.
 * Throws a 429 (with Retry-After) when the user is over it.
 */
export function checkUploadRate(c: Context<AppEnv>): void {
  const wait = uploads.hit(c.get('userId'))
  if (wait > 0) {
    c.header('Retry-After', String(wait))
    throw new HTTPException(429, {
      message: `Too many uploads: at most ${UPLOAD_RATE_LIMIT} an hour. Try again in ${formatWait(wait)}.`,
    })
  }
}

/**
 * checkUploadRate() for POST requests. Use it after the API key check and
 * before the body is read, so a rejected upload isn't received first.
 */
export const limitUploads = createMiddleware<AppEnv>(async (c, next) => {
  if (c.req.method === 'POST') checkUploadRate(c)
  await next()
})

/** 75 → "2 minutes" */
export function formatWait(seconds: number): string {
  if (seconds < 60) return `${seconds} second${seconds === 1 ? '' : 's'}`
  const minutes = Math.ceil(seconds / 60)
  return `${minutes} minute${minutes === 1 ? '' : 's'}`
}
