import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi'
import type { Hook } from '@hono/zod-openapi'
import { HTTPException } from 'hono/http-exception'
import { ClientResponseError } from 'pocketbase'
import { serveGuideFile } from '../lib/files'
import { createGuide, deleteGuide, getGuide, type Guide, isRunning, listGuides, processGuide, transcriptFile } from '../lib/guides'
import { MAX_UPLOAD_MB } from '../lib/limits'
import { segmentsByFrame } from '../lib/transcribe'
import { guideZipResponse } from '../lib/zip'
import { missingDependencies } from '../lib/media'
import type { AppEnv } from '../middleware'

/** Validation failures: `{ error: 'Validation failed', issues: [{ slot, issues: [{ message, path }] }] }`. */
export const validationHook: Hook<unknown, AppEnv, string, unknown> = (result, c) => {
  if (result.success) return
  const issues = result.error.issues.map(({ message, path }) =>
    path.length ? { message, path: path.map(String).join('.') } : { message }
  )
  return c.json({ error: 'Validation failed', issues: [{ slot: result.target, issues }] }, 400)
}

const app = new OpenAPIHono<AppEnv>({ defaultHook: validationHook })

// ── Schemas ────────────────────────────────────────────────────────────────

/** PocketBase record ids: 15 lowercase letters and digits. */
export const recordId = z.string().regex(/^[a-z0-9]{15}$/, 'Invalid id')

const idParam = z.object({
  id: recordId.openapi({ param: { name: 'id', in: 'path' }, example: 'a1b2c3d4e5f6g7h' }),
})

/** `true`/`false`, `1`/`0`, `yes`/`no` in a query string. */
const queryBool = (fallback: boolean, description: string) =>
  z.stringbool().default(fallback).openapi({ type: 'boolean', default: fallback, description })

export const transcriptFormat = z.enum(['txt', 'srt', 'vtt', 'json']).default('txt')

export const uploadSchema = z.object({
  video: z
    .instanceof(File, { message: 'video must be a file upload' })
    .openapi({ type: 'string', format: 'binary', description: `The screen recording (any format ffmpeg reads), up to ${MAX_UPLOAD_MB} MB` }),
  interval: z.coerce
    .number()
    .positive()
    .max(3600)
    .default(2)
    .openapi({ type: 'number', description: 'Seconds between screenshots', example: 2 }),
})

const ErrorSchema = z
  .object({ error: z.string().openapi({ example: 'Guide not found: a1b2c3d4e5f6g7h' }) })
  .openapi('Error')

const ValidationErrorSchema = z
  .object({
    error: z.literal('Validation failed'),
    issues: z.array(
      z.object({
        slot: z.string().openapi({ example: 'param' }),
        issues: z.array(z.object({ message: z.string(), path: z.string().optional() })),
      })
    ),
  })
  .openapi('ValidationError')

const SegmentSchema = z
  .object({
    start: z.number().openapi({ description: 'Seconds from the start of the video' }),
    end: z.number(),
    text: z.string(),
  })
  .openapi('TranscriptSegment')

const GuideSchema = z
  .object({
    id: z.string(),
    status: z.enum(['queued', 'processing', 'completed', 'failed']),
    videoName: z.string().openapi({ description: 'Original file name without extension' }),
    intervalSeconds: z.number(),
    frameCount: z.number().int(),
    error: z.object({ message: z.string(), details: z.string().optional() }).nullable(),
    transcript: z.object({
      status: z.enum(['completed', 'no_audio', 'failed']).nullable(),
      error: z.string().nullable(),
      text: z.string().nullable(),
    }),
    createdAt: z.string(),
    updatedAt: z.string(),
    links: z.object({
      self: z.string(),
      frames: z.string(),
      video: z.string().nullable(),
      pdf: z.string().nullable(),
      zip: z.string().nullable(),
      transcript: z.string().nullable(),
    }),
  })
  .openapi('Guide')

