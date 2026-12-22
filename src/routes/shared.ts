// What the API (routes/guides.ts), the web UI (routes/web.tsx) and share
// pages (routes/share.tsx) have in common: starting and retrying guides, the
// file downloads and the progress stream. Each route only checks access and
// reads its parameters.

import { z } from '@hono/zod-openapi'
import type { Context } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { streamSSE } from 'hono/streaming'
import { ClientResponseError } from 'pocketbase'
import { onGuide, onQueueMoved } from '../lib/events'
import { serveGuideFile } from '../lib/files'
import {
  addRelatedFiles,
  createGuide,
  deleteGuide,
  frameLimitProblem,
  getGuideById,
  type Guide,
  type GuideMode,
  isRunning,
  MAX_DESCRIPTION_LENGTH,
  MAX_TAG_LENGTH,
  MAX_TAGS,
  normalizeTags,
  relatedFileLabel,
  removeRelatedFile,
  resetForRetry,
  saveGuideDetails,
  storageUsed,
  transcriptFile,
} from '../lib/guides'
import {
  formatBytes,
  MAX_RELATED_FILE_BYTES,
  MAX_RELATED_FILE_MB,
  MAX_RELATED_FILES,
  MAX_RELATED_REQUEST_BYTES,
  MAX_UPLOAD_REQUEST_BYTES,
  RELATED_UPLOAD_TOO_LARGE,
  STORAGE_QUOTA_BYTES,
  UPLOAD_TOO_LARGE,
} from '../lib/limits'
import { CommandError, missingDependencies, probeVideo, type VideoInfo } from '../lib/media'
import { presentGuide } from '../lib/present'
import { kickQueue, queuePosition } from '../lib/queue'
import { type ReceivedFile, type ReceivedForm, receiveForm } from '../lib/upload'
import { ensureWebhookSettings, webhookUrlProblem } from '../lib/webhooks'
import { guideZipResponse } from '../lib/zip'

/** PocketBase record ids: 15 lowercase letters and digits. */
export const recordId = z.string().regex(/^[a-z0-9]{15}$/, 'Invalid id')

export const transcriptFormat = z.enum(['txt', 'srt', 'vtt', 'json']).default('txt')

/** A related file's stored name in a URL. */
export const relatedFileName = z.string().regex(/^[\w.-]{1,255}$/, 'Invalid file name')

/** A 1-based screenshot number in a URL. */
export const frameIndex = z.coerce.number().int().min(1)

// ── Receiving files ────────────────────────────────────────────────────────

/** Receive a form with a video, pass it to `use`, then delete the temporary file. */
export function withVideoForm<T>(c: Context, use: (form: ReceivedForm) => Promise<T>): Promise<T> {
  return withForm(c, { field: 'video', maxFiles: 1, maxBytes: MAX_UPLOAD_REQUEST_BYTES, tooLarge: UPLOAD_TOO_LARGE }, use)
}

/** Receive a form with related files, pass it to `use`, then delete the temporary files. */
export function withRelatedFilesForm<T>(c: Context, use: (form: ReceivedForm) => Promise<T>): Promise<T> {
  return withForm(
    c,
    { field: 'files', maxFiles: MAX_RELATED_FILES, maxBytes: MAX_RELATED_REQUEST_BYTES, tooLarge: RELATED_UPLOAD_TOO_LARGE },
    use
  )
}

async function withForm<T>(
  c: Context,
  opts: Parameters<typeof receiveForm>[1],
  use: (form: ReceivedForm) => Promise<T>
): Promise<T> {
  const form = await receiveForm(c, opts)
  try {
    return await use(form)
  } finally {
    await form.dispose()
  }
}

// ── Starting and retrying ──────────────────────────────────────────────────

