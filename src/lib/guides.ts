// Guides, stored in the PocketBase `guides` collection. The uploaded video,
// the extracted frames and the PDF are file fields on the record.
//
// Uploads are stored right away with status "queued"; the queue (queue.ts)
// then processes them one at a time. ffmpeg and ImageMagick need files on
// disk, so each guide is processed in a temporary folder that is deleted when
// it finishes:
//
//   $TMPDIR/v2i-XXXXXX/
//     input.<ext>       the video, downloaded from storage
//     frames/           frame_0001.png, frame_0002.png, ...
//     part_0001.pdf...  parts of the PDF, joined with qpdf
//     guide.pdf         the combined process guide
//     transcript/       audio.wav, transcript.{txt,srt,vtt,json} from whisper.cpp
//
// Files are sent to PocketBase straight from disk, not read into memory first.

import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import { ClientResponseError, type ListResult, type RecordModel } from 'pocketbase'
import { publishGuide } from './events'
import { openGuideFile, storedFileSize } from './files'
import { MAX_FRAMES } from './limits'
import { CommandError, expectedFrames, extractFrames, framesToPdf, type VideoInfo } from './media'
import { isNotFound, pb } from './pb'
import { type Segment, type Transcript, transcribe, type TranscriptStatus } from './transcribe'

export type GuideStatus = 'queued' | 'processing' | 'completed' | 'failed'

/** What a guide being processed is doing. `total` is 0 when unknown. */
export interface Progress {
  step: string
  done: number
  total: number
}

export interface Guide extends RecordModel {
  user: string
  status: GuideStatus
  videoName: string // original file name without extension
  interval: number // seconds between screenshots
  frameCount: number
  video: string // stored file names ('' when absent)
  frames: string[]
  pdf: string
  errorMessage: string
  errorDetails: string
  transcriptStatus: TranscriptStatus | '' // '' while processing, or for guides made before transcription
  transcriptSegments: Segment[] | null
  transcript: string[] // stored .txt, .srt and .vtt files
  transcriptError: string
  transcriptDetails: string
  durationSeconds: number // 0 when unknown
  width: number
  height: number
  videoBytes: number
  sizeBytes: number // 0 for guides made before storage was tracked
  progress: Progress | null
  callbackUrl: string
  webhookStatus: 'pending' | 'delivered' | 'failed' | ''
  webhookError: string
  // Added by the owner once the guide is completed
  description: string
  tags: string[] | null // null for guides that never had tags
  relatedFiles: string[] // stored file names
  created: string
  updated: string
}

export const guides = () => pb.collection<Guide>('guides')

/** How many frames to send to PocketBase per request. */
const FRAME_BATCH = 25

/** How often progress is saved to PocketBase. Listeners in this process get every update. */
const PROGRESS_SAVE_MS = 1000

export const isRunning = (guide: Guide) => guide.status === 'queued' || guide.status === 'processing'

export interface GuidePage {
  items: Guide[]
  page: number
  perPage: number
  totalItems: number
  totalPages: number
}

/** A page of a user's guides, newest first, optionally only those whose name, description or tags contain `search`. */
export async function listGuides(
  userId: string,
  { page = 1, perPage = 50, search = '' }: { page?: number; perPage?: number; search?: string } = {}
): Promise<GuidePage> {
  const filter = search.trim()
    ? pb.filter('user = {:userId} && (videoName ~ {:search} || description ~ {:search} || tags ~ {:search})', {
        userId,
        search: search.trim(),
      })
    : pb.filter('user = {:userId}', { userId })
  const result: ListResult<Guide> = await guides().getList(page, perPage, { filter, sort: '-created' })
  return {
    items: result.items,
    page: result.page,
    perPage: result.perPage,
    totalItems: result.totalItems,
    totalPages: result.totalPages,
  }
}

/** A guide, or null if it doesn't exist or belongs to someone else. */
export async function getGuide(id: string, userId: string): Promise<Guide | null> {
  const guide = await getGuideById(id)
  return guide && guide.user === userId ? guide : null
}

/** A guide whoever owns it, or null. For the queue and share links, which check access themselves. */
export async function getGuideById(id: string): Promise<Guide | null> {
  try {
    return await guides().getOne(id)
  } catch (err) {
    if (isNotFound(err)) return null
    throw err
  }
}

/** Bytes a user's guides take up in storage. */
export async function storageUsed(userId: string): Promise<number> {
  const rows = await guides().getFullList({
    filter: pb.filter('user = {:userId}', { userId }),
    fields: 'sizeBytes',
  })
  return rows.reduce((sum, g) => sum + (g.sizeBytes || 0), 0)
}

/** Sanitise a user-supplied name so it is safe to use as a file name. */
export function safeName(name: string): string {
  const cleaned = name.replace(/[^\w.\- ]+/g, '_').trim()
  return cleaned.slice(0, 200) || 'recording'
}

