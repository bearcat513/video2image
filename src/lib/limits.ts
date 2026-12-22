// Request size limits.

import { bodyLimit } from 'hono/body-limit'
import { HTTPException } from 'hono/http-exception'

const MB = 1024 * 1024

/**
 * The largest video people can upload. Uploads are streamed to disk (see
 * upload.ts), so this affects disk space and processing time, not memory.
 */
export const MAX_UPLOAD_MB = 512
export const MAX_UPLOAD_BYTES = MAX_UPLOAD_MB * MB

export const UPLOAD_TOO_LARGE =
  `The video is too large: uploads are limited to ${MAX_UPLOAD_MB} MB. ` +
  'Compress it or use a shorter recording, then try again.'

const limit = (maxSize: number, message: string) =>
  bodyLimit({
    maxSize,
    onError: () => {
      throw new HTTPException(413, { message })
    },
  })

/** The largest upload request: 1 MB more than the video, for the other form fields. */
export const MAX_UPLOAD_REQUEST_BYTES = MAX_UPLOAD_BYTES + MB

/** Files people attach to a finished guide (notes, documents, images...). */
export const MAX_RELATED_FILE_MB = 100
export const MAX_RELATED_FILE_BYTES = MAX_RELATED_FILE_MB * MB
/** How many related files a guide may have. */
export const MAX_RELATED_FILES = 20
/** The most related files sent in one request, in all. */
export const MAX_RELATED_UPLOAD_MB = 250

export const MAX_RELATED_REQUEST_BYTES = MAX_RELATED_UPLOAD_MB * MB + MB
export const RELATED_UPLOAD_TOO_LARGE = `Too much at once: send at most ${MAX_RELATED_UPLOAD_MB} MB of files in one upload.`

/** The most a zip can hold without the ZIP64 extension, which zip.ts doesn't write. */
export const MAX_ZIP_BYTES = 4 * 1024 * MB - 1
export const MAX_ZIP_ENTRIES = 65_535

/** For ordinary forms that anyone can post, such as sign-in. */
export const formLimit = limit(MB, 'The request is too large.')

/**
 * Bun's own limit for every request. Bun answers these with an empty 413, so
 * it is higher than the upload limit: the middleware above can then explain
 * what went wrong.
 */
export const MAX_REQUEST_BYTES = 16 * 1024 * MB

// ── Limits set by environment variables ────────────────────────────────────

/** A whole number from the environment; `fallback` when unset or invalid. 0 turns a limit off. */
export function envInt(name: string, fallback: number): number {
  const raw = process.env[name]?.trim()
  if (!raw) return fallback
  const n = Number(raw)
  if (!Number.isInteger(n) || n < 0) {
    console.warn(`Ignoring ${name}=${raw}: expected a whole number, 0 or more. Using ${fallback}.`)
    return fallback
  }
  return n
}

/** How many guides are processed at the same time. */
export const MAX_CONCURRENT_GUIDES = Math.max(1, envInt('MAX_CONCURRENT_GUIDES', 1))

/** The most screenshots one guide may have (0 = no limit). */
export const MAX_FRAMES = envInt('MAX_FRAMES', 2000)

/** Sign-in attempts allowed per IP address per minute (0 = no limit). */
export const LOGIN_RATE_LIMIT = envInt('LOGIN_RATE_LIMIT', 10)

/** Uploads and retries allowed per user per hour (0 = no limit). */
export const UPLOAD_RATE_LIMIT = envInt('UPLOAD_RATE_LIMIT', 30)

/** Storage each user may use, in bytes (0 = no quota, the default). */
export const STORAGE_QUOTA_BYTES = envInt('STORAGE_QUOTA_MB', 0) * MB

/** Days to keep the request log (0 = keep it forever). */
export const REQUEST_LOG_DAYS = envInt('REQUEST_LOG_DAYS', 90)

/** "1.5 GB" */
export function formatBytes(bytes: number): string {
  const units = ['bytes', 'KB', 'MB', 'GB', 'TB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  return unit === 0 ? `${value} ${units[0]}` : `${value.toFixed(value < 10 ? 1 : 0)} ${units[unit]}`
}