/** Validate, store and queue an upload. Throws HTTPException with a message for users. */
export async function startGuide(
  userId: string,
  video: ReceivedFile,
  { interval, mode, callbackUrl }: { interval: number; mode: GuideMode; callbackUrl?: string }
): Promise<Guide> {
  const missing = missingDependencies()
  if (missing.length > 0) {
    throw new HTTPException(503, { message: `Missing required tools on the server: ${missing.join(', ')}` })
  }
  if (video.size === 0) throw new HTTPException(400, { message: 'video is empty' })

  if (callbackUrl) {
    const problem = webhookUrlProblem(callbackUrl)
    if (problem) throw new HTTPException(400, { message: problem })
  }

  await checkQuota(userId, video.size, 'this video is')

  let info: VideoInfo
  try {
    info = await probeVideo(video.path)
  } catch (err) {
    if (err instanceof CommandError) throw new HTTPException(400, { message: err.message })
    throw err
  }
  const tooMany = frameLimitProblem(info.durationSeconds, interval)
  if (tooMany) throw new HTTPException(400, { message: tooMany })

  // The signing secret exists before the first webhook is sent, so it can be looked up in the UI
  if (callbackUrl) await ensureWebhookSettings(userId)

  let guide: Guide
  try {
    guide = await createGuide({ userId, video, info, interval, mode, callbackUrl })
  } catch (err) {
    if (!(err instanceof ClientResponseError)) throw err
    // The full error (PocketBase's own log has the storage backend's reason)
    console.error('Saving the upload failed:', err.status, err.url, JSON.stringify(err.response))
    throw uploadFailure(err, 'the video')
  }
  kickQueue()
  return guide
}

/** Throws 413 if adding `bytes` would take the user over their storage quota. */
async function checkQuota(userId: string, bytes: number, what: string): Promise<void> {
  if (STORAGE_QUOTA_BYTES <= 0) return
  const used = await storageUsed(userId)
  if (used + bytes > STORAGE_QUOTA_BYTES) {
    throw new HTTPException(413, {
      message:
        `Not enough storage left: you are using ${formatBytes(used)} of ${formatBytes(STORAGE_QUOTA_BYTES)}, ` +
        `and ${what} ${formatBytes(bytes)}. Delete some guides, then try again.`,
    })
  }
}

/** Turn PocketBase's answer to storing an upload into a status and a message for the user. */
export function uploadFailure(err: ClientResponseError, what: string): HTTPException {
  if (err.status === 0) {
    return new HTTPException(503, { message: "Saving the upload failed: the server couldn't reach its database (PocketBase). Try again later." })
  }
  if (err.status === 413) {
    return new HTTPException(413, { message: `Saving the upload failed: ${what} is too large for storage.` })
  }
  // Per-field validation errors, e.g. { video: { message: 'file too large' } }: a problem with the upload
  const fields = Object.entries((err.response?.data ?? {}) as Record<string, { message?: string }>)
    .map(([field, e]) => `${field}: ${e?.message ?? 'invalid'}`)
  if (fields.length > 0) {
    return new HTTPException(400, { message: `Saving the upload failed: storage rejected it (${fields.join('; ')}).` })
  }
  // Otherwise the file storage itself failed (e.g. S3 denied the write): a server problem
  return new HTTPException(502, {
    message:
      'Saving the upload failed: the file storage rejected it. ' +
      `This is a problem with the server's storage, not ${what}; whoever runs the server should check ` +
      "PocketBase's file storage settings and logs.",
  })
}

/** Put a failed guide back in the queue. */
export async function retryGuide(guide: Guide): Promise<Guide> {
  if (guide.status !== 'failed') {
    throw new HTTPException(409, { message: `Guide is ${guide.status}; only failed guides can be retried` })
  }
  if (!guide.video) {
    throw new HTTPException(409, { message: 'The uploaded video is no longer stored; upload it again instead' })
  }
  const queued = await resetForRetry(guide)
  kickQueue()
  return queued
}

export async function removeGuide(guide: Guide): Promise<void> {
  if (isRunning(guide)) throw new HTTPException(409, { message: 'Guide is still processing' })
  await deleteGuide(guide.id)
}

// ── Details added after processing ────────────────────────────────────────

