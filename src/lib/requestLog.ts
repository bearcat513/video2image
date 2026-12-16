// The request log, stored in the PocketBase `requests` collection.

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
