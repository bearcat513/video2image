// The request log, stored in the PocketBase `requests` collection.

import { REQUEST_LOG_DAYS } from './limits'
import { pb } from './pb'

export interface RequestLog {
  method: string
  path: string
  query: string | null
  status: number
  durationMs: number
  apiKeyId: string | null
  userId: string | null
  ip: string | null
  userAgent: string | null
}

/** Write a log entry in the background. Failures are printed, never thrown. */
export function logRequest(r: RequestLog): void {
  pb.collection('requests')
    .create({
      method: r.method,
      path: r.path.slice(0, 2000),
      query: r.query?.slice(0, 2000) ?? '',
      status: r.status,
      durationMs: r.durationMs,
      apiKey: r.apiKeyId ?? '',
      user: r.userId ?? '',
      ip: r.ip ?? '',
      userAgent: r.userAgent?.slice(0, 1000) ?? '',
    })
    .catch((err) => console.error('Failed to log request', err))
}

/**
 * Delete log entries older than REQUEST_LOG_DAYS, now and then once a day.
 * Does nothing when REQUEST_LOG_DAYS is 0.
 */
export function startRequestLogCleanup(): void {
  if (REQUEST_LOG_DAYS <= 0) return
  const clean = () =>
    deleteRequestsBefore(new Date(Date.now() - REQUEST_LOG_DAYS * 86_400_000)).then(
      (n) => n > 0 && console.log(`Deleted ${n} request log entries older than ${REQUEST_LOG_DAYS} days`),
      (err) => console.error('Cleaning up the request log failed', err)
    )
  // A minute after startup, so it doesn't compete with the startup work
  setTimeout(clean, 60_000).unref()
  setInterval(clean, 86_400_000).unref()
}

/** Delete entries created before `cutoff`, a page at a time. Returns how many were deleted. */
export async function deleteRequestsBefore(cutoff: Date): Promise<number> {
  const filter = pb.filter('created < {:cutoff}', { cutoff })
  let deleted = 0
  for (;;) {
    const { items } = await pb.collection('requests').getList(1, 200, { filter, fields: 'id', skipTotal: true })
    if (items.length === 0) return deleted
    // A few at a time, so a big backlog doesn't flood PocketBase
    for (let i = 0; i < items.length; i += 10) {
      await Promise.all(items.slice(i, i + 10).map((r) => pb.collection('requests').delete(r.id)))
    }
    deleted += items.length
  }
}