const FrameSchema = z
  .object({
    index: z.number().int().openapi({ description: '1-based' }),
    name: z.string(),
    timestampSeconds: z.number(),
    transcript: z.string().openapi({ description: 'What was said between this screenshot and the next one' }),
    url: z.string(),
  })
  .openapi('Frame')

// ── Shared responses ───────────────────────────────────────────────────────

const json = <T extends z.ZodType>(schema: T, description: string) => ({
  content: { 'application/json': { schema } },
  description,
})
const binary = (types: string[], description: string) => ({
  content: Object.fromEntries(types.map((t) => [t, { schema: z.string().openapi({ format: 'binary' }) }])),
  description,
})
const error = (description: string) => json(ErrorSchema, description)

const common = {
  400: json(ValidationErrorSchema, 'Invalid request'),
  401: error('Missing, invalid or revoked API key'),
} as const
const withGuide = { ...common, 404: error('Guide not found') } as const

/** Either header works: see the security schemes registered in index.ts. */
const security: Record<string, string[]>[] = [{ bearerAuth: [] }, { apiKeyHeader: [] }]
const route = <R extends Parameters<typeof createRoute>[0]>(r: R) => createRoute({ tags: ['Guides'], security, ...r })

// ── Helpers ────────────────────────────────────────────────────────────────

async function findGuide(id: string, userId: string): Promise<Guide> {
  const guide = await getGuide(id, userId)
  if (!guide) throw new HTTPException(404, { message: `Guide not found: ${id}` })
  return guide
}

function present(guide: Guide): z.infer<typeof GuideSchema> {
  const base = `/api/guides/${guide.id}`
  return {
    id: guide.id,
    status: guide.status,
    videoName: guide.videoName,
    intervalSeconds: guide.interval,
    frameCount: guide.frameCount,
    error: guide.errorMessage
      ? { message: guide.errorMessage, details: guide.errorDetails || undefined }
      : null,
    transcript: {
      status: guide.transcriptStatus || null,
      error: guide.transcriptError || null,
      text: guide.transcriptSegments?.map((s) => s.text).join(' ') ?? null,
    },
    createdAt: guide.created,
    updatedAt: guide.updated,
    links: {
      self: base,
      frames: `${base}/frames`,
      video: guide.video ? `${base}/video` : null,
      pdf: guide.status === 'completed' && guide.pdf ? `${base}/pdf` : null,
      zip: guide.status === 'completed' ? `${base}/zip` : null,
      transcript: guide.transcriptStatus === 'completed' ? `${base}/transcript` : null,
    },
  }
}

/** A completed guide, or 409. */
function requireCompleted(guide: Guide, what: string): Guide {
  if (guide.status !== 'completed') {
    throw new HTTPException(409, { message: `Guide is ${guide.status}; ${what} not available` })
  }
  return guide
}

/** Shared by the API and the web UI: a guide's transcript in one format. */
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

/** Shared by the API and the web UI: validate, store and start processing an upload. */
export async function startGuide(userId: string, video: File, interval: number): Promise<Guide> {
  const missing = missingDependencies()
  if (missing.length > 0) {
    throw new HTTPException(503, {
      message: `Missing required tools on the server: ${missing.join(', ')}`,
    })
  }
  if (video.size === 0) throw new HTTPException(400, { message: 'video is empty' })
  try {
    return await createGuide(userId, video, interval)
  } catch (err) {
    if (!(err instanceof ClientResponseError)) throw err
    // The full error (PocketBase's own log has the storage backend's reason)
    console.error('Saving the upload failed:', err.status, err.url, JSON.stringify(err.response))
    throw uploadFailure(err)
  }
}

/** Turn PocketBase's answer to storing an upload into a status and a message for the user. */
function uploadFailure(err: ClientResponseError): HTTPException {
  if (err.status === 0) {
    return new HTTPException(503, { message: "Saving the upload failed: the server couldn't reach its database (PocketBase). Try again later." })
  }
  if (err.status === 413) {
    return new HTTPException(413, { message: 'Saving the upload failed: the video is too large for storage.' })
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
      "This is a problem with the server's storage, not your video; whoever runs the server should check " +
      "PocketBase's file storage settings and logs.",
  })
}