export interface DetailsInput {
  /** Undefined: unchanged; '' clears it. */
  description?: string
  /** Undefined: unchanged; [] clears them. */
  tags?: string[]
}

/** Save the description and tags of a completed guide. Throws HTTPException with a message for users. */
export async function updateDetails(guide: Guide, input: DetailsInput): Promise<Guide> {
  requireCompleted(guide, 'adding details is')
  const description = input.description?.trim()
  if (description !== undefined && description.length > MAX_DESCRIPTION_LENGTH) {
    throw new HTTPException(400, { message: `The description is too long: ${MAX_DESCRIPTION_LENGTH} characters at most.` })
  }
  const tags = input.tags && normalizeTags(input.tags)
  if (tags) {
    if (tags.length > MAX_TAGS) throw new HTTPException(400, { message: `Too many tags: ${MAX_TAGS} at most.` })
    const bad = tags.find((t) => t.length > MAX_TAG_LENGTH || t.includes(','))
    if (bad) {
      throw new HTTPException(400, {
        message: `Invalid tag “${bad.slice(0, 60)}”: tags are up to ${MAX_TAG_LENGTH} characters, without commas.`,
      })
    }
  }
  return saveGuideDetails(guide, { description, tags })
}

/** Attach files to a completed guide. Empty file inputs are ignored. */
export async function attachFiles(guide: Guide, userId: string, uploads: ReceivedFile[]): Promise<Guide> {
  requireCompleted(guide, 'adding files is')
  const files = uploads.filter((f) => f.name || f.size > 0)
  if (files.length === 0) throw new HTTPException(400, { message: 'Choose at least one file to add.' })
  const have = guide.relatedFiles?.length ?? 0
  if (have + files.length > MAX_RELATED_FILES) {
    throw new HTTPException(400, {
      message: `A guide can have at most ${MAX_RELATED_FILES} related files; this one has ${have}.`,
    })
  }
  const empty = files.find((f) => f.size === 0)
  if (empty) throw new HTTPException(400, { message: `${empty.name || 'A file'} is empty.` })
  const big = files.find((f) => f.size > MAX_RELATED_FILE_BYTES)
  if (big) {
    throw new HTTPException(413, { message: `${big.name} is too large: related files are limited to ${MAX_RELATED_FILE_MB} MB each.` })
  }
  const bytes = files.reduce((sum, f) => sum + f.size, 0)
  await checkQuota(userId, bytes, files.length === 1 ? 'this file is' : 'these files are')
  try {
    return await addRelatedFiles(guide, files)
  } catch (err) {
    if (!(err instanceof ClientResponseError)) throw err
    console.error('Saving related files failed:', err.status, err.url, JSON.stringify(err.response))
    throw uploadFailure(err, files.length === 1 ? 'the file' : 'the files')
  }
}

/** The stored name, if the guide has this related file; otherwise 404. */
function requireRelatedFile(guide: Guide, name: unknown): string {
  const parsed = relatedFileName.safeParse(name)
  if (!parsed.success || !guide.relatedFiles?.includes(parsed.data)) {
    throw new HTTPException(404, { message: 'File not found' })
  }
  return parsed.data
}

export function deleteRelatedFile(guide: Guide, name: unknown): Promise<Guide> {
  return removeRelatedFile(guide, requireRelatedFile(guide, name))
}

/** A related file, always as a download: it could be anything, so browsers shouldn't render it on this site. */
export function relatedFileResponse(guide: Guide, name: unknown): Promise<Response> {
  const stored = requireRelatedFile(guide, name)
  return serveGuideFile(guide, stored, { downloadName: relatedFileLabel(stored), disposition: 'attachment' })
}

// ── Files ──────────────────────────────────────────────────────────────────

/** A completed guide, or 409. */
export function requireCompleted(guide: Guide, what: string): Guide {
  if (guide.status !== 'completed') {
    throw new HTTPException(409, { message: `Guide is ${guide.status}; ${what} not available yet` })
  }
  return guide
}