/** A message for a recording that would make more than MAX_FRAMES screenshots, or null if it's fine. */
export function frameLimitProblem(durationSeconds: number | null, interval: number): string | null {
  if (MAX_FRAMES <= 0 || !durationSeconds) return null
  const count = expectedFrames(durationSeconds, interval)
  if (count <= MAX_FRAMES) return null
  const minInterval = Math.ceil((durationSeconds / MAX_FRAMES) * 10) / 10
  return (
    `This recording would make about ${count.toLocaleString('en')} screenshots, ` +
    `but a guide can have at most ${MAX_FRAMES.toLocaleString('en')}. ` +
    `Use an interval of at least ${minInterval} seconds, or a shorter recording.`
  )
}

export interface NewGuide {
  userId: string
  /** The upload, already on disk. */
  videoPath: string
  /** The name the client gave the file. */
  originalName: string
  type: string
  size: number
  info: VideoInfo
  interval: number
  callbackUrl?: string
}

/** Store an upload in a new guide record, queued for processing. */
export function createGuide(g: NewGuide): Promise<Guide> {
  const ext = extname(g.originalName).toLowerCase().replace(/[^.\w]/g, '') || '.mp4'
  const videoName = safeName(g.originalName.slice(0, g.originalName.length - extname(g.originalName).length))
  return guides().create(
    fileForm([{ field: 'video', path: g.videoPath, name: `${videoName}${ext}`, type: g.type }], {
      user: g.userId,
      status: 'queued',
      videoName,
      interval: g.interval,
      frameCount: 0,
      durationSeconds: g.info.durationSeconds ?? 0,
      width: g.info.width,
      height: g.info.height,
      videoBytes: g.size,
      sizeBytes: g.size,
      callbackUrl: g.callbackUrl ?? '',
    })
  )
}

// ── Details added after processing ─────────────────────────────────────────

export const MAX_DESCRIPTION_LENGTH = 5000
export const MAX_TAGS = 20
export const MAX_TAG_LENGTH = 40

/** Tags as they are stored: trimmed, single-spaced, without empty ones or duplicates (ignoring case), in order. */
export function normalizeTags(tags: string[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const raw of tags) {
    const tag = raw.replace(/\s+/g, ' ').trim()
    const key = tag.toLowerCase()
    if (!tag || seen.has(key)) continue
    seen.add(key)
    result.push(tag)
  }
  return result
}

/** Save a guide's description and tags. Fields left undefined are not changed. */
export function saveGuideDetails(guide: Guide, details: { description?: string; tags?: string[] }): Promise<Guide> {
  const fields: Record<string, unknown> = {}
  if (details.description !== undefined) fields.description = details.description
  if (details.tags !== undefined) fields.tags = details.tags
  return guides().update(guide.id, fields)
}

/**
 * Attach files to a guide. Their size is added to the guide's storage, unless
 * the guide predates storage tracking (backfillGuideSizes counts them then).
 */
export function addRelatedFiles(guide: Guide, files: File[]): Promise<Guide> {
  const form = new FormData()
  for (const f of files) form.append('relatedFiles+', f, f.name)
  const bytes = files.reduce((sum, f) => sum + f.size, 0)
  form.append('@jsonPayload', JSON.stringify(guide.sizeBytes ? { 'sizeBytes+': bytes } : {}))
  return guides().update(guide.id, form)
}

/** Remove one of a guide's related files, by its stored name. */
export async function removeRelatedFile(guide: Guide, stored: string): Promise<Guide> {
  const size = guide.sizeBytes ? await storedFileSize(guide, stored) : 0
  return guides().update(guide.id, {
    'relatedFiles-': [stored],
    ...(size ? { 'sizeBytes-': Math.min(size, guide.sizeBytes) } : {}),
  })
}

/**
 * The name to show and download a related file as. PocketBase stores
 * "Notes.PDF" as "notes_<10 random characters>.pdf"; this drops the random part.
 */
export function relatedFileLabel(stored: string): string {
  return stored.replace(/_[a-z0-9]{10}(?=\.[^.]+$|$)/i, '')
}

/** Put a failed guide back in the queue: its results are deleted, the video is kept. */
export function resetForRetry(guide: Guide): Promise<Guide> {
  return guides().update(guide.id, {
    status: 'queued',
    frames: [],
    pdf: null,
    transcript: [],
    transcriptSegments: null,
    transcriptStatus: '',
    transcriptError: '',
    transcriptDetails: '',
    frameCount: 0,
    sizeBytes: guide.videoBytes || 0,
    errorMessage: '',
    errorDetails: '',
    progress: null,
    webhookStatus: '',
    webhookError: '',
  })
}

