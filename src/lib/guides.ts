// Guides, stored in the PocketBase `guides` collection. The uploaded video,
// the extracted frames and the PDF are file fields on the record.
//
// ffmpeg and ImageMagick need files on disk, so each guide is processed in a
// temporary folder that is deleted when it finishes:
//
//   $TMPDIR/v2i-XXXXXX/
//     input.<ext>       the uploaded video
//     frames/           frame_0001.png, frame_0002.png, ...
//     guide.pdf         the combined process guide
//     audio.wav, transcript.{txt,srt,vtt,json}   from whisper.cpp

import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import { ClientResponseError, type RecordModel } from 'pocketbase'
import { CommandError, extractFrames, framesToPdf } from './media'
import { isNotFound, pb } from './pb'
import { type Segment, type Transcript, transcribe, type TranscriptStatus } from './transcribe'

export type GuideStatus = 'queued' | 'processing' | 'completed' | 'failed'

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
  created: string
  updated: string
}

const guides = () => pb.collection<Guide>('guides')

/** How many frames to send to PocketBase per request. */
const FRAME_BATCH = 25

/** Mark guides that were still running when the server stopped as failed. */
export async function failInterruptedGuides(): Promise<void> {
  const stuck = await guides().getFullList({ filter: 'status = "queued" || status = "processing"' })
  for (const guide of stuck) {
    await guides().update(guide.id, {
      status: 'failed',
      errorMessage: 'Server restarted before the guide finished',
    })
  }
}

export function listGuides(userId: string): Promise<Guide[]> {
  return guides().getFullList({ filter: pb.filter('user = {:userId}', { userId }), sort: '-created' })
}

/** A guide, or null if it doesn't exist or belongs to someone else. */
export async function getGuide(id: string, userId: string): Promise<Guide | null> {
  try {
    const guide = await guides().getOne(id)
    return guide.user === userId ? guide : null
  } catch (err) {
    if (isNotFound(err)) return null
    throw err
  }
}

/** Sanitise a user-supplied name so it is safe to use as a file name. */
function safeName(name: string): string {
  const cleaned = name.replace(/[^\w.\- ]+/g, '_').trim()
  return cleaned.slice(0, 200) || 'recording'
}

/** Step 1: store the upload in a new guide record. */
export function createGuide(userId: string, video: File, interval: number): Promise<Guide> {
  const ext = extname(video.name).toLowerCase().replace(/[^.\w]/g, '') || '.mp4'
  const videoName = safeName(video.name.slice(0, video.name.length - extname(video.name).length))
  return guides().create({
    user: userId,
    status: 'queued',
    videoName,
    interval,
    frameCount: 0,
    video: new File([video], `${videoName}${ext}`, { type: video.type }),
  })
}

/**
 * Steps 2 and 3: extract frames and build the PDF, then store both on the
 * guide. `video` is the uploaded file, so it doesn't have to be downloaded
 * again. Never throws.
 */
export async function processGuide(guide: Guide, video: Blob): Promise<Guide> {
  const work = await mkdtemp(join(tmpdir(), 'v2i-'))
  // What is happening now, so a failure can say which step went wrong
  let step = 'Preparing the upload'
  let transcribing: Promise<Transcript> | undefined
  try {
    guide = await guides().update(guide.id, { status: 'processing' })

    const videoPath = join(work, `input${extname(guide.video) || '.mp4'}`)
    const framesDir = join(work, 'frames')
    await mkdir(framesDir)
    await Bun.write(videoPath, video)

    // Transcription runs alongside the screenshots and the PDF; it never throws
    const transcriptDir = join(work, 'transcript')
    await mkdir(transcriptDir)
    transcribing = transcribe(videoPath, transcriptDir)

    step = 'Extracting screenshots'
    const frames = await extractFrames(videoPath, framesDir, guide.interval)
    if (frames.length === 0) {
      throw new Error('ffmpeg found no frames to capture. The video may be empty or corrupted.')
    }

    step = 'Building the PDF'
    const pdfPath = join(work, 'guide.pdf')
    await framesToPdf(framesDir, frames, pdfPath, work)

    // Append the frames in batches ("frames+" adds to the field), in order
    step = 'Saving the screenshots'
    for (let i = 0; i < frames.length; i += FRAME_BATCH) {
      const batch = await Promise.all(
        frames.slice(i, i + FRAME_BATCH).map(async (name) =>
          new File([await Bun.file(join(framesDir, name)).arrayBuffer()], name, { type: 'image/png' })
        )
      )
      guide = await guides().update(guide.id, { 'frames+': batch })
    }

    step = 'Transcribing the audio'
    const transcript = await transcribing

    step = 'Saving the PDF and transcript'
    const pdf = new File([await Bun.file(pdfPath).arrayBuffer()], `${guide.videoName}.pdf`, {
      type: 'application/pdf',
    })
    guide = await guides().update(guide.id, {
      pdf,
      ...(await transcriptFields(transcript, guide.videoName)),
      frameCount: frames.length,
      status: 'completed',
      errorMessage: '',
      errorDetails: '',
    })
  } catch (err) {
    const { message, details } = describeFailure(step, err)
    console.error(`Guide ${guide.id} failed: ${message}`)
    try {
      guide = await guides().update(guide.id, {
        status: 'failed',
        errorMessage: message.slice(0, 1000),
        errorDetails: details.slice(-10_000),
      })
    } catch (saveErr) {
      console.error(`Failed to save the error for guide ${guide.id}`, saveErr)
    }
  } finally {
    // If an earlier step failed, let whisper finish before deleting its files
    await transcribing
    await rm(work, { recursive: true, force: true })
  }
  return guide
}

async function transcriptFields(t: Transcript, videoName: string) {
  if (t.status !== 'completed') {
    if (t.status === 'failed') console.error(`Transcription failed: ${t.error}`)
    return {
      transcriptStatus: t.status,
      transcriptError: t.error.slice(0, 1000),
      transcriptDetails: t.details.slice(-10_000),
    }
  }
  const types = { txt: 'text/plain', srt: 'application/x-subrip', vtt: 'text/vtt' }
  const transcript = await Promise.all(
    t.files.map(async (f) => new File([await Bun.file(f.path).arrayBuffer()], `${videoName}.${f.ext}`, { type: types[f.ext] }))
  )
  return {
    transcriptStatus: t.status,
    transcriptSegments: t.segments,
    transcript,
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

/** Delete a guide. PocketBase deletes its files. */
export async function deleteGuide(id: string): Promise<void> {
  await guides().delete(id)
}

export const isRunning = (guide: Guide) => guide.status === 'queued' || guide.status === 'processing'