// ── Routes ─────────────────────────────────────────────────────────────────

app.openapi(
  route({
    method: 'post',
    path: '/',
    operationId: 'createGuide',
    summary: 'Create a guide',
    description:
      'Upload a recording and start building the guide. Returns 202 with the queued guide; ' +
      'add `?wait=true` to block until it finishes and get the final guide back.',
    request: {
      body: { required: true, content: { 'multipart/form-data': { schema: uploadSchema } } },
      query: z.object({ wait: queryBool(false, 'Block until the guide is finished') }),
    },
    responses: {
      201: json(GuideSchema, 'Finished guide (with `?wait=true`)'),
      202: json(GuideSchema, 'Guide accepted and processing'),
      ...common,
      413: error(`The video is larger than ${MAX_UPLOAD_MB} MB, or too large for storage`),
      422: json(GuideSchema, 'Processing failed (with `?wait=true`)'),
      502: error('File storage rejected the upload'),
      503: error('ffmpeg or ImageMagick is missing on the server, or PocketBase is unreachable'),
    },
  }),
  async (c) => {
    const form = c.req.valid('form')
    const guide = await startGuide(c.get('userId'), form.video, form.interval)
    c.header('Location', `/api/guides/${guide.id}`)

    if (c.req.valid('query').wait) {
      const done = await processGuide(guide, form.video)
      return done.status === 'completed' ? c.json(present(done), 201) : c.json(present(done), 422)
    }

    void processGuide(guide, form.video)
    return c.json(present(guide), 202)
  }
)

app.openapi(
  route({
    method: 'get',
    path: '/',
    operationId: 'listGuides',
    summary: 'List guides',
    description: "The key owner's guides, newest first.",
    responses: { 200: json(z.object({ guides: z.array(GuideSchema) }), 'Your guides'), ...common },
  }),
  async (c) => c.json({ guides: (await listGuides(c.get('userId'))).map(present) }, 200)
)

app.openapi(
  route({
    method: 'get',
    path: '/{id}',
    operationId: 'getGuide',
    summary: 'Get a guide',
    request: { params: idParam },
    responses: { 200: json(GuideSchema, 'The guide and its status'), ...withGuide },
  }),
  async (c) => c.json(present(await findGuide(c.req.valid('param').id, c.get('userId'))), 200)
)

app.openapi(
  route({
    method: 'get',
    path: '/{id}/pdf',
    operationId: 'getGuidePdf',
    summary: 'Download the PDF',
    request: {
      params: idParam,
      query: z.object({ download: queryBool(true, 'false to view inline instead of downloading') }),
    },
    responses: {
      200: binary(['application/pdf'], 'The guide as a PDF'),
      ...withGuide,
      409: error('The guide is not completed'),
    },
  }),
  async (c) => {
    const guide = await findGuide(c.req.valid('param').id, c.get('userId'))
    if (guide.status !== 'completed' || !guide.pdf) {
      throw new HTTPException(409, { message: `Guide is ${guide.status}; PDF not available` })
    }
    return serveGuideFile(guide, guide.pdf, {
      downloadName: `${guide.videoName}.pdf`,
      disposition: c.req.valid('query').download ? 'attachment' : 'inline',
    })
  }
)

app.openapi(
  route({
    method: 'get',
    path: '/{id}/zip',
    operationId: 'getGuideZip',
    summary: 'Download everything as a zip',
    description: 'The PDF, screenshots and transcript in one zip.',
    request: { params: idParam },
    responses: {
      200: binary(['application/zip'], 'The zip'),
      ...withGuide,
      409: error('The guide is not completed'),
    },
  }),
  async (c) =>
    guideZipResponse(requireCompleted(await findGuide(c.req.valid('param').id, c.get('userId')), 'zip'))
)