/**
 * Multipart form data for PocketBase: files are read from disk as they are
 * sent, and the other fields go in `@jsonPayload`.
 */
function fileForm(files: { field: string; path: string; name: string; type: string }[], fields: object = {}): FormData {
  const form = new FormData()
  for (const f of files) form.append(f.field, Bun.file(f.path, { type: f.type }), f.name)
  form.append('@jsonPayload', JSON.stringify(fields))
  return form
}

/**
 * Reports progress: every change is published, and saved to PocketBase at
 * most once a second (and on each new step). Call flush() before the final
 * update, so a late progress save can't overwrite it.
 */
function progressReporter(guide: Guide) {
  let lastSave = 0
  let lastStep = ''
  let done = false
  let saving: Promise<unknown> = Promise.resolve()
  return {
    report(step: string, count = 0, total = 0) {
      if (done) return
      const progress: Progress = { step, done: count, total }
      publishGuide({ ...guide, status: 'processing', progress })
      const now = Date.now()
      if (step === lastStep && now - lastSave < PROGRESS_SAVE_MS) return
      lastStep = step
      lastSave = now
      // One save at a time, so an older one can't land after a newer one
      saving = saving
        .then(() => guides().update(guide.id, { progress }))
        .catch((err) => console.error(`Saving progress for guide ${guide.id} failed`, err))
    },
    async flush() {
      done = true
      await saving
    },
  }
}

/**
 * Process a guide the queue has marked "processing": download the video,
 * extract frames, build the PDF, transcribe, then store everything. Never
 * throws; returns the guide as completed or failed.
 */
export async function processGuide(guide: Guide): Promise<Guide> {
  const work = await mkdtemp(join(tmpdir(), 'v2i-'))
  const progress = progressReporter(guide)
  const report = progress.report
  // What is happening now, so a failure can say which step went wrong
  let step = 'Downloading the video'
  try {
    if (!guide.video) throw new Error('the uploaded video is missing from storage, so the guide must be uploaded again.')
    report(step)
    const videoPath = join(work, `input${extname(guide.video) || '.mp4'}`)
    await Bun.write(videoPath, new Response(await openGuideFile(guide, guide.video)))

    step = 'Extracting screenshots'
    const framesDir = join(work, 'frames')
    await mkdir(framesDir)
    const expected = guide.durationSeconds > 0 ? expectedFrames(guide.durationSeconds, guide.interval) : 0
    report(step, 0, expected)
    let extracting = true
    const counting = setInterval(async () => {
      const count = (await readdir(framesDir).catch(() => [])).length
      if (extracting) report('Extracting screenshots', count, Math.max(expected, count))
    }, 1000)
    let frames: string[]
    try {
      frames = await extractFrames(videoPath, framesDir, guide.interval, MAX_FRAMES)
    } finally {
      extracting = false
      clearInterval(counting)
    }
    if (frames.length === 0) {
      throw new Error('ffmpeg found no frames to capture. The video may be empty or corrupted.')
    }
    if (MAX_FRAMES > 0 && frames.length > MAX_FRAMES) {
      throw new Error(
        `the recording makes more than ${MAX_FRAMES.toLocaleString('en')} screenshots, the most a guide can have. ` +
          'Upload it again with a larger interval, or use a shorter recording.'
      )
    }

    step = 'Building the PDF'
    report(step, 0, frames.length)
    const pdfPath = join(work, 'guide.pdf')
    await framesToPdf(framesDir, frames, pdfPath, work, (done) => report(step, done, frames.length))

    // Append the frames in batches ("frames+" adds to the field), in order
    step = 'Saving the screenshots'
    let bytes = guide.videoBytes || 0
    for (let i = 0; i < frames.length; i += FRAME_BATCH) {
      report(step, i, frames.length)
      const batch = frames.slice(i, i + FRAME_BATCH).map((name) => ({
        field: 'frames+',
        path: join(framesDir, name),
        name,
        type: 'image/png',
      }))
      bytes += batch.reduce((sum, f) => sum + Bun.file(f.path).size, 0)
      guide = await guides().update(guide.id, fileForm(batch))
    }
    // The screenshots are stored and the PDF is built: free the disk before transcribing
    await rm(framesDir, { recursive: true, force: true })

    // After the PDF, not alongside it, so whisper and ImageMagick don't need memory at the same time
    step = 'Transcribing the audio'
    report(step)
    const transcriptDir = join(work, 'transcript')
    await mkdir(transcriptDir)
    const transcript = await transcribe(videoPath, transcriptDir)

    step = 'Saving the PDF and transcript'
    report(step)
    const files = [{ field: 'pdf', path: pdfPath, name: `${guide.videoName}.pdf`, type: 'application/pdf' }]
    const transcriptTypes = { txt: 'text/plain', srt: 'application/x-subrip', vtt: 'text/vtt' }
    if (transcript.status === 'completed') {
      for (const f of transcript.files) {
        files.push({ field: 'transcript', path: f.path, name: `${guide.videoName}.${f.ext}`, type: transcriptTypes[f.ext] })
      }
    }
    bytes += files.reduce((sum, f) => sum + Bun.file(f.path).size, 0)
    await progress.flush()
    guide = await guides().update(
      guide.id,
      fileForm(files, {
        ...transcriptFields(transcript),
        frameCount: frames.length,
        sizeBytes: bytes,
        status: 'completed',
        progress: null,
        errorMessage: '',
        errorDetails: '',
      })
    )
  } catch (err) {
    const { message, details } = describeFailure(step, err)
    console.error(`Guide ${guide.id} failed: ${message}`)
    await progress.flush()
    try {
      guide = await guides().update(guide.id, {
        status: 'failed',
        progress: null,
        errorMessage: message.slice(0, 1000),
        errorDetails: details.slice(-10_000),
      })
    } catch (saveErr) {
      console.error(`Failed to save the error for guide ${guide.id}`, saveErr)
      guide = { ...guide, status: 'failed', progress: null, errorMessage: message.slice(0, 1000) }
    }
  } finally {
    await rm(work, { recursive: true, force: true })
  }
  return guide
}

