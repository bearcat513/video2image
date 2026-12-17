// Request size limits.

import { bodyLimit } from 'hono/body-limit'
import { HTTPException } from 'hono/http-exception'

const MB = 1024 * 1024

/**
 * The largest video people can upload. Uploads are held in memory while they
 * are received and stored, at about 3 times their size (1.5 GB for 500 MB).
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

/**
 * For the routes that accept a video. Use it after the sign-in or API key
 * check. The extra 1 MB leaves room for the other form fields.
 */
export const uploadLimit = limit(MAX_UPLOAD_BYTES + MB, UPLOAD_TOO_LARGE)

/** For ordinary forms that anyone can post, such as sign-in. */
export const formLimit = limit(MB, 'The request is too large.')

/**
 * Bun's own limit for every request. Bun answers these with an empty 413, so
 * it is higher than the upload limit: the middleware above can then explain
 * what went wrong.
 */
export const MAX_REQUEST_BYTES = 16 * 1024 * MB
