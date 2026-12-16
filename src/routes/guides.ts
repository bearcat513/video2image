import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { defineHandler } from 'hono/handler'
import { join } from 'node:path'
import * as z from 'zod'
import {
  createJob,
  deleteJob,
  framesDir,
  getJob,
  type Job,
  listJobs,
  pdfPath,
  processJob,
} from '../lib/jobs'
import { listFrames, missingDependencies } from '../lib/media'

const app = new Hono()

const idParam = z.object({ id: z.uuid() })

function findJob(id: string): Job {
  const job = getJob(id)
  if (!job) throw new HTTPException(404, { message: `Guide not found: ${id}` })
  return job
}

function present(job: Job) {
  const base = `/api/guides/${job.id}`
  return {
    ...job,
    links: {
      self: base,
      frames: `${base}/frames`,
      pdf: job.status === 'completed' ? `${base}/pdf` : null,
    },
  }
}

// POST /api/guides  (multipart/form-data: video=<file>, interval=<seconds>)
// Upload a recording and start building the guide. Returns 202 with the job;
// add ?wait=true to block until it finishes and get the final job back.
app.post(
  '/',
  defineHandler({
    form: z.object({
      video: z.instanceof(File, { message: 'video must be a file upload' }),
      interval: z.coerce.number().positive().max(3600).default(2),
    }),
    query: z.object({
      wait: z.stringbool().default(false),
    }),
  })(async (c, { form, query }) => {
    const missing = missingDependencies()
    if (missing.length > 0) {
      throw new HTTPException(503, {
        message: `Missing required tools on the server: ${missing.join(', ')}`,
      })
    }
    if (form.video.size === 0) {
      throw new HTTPException(400, { message: 'video is empty' })
    }

    const job = await createJob(form.video, form.interval)
    c.header('Location', `/api/guides/${job.id}`)

    if (query.wait) {
      const done = await processJob(job)
      c.status(done.status === 'completed' ? 201 : 422)
      return present(done)
    }

    void processJob(job)
    c.status(202)
    return present(job)
  })
)

// GET /api/guides  — list all jobs, newest first
app.get(
  '/',
  defineHandler(() => ({ guides: listJobs().map(present) }))
)

// GET /api/guides/:id  — job status
app.get(
  '/:id',
  defineHandler({ param: idParam })((c, { param }) => present(findJob(param.id)))
)

// GET /api/guides/:id/pdf  — download the PDF (?download=false to view inline)
app.get(
  '/:id/pdf',
  defineHandler({
    param: idParam,
    query: z.object({ download: z.stringbool().default(true) }),
  })(async (c, { param, query }) => {
    const job = findJob(param.id)
    if (job.status !== 'completed' || !job.pdfFile) {
      throw new HTTPException(409, { message: `Guide is ${job.status}; PDF not available` })
    }
    const disposition = query.download ? 'attachment' : 'inline'
    // `filename` is an ASCII fallback for clients that ignore `filename*` (e.g. `curl -OJ`)
    const asciiName = job.pdfFile.replace(/[^\x20-\x7e]|["\\]/g, '_')
    return new Response(Bun.file(pdfPath(job)), {
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `${disposition}; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(job.pdfFile)}`,
      },
    })
  })
)

// GET /api/guides/:id/frames  — list extracted screenshots
app.get(
  '/:id/frames',
  defineHandler({ param: idParam })(async (c, { param }) => {
    const job = findJob(param.id)
    const frames = await listFrames(framesDir(job.id))
    return {
      id: job.id,
      status: job.status,
      frames: frames.map((name, i) => ({
        index: i + 1,
        name,
        timestampSeconds: i * job.intervalSeconds,
        url: `/api/guides/${job.id}/frames/${i + 1}`,
      })),
    }
  })
)

// GET /api/guides/:id/frames/:index  — a single PNG (1-based)
app.get(
  '/:id/frames/:index',
  defineHandler({
    param: idParam.extend({ index: z.coerce.number().int().min(1) }),
  })(async (c, { param }) => {
    const job = findJob(param.id)
    const frames = await listFrames(framesDir(job.id))
    const name = frames[param.index - 1]
    if (!name) throw new HTTPException(404, { message: `Frame ${param.index} not found` })
    return new Response(Bun.file(join(framesDir(job.id), name)), {
      headers: { 'Content-Type': 'image/png' },
    })
  })
)

// DELETE /api/guides/:id  — remove the job and all its files
app.delete(
  '/:id',
  defineHandler({ param: idParam })(async (c, { param }) => {
    const job = findJob(param.id)
    if (job.status === 'queued' || job.status === 'processing') {
      throw new HTTPException(409, { message: 'Guide is still processing' })
    }
    await deleteJob(job.id)
    return null
  })
)

export default app
