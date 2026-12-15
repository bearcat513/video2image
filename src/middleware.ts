import { HTTPException } from 'hono/http-exception'
import { createMiddleware } from 'hono/factory'
import { type ApiKey, logRequest, verifyApiKey } from './lib/db'

export type AppEnv = {
  Variables: { apiKey?: ApiKey }
}

/**
 * Require an API key, sent as `Authorization: Bearer <key>` or `X-API-Key: <key>`.
 * The matching key is available to handlers as c.get('apiKey').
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
  const apiKey = verifyApiKey(key)
  if (!apiKey) {
    throw new HTTPException(401, { message: 'Invalid or revoked API key' })
  }
  c.set('apiKey', apiKey)
  await next()
})

/** Record every request (including rejected ones) in the SQLite `requests` table. */
export const trackRequests = createMiddleware<AppEnv>(async (c, next) => {
  const start = performance.now()
  try {
    await next()
  } finally {
    const url = new URL(c.req.url)
    try {
      logRequest({
        method: c.req.method,
        path: url.pathname,
        query: url.search ? url.search.slice(1) : null,
        status: c.res.status,
        durationMs: Math.round((performance.now() - start) * 100) / 100,
        apiKeyId: c.get('apiKey')?.id ?? null,
        ip:
          c.req.header('X-Forwarded-For')?.split(',')[0]?.trim() ??
          (c.env as { requestIP?: (r: Request) => { address: string } | null } | undefined)
            ?.requestIP?.(c.req.raw)?.address ??
          null,
        userAgent: c.req.header('User-Agent') ?? null,
      })
    } catch (err) {
      console.error('Failed to log request', err)
    }
  }
})
