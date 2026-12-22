// Serves a guide's files (stored in PocketBase as protected files) through
// this app, after it has checked that the caller owns the guide.

import { HTTPException } from 'hono/http-exception'
import type { Guide } from './guides'
import { pb } from './pb'

// Superuser file tokens are short-lived (a few minutes); reuse one for a minute,
// unless the app has signed in again since: that can invalidate them
let fileToken: { value: string; expires: number; authToken: string } | null = null

async function getFileToken(): Promise<string> {
  if (!fileToken || fileToken.expires < Date.now() || fileToken.authToken !== pb.authStore.token) {
    const value = await pb.files.getToken()
    fileToken = { value, expires: Date.now() + 60_000, authToken: pb.authStore.token }
  }
  return fileToken.value
}

/** A guide's stored file as a stream (for building zips). */
export async function openGuideFile(guide: Guide, filename: string): Promise<ReadableStream<Uint8Array>> {
  const res = await fetch(pb.files.getURL(guide, filename, { token: await getFileToken() }))
  if (!res.ok || !res.body) {
    await res.body?.cancel()
    throw new Error(`File storage returned ${res.status} for ${filename}`)
  }
  return res.body
}

const PASS_THROUGH = ['content-type', 'content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified']

export interface ServeOptions {
  /** The name the browser saves the file as. Defaults to the stored name. */
  downloadName?: string
  /** attachment (download) or inline (view in the browser). */
  disposition?: 'attachment' | 'inline'
  /** A thumbnail size configured on the field, e.g. "480x0". */
  thumb?: string
  /** The client's Range header, for seeking in videos. */
  range?: string
}

export async function serveGuideFile(guide: Guide, filename: string, opts: ServeOptions = {}): Promise<Response> {
  const url = pb.files.getURL(guide, filename, { token: await getFileToken(), thumb: opts.thumb })
  const upstream = await fetch(url, { headers: opts.range ? { Range: opts.range } : {} })
  if (!upstream.ok) {
    await upstream.body?.cancel()
    if (upstream.status === 404) throw new HTTPException(404, { message: 'File not found' })
    throw new HTTPException(502, { message: `File storage returned ${upstream.status}` })
  }

  const headers = new Headers()
  for (const name of PASS_THROUGH) {
    const value = upstream.headers.get(name)
    if (value) headers.set(name, value)
  }
  headers.set('Cache-Control', 'private, max-age=3600')
  // Never guess a type from the content: related files are uploaded by users
  headers.set('X-Content-Type-Options', 'nosniff')
  if (opts.disposition) {
    const name = opts.downloadName ?? filename
    // `filename` is an ASCII fallback for clients that ignore `filename*` (e.g. `curl -OJ`)
    const asciiName = name.replace(/[^\x20-\x7e]|["\\]/g, '_')
    headers.set(
      'Content-Disposition',
      `${opts.disposition}; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(name)}`
    )
  }
  return new Response(upstream.body, { status: upstream.status, headers })
}

/** A stored file's size in bytes, from a HEAD request; 0 if storage doesn't say. */
export async function storedFileSize(guide: Guide, filename: string): Promise<number> {
  const res = await fetch(pb.files.getURL(guide, filename, { token: await getFileToken() }), { method: 'HEAD' })
  return res.ok ? Number(res.headers.get('content-length')) || 0 : 0
}
