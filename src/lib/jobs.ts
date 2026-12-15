// Job store: each conversion lives in its own folder under DATA_DIR.
//
//   DATA_DIR/<id>/
//     job.json          job metadata (persisted so jobs survive restarts)
//     input.<ext>       the uploaded video
//     frames/           frame_0001.png, frame_0002.png, ...
//     <video-name>.pdf  the combined process guide

import { mkdir, readdir, rm } from 'node:fs/promises'
import { extname, join, resolve } from 'node:path'
import { CommandError, extractFrames, framesToPdf } from './media'

export const DATA_DIR = resolve(process.env.DATA_DIR ?? './data')

export type JobStatus = 'queued' | 'processing' | 'completed' | 'failed'

export interface Job {
  id: string
  status: JobStatus
  videoName: string // original file name without extension
  videoFile: string // stored input file name
  intervalSeconds: number
  frameCount: number
  pdfFile: string | null
  error: { message: string; details?: string } | null
  createdAt: string
  updatedAt: string
}

const jobs = new Map<string, Job>()

const ID_RE = /^[0-9a-f-]{36}$/

export const jobDir = (id: string) => join(DATA_DIR, id)
export const framesDir = (id: string) => join(jobDir(id), 'frames')
export const pdfPath = (job: Job) => join(jobDir(job.id), job.pdfFile ?? '')

async function save(job: Job): Promise<void> {
  job.updatedAt = new Date().toISOString()
  jobs.set(job.id, job)
  await Bun.write(join(jobDir(job.id), 'job.json'), JSON.stringify(job, null, 2))
}

/** Load jobs persisted by a previous run. Unfinished ones are marked failed. */
export async function loadJobs(): Promise<void> {
  await mkdir(DATA_DIR, { recursive: true })
  for (const id of await readdir(DATA_DIR)) {
    if (!ID_RE.test(id)) continue
    const file = Bun.file(join(jobDir(id), 'job.json'))
    if (!(await file.exists())) continue
    try {
      const job = (await file.json()) as Job
      if (job.status === 'queued' || job.status === 'processing') {
        job.status = 'failed'
        job.error = { message: 'Server restarted before the job finished' }
        await save(job)
      }
      jobs.set(job.id, job)
    } catch {
      // ignore unreadable job folders
    }
  }
}

export function getJob(id: string): Job | undefined {
  return jobs.get(id)
}

export function listJobs(): Job[] {
  return [...jobs.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

/** Sanitise a user-supplied name so it is safe to use as a file name. */
function safeName(name: string): string {
  const cleaned = name.replace(/[^\w.\- ]+/g, '_').trim()
  return cleaned || 'recording'
}

/** Step 1: store the upload in a new job folder. */
export async function createJob(video: File, intervalSeconds: number): Promise<Job> {
  const id = crypto.randomUUID()
  const ext = extname(video.name).toLowerCase().replace(/[^.\w]/g, '') || '.mp4'
  const videoName = safeName(video.name.slice(0, video.name.length - extname(video.name).length))
  const now = new Date().toISOString()

  const job: Job = {
    id,
    status: 'queued',
    videoName,
    videoFile: `input${ext}`,
    intervalSeconds,
    frameCount: 0,
    pdfFile: null,
    error: null,
    createdAt: now,
    updatedAt: now,
  }

  await mkdir(framesDir(id), { recursive: true })
  await Bun.write(join(jobDir(id), job.videoFile), video)
  await save(job)
  return job
}

/** Steps 2 and 3: extract frames, then build the PDF. Never throws. */
export async function processJob(job: Job): Promise<Job> {
  try {
    job.status = 'processing'
    await save(job)

    const frames = await extractFrames(
      join(jobDir(job.id), job.videoFile),
      framesDir(job.id),
      job.intervalSeconds
    )
    job.frameCount = frames.length
    if (frames.length === 0) {
      throw new Error('No frames were extracted. Check that the video file is valid.')
    }

    const pdfFile = `${job.videoName}.pdf`
    await framesToPdf(framesDir(job.id), frames, join(jobDir(job.id), pdfFile))
    job.pdfFile = pdfFile
    job.status = 'completed'
    job.error = null
  } catch (err) {
    job.status = 'failed'
    job.error =
      err instanceof CommandError
        ? { message: err.message, details: err.stderr || undefined }
        : { message: err instanceof Error ? err.message : String(err) }
  }
  await save(job)
  return job
}

export async function deleteJob(id: string): Promise<boolean> {
  if (!jobs.has(id)) return false
  jobs.delete(id)
  await rm(jobDir(id), { recursive: true, force: true })
  return true
}