/** The PDF, as a download or (download = false) to view in the browser. */
export function pdfResponse(guide: Guide, download: boolean): Promise<Response> {
  requireCompleted(guide, 'the PDF is')
  if (!guide.pdf) throw new HTTPException(404, { message: 'PDF not found' })
  return serveGuideFile(guide, guide.pdf, {
    downloadName: `${guide.videoName}.pdf`,
    disposition: download ? 'attachment' : 'inline',
  })
}

export function zipResponse(guide: Guide): Response {
  return guideZipResponse(requireCompleted(guide, 'the zip is'))
}

/** The uploaded video. Supports Range requests. */
export function videoResponse(guide: Guide, range: string | undefined): Promise<Response> {
  if (!guide.video) throw new HTTPException(404, { message: 'Video not found' })
  return serveGuideFile(guide, guide.video, { disposition: 'attachment', range })
}

/** One screenshot, 1-based; `thumb` for a 480 px wide thumbnail. `index` may be anything from a URL. */
export function frameResponse(guide: Guide, index: unknown, thumb: boolean): Promise<Response> {
  const parsed = frameIndex.safeParse(index)
  const name = parsed.success ? guide.frames[parsed.data - 1] : undefined
  if (!name) throw new HTTPException(404, { message: `Screenshot ${String(index)} not found` })
  return serveGuideFile(guide, name, { thumb: thumb ? '480x0' : undefined })
}

/** A guide's transcript in one format. */
export async function transcriptResponse(guide: Guide, format: z.infer<typeof transcriptFormat>): Promise<Response> {
  if (guide.transcriptStatus !== 'completed') {
    const reason = guide.transcriptError || (guide.transcriptStatus ? 'no transcript' : 'the guide was not transcribed')
    throw new HTTPException(404, { message: `Transcript not available: ${reason}` })
  }
  if (format === 'json') {
    return Response.json({ id: guide.id, segments: guide.transcriptSegments ?? [] })
  }
  const stored = transcriptFile(guide, format)
  if (!stored) throw new HTTPException(404, { message: `No .${format} transcript for this guide` })
  return serveGuideFile(guide, stored, { downloadName: `${guide.videoName}.${format}`, disposition: 'attachment' })
}

// ── Progress stream ────────────────────────────────────────────────────────

/**
 * Server-sent events for one guide: an `update` event with the guide (as the
 * API shows it) now and whenever its status, progress or queue position
 * changes. The stream ends after the guide is completed or failed.
 */
export function guideEvents(c: Context, guide: Guide): Response {
  return streamSSE(c, async (stream) => {
    let current = guide
    let closed = false
    // Writes in order, one at a time
    let writing: Promise<void> = Promise.resolve()
    const send = (g: Guide, position: number | null) => {
      writing = writing
        .then(() =>
          closed ? undefined : stream.writeSSE({ event: 'update', data: JSON.stringify(presentGuide(g, { queuePosition: position })) })
        )
        .catch(() => {
          closed = true
        })
      return writing
    }

    let finish: () => void = () => {}
    const finished = new Promise<void>((resolve) => (finish = resolve))

    const stopGuide = onGuide(guide.id, (g) => {
      current = g
      void send(g, null).then(() => !isRunning(g) && finish())
    })
    const stopQueue = onQueueMoved(() => {
      if (current.status !== 'queued') return
      queuePosition(current).then((p) => send(current, p), () => {})
    })
    const heartbeat = setInterval(() => {
      writing = writing.then(() => (closed ? undefined : stream.writeSSE({ event: 'ping', data: '' }))).catch(() => {
        closed = true
      })
    }, 20_000)
    stream.onAbort(() => {
      closed = true
      finish()
    })

    try {
      // Reloaded after subscribing, in case it finished since the caller loaded it
      current = (await getGuideById(guide.id)) ?? current
      await send(current, await queuePosition(current))
      if (isRunning(current)) await finished
      await writing
    } finally {
      closed = true
      stopGuide()
      stopQueue()
      clearInterval(heartbeat)
    }
  })
}