app.openapi(
  route({
    method: 'get',
    path: '/{id}/transcript',
    operationId: 'getGuideTranscript',
    summary: 'Download the transcript',
    description: '`txt` (default), `srt`, `vtt`, or `json` for timed segments.',
    request: { params: idParam, query: z.object({ format: transcriptFormat }) },
    responses: {
      200: {
        description: 'The transcript',
        content: {
          'application/json': { schema: z.object({ id: z.string(), segments: z.array(SegmentSchema) }) },
          'text/plain': { schema: z.string() },
          'application/x-subrip': { schema: z.string() },
          'text/vtt': { schema: z.string() },
        },
      },
      ...common,
      404: error('Guide not found, or it has no transcript'),
    },
  }),
  async (c) =>
    transcriptResponse(await findGuide(c.req.valid('param').id, c.get('userId')), c.req.valid('query').format)
)

app.openapi(
  route({
    method: 'get',
    path: '/{id}/video',
    operationId: 'getGuideVideo',
    summary: 'Download the uploaded video',
    description: 'Supports `Range` requests.',
    request: { params: idParam },
    responses: {
      200: binary(['application/octet-stream'], 'The recording'),
      206: binary(['application/octet-stream'], 'Part of the recording (Range request)'),
      ...common,
      404: error('Guide or video not found'),
    },
  }),
  async (c) => {
    const guide = await findGuide(c.req.valid('param').id, c.get('userId'))
    if (!guide.video) throw new HTTPException(404, { message: 'Video not found' })
    return serveGuideFile(guide, guide.video, { disposition: 'attachment', range: c.req.header('Range') })
  }
)

app.openapi(
  route({
    method: 'get',
    path: '/{id}/frames',
    operationId: 'listGuideFrames',
    summary: 'List screenshots',
    request: { params: idParam },
    responses: {
      200: json(
        z.object({ id: z.string(), status: GuideSchema.shape.status, frames: z.array(FrameSchema) }),
        'The extracted screenshots'
      ),
      ...withGuide,
    },
  }),
  async (c) => {
    const guide = await findGuide(c.req.valid('param').id, c.get('userId'))
    const speech = segmentsByFrame(guide.transcriptSegments ?? [], guide.frames.length, guide.interval)
    return c.json(
      {
        id: guide.id,
        status: guide.status,
        frames: guide.frames.map((name, i) => ({
          index: i + 1,
          name,
          timestampSeconds: i * guide.interval,
          transcript: speech[i]!.map((s) => s.text).join(' '),
          url: `/api/guides/${guide.id}/frames/${i + 1}`,
        })),
      },
      200
    )
  }
)

app.openapi(
  route({
    method: 'get',
    path: '/{id}/frames/{index}',
    operationId: 'getGuideFrame',
    summary: 'Get a screenshot',
    request: {
      params: idParam.extend({
        index: z.coerce
          .number()
          .int()
          .min(1)
          .openapi({ type: 'integer', param: { name: 'index', in: 'path' }, description: '1-based', example: 1 }),
      }),
      query: z.object({ thumb: queryBool(false, 'Return a 480px-wide thumbnail') }),
    },
    responses: {
      200: binary(['image/png'], 'The screenshot'),
      ...common,
      404: error('Guide or frame not found'),
    },
  }),
  async (c) => {
    const { id, index } = c.req.valid('param')
    const guide = await findGuide(id, c.get('userId'))
    const name = guide.frames[index - 1]
    if (!name) throw new HTTPException(404, { message: `Frame ${index} not found` })
    return serveGuideFile(guide, name, { thumb: c.req.valid('query').thumb ? '480x0' : undefined })
  }
)

app.openapi(
  route({
    method: 'delete',
    path: '/{id}',
    operationId: 'deleteGuide',
    summary: 'Delete a guide',
    description: 'Removes the guide and all its files.',
    request: { params: idParam },
    responses: {
      204: { description: 'Deleted' },
      ...withGuide,
      409: error('The guide is still processing'),
    },
  }),
  async (c) => {
    const guide = await findGuide(c.req.valid('param').id, c.get('userId'))
    if (isRunning(guide)) throw new HTTPException(409, { message: 'Guide is still processing' })
    await deleteGuide(guide.id)
    return c.body(null, 204)
  }
)

export default app