function transcriptFields(t: Transcript) {
  if (t.status !== 'completed') {
    if (t.status === 'failed') console.error(`Transcription failed: ${t.error}`)
    return {
      transcriptStatus: t.status,
      transcriptError: t.error.slice(0, 1000),
      transcriptDetails: t.details.slice(-10_000),
    }
  }
  return {
    transcriptStatus: t.status,
    transcriptSegments: t.segments,
    transcriptError: '',
    transcriptDetails: '',
  }
}

/** The stored transcript file with this extension, if there is one. */
export function transcriptFile(guide: Guide, ext: 'txt' | 'srt' | 'vtt'): string | undefined {
  return guide.transcript?.find((name) => name.endsWith(`.${ext}`))
}

/** A message for users (what failed, and what to try) and technical details. */
function describeFailure(step: string, err: unknown): { message: string; details: string } {
  // ffmpeg / ImageMagick: media.ts already wrote a full message
  if (err instanceof CommandError) return { message: err.message, details: err.stderr }

  if (err instanceof ClientResponseError) {
    const details = JSON.stringify({ status: err.status, url: err.url, response: err.response }, null, 2)
    if (err.status === 0) {
      return { message: `${step} failed: the server couldn't reach its database (PocketBase). Try again later.`, details }
    }
    // Validation errors per field, e.g. { pdf: { message: 'Failed to upload "x.pdf" - file too large' } }
    const fields = Object.entries((err.response?.data ?? {}) as Record<string, { message?: string }>)
      .map(([field, e]) => `${field}: ${e?.message ?? 'invalid'}`)
      .join('; ')
    const reason = err.status === 413 ? 'the files are too large for storage' : fields || err.message
    return { message: `${step} failed: storage rejected the files (${reason}).`, details }
  }

  const code = (err as { code?: string } | null)?.code
  if (code === 'ENOSPC') {
    return { message: `${step} failed: the server ran out of disk space. Delete old guides or free up space, then try again.`, details: String(err) }
  }

  const message = err instanceof Error ? err.message : String(err)
  return { message: `${step} failed: ${message}`, details: err instanceof Error ? (err.stack ?? '') : '' }
}

/** Delete a guide. PocketBase deletes its files and share links. */
export async function deleteGuide(id: string): Promise<void> {
  await guides().delete(id)
}

/**
 * Guides made before storage was tracked have sizeBytes 0, so they wouldn't
 * count toward the quota. Work out their sizes from storage, a few at a time,
 * in the background. Only needed when a quota is set.
 */
export async function backfillGuideSizes(): Promise<void> {
  const missing = await guides().getFullList({ filter: 'sizeBytes = 0 && video != ""' })
  if (missing.length === 0) return
  console.log(`Working out the storage used by ${missing.length} older guides`)
  for (const guide of missing) {
    try {
      const names = [
        guide.video,
        ...guide.frames,
        guide.pdf,
        ...(guide.transcript ?? []),
        ...(guide.relatedFiles ?? []),
      ].filter(Boolean)
      let total = 0
      let videoBytes = 0
      for (let i = 0; i < names.length; i += 10) {
        const sizes = await Promise.all(names.slice(i, i + 10).map((n) => storedFileSize(guide, n)))
        if (i === 0) videoBytes = sizes[0] ?? 0
        total += sizes.reduce((a, b) => a + b, 0)
      }
      if (total > 0) await guides().update(guide.id, { sizeBytes: total, videoBytes })
    } catch (err) {
      console.error(`Working out the size of guide ${guide.id} failed`, err)
    }
  }
}
