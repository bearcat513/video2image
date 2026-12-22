import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi'
import type { Hook } from '@hono/zod-openapi'
import { HTTPException } from 'hono/http-exception'
import { publicOrigin } from '../lib/clientIp'
import { frameTimes, getGuide, GUIDE_MODES, type Guide, listGuides, MAX_DESCRIPTION_LENGTH, MAX_TAG_LENGTH, MAX_TAGS } from '../lib/guides'
import { MAX_FRAMES, MAX_RELATED_FILE_MB, MAX_RELATED_FILES, MAX_RELATED_UPLOAD_MB, MAX_UPLOAD_MB, UPLOAD_RATE_LIMIT } from '../lib/limits'
import { presentGuide } from '../lib/present'
import { queuePosition, queuePositions, waitForGuide } from '../lib/queue'
import { createShareLink, isActive, listShareLinks, revokeShareLink, SHARE_EXPIRY_DAYS, type ShareLink, shareUrl } from '../lib/shareLinks'
import { segmentsByFrame } from '../lib/transcribe'
import type { ReceivedFile } from '../lib/upload'
import type { AppEnv } from '../middleware'
import {
  attachFiles,
  deleteRelatedFile,
  frameIndex,
  frameResponse,
  guideEvents,
  pdfResponse,
  recordId,
  relatedFileName,
  relatedFileResponse,
  removeGuide,
  requireCompleted,
  retryGuide,
  startGuide,
  transcriptFormat,
  transcriptResponse,
  updateDetails,
  videoResponse,
  withRelatedFilesForm,
  withVideoForm,
  zipResponse,
} from './shared'

/** Validation failures: `{ error: 'Validation failed', issues: [{ slot, issues: [{ message, path }] }] }`. */
export const validationHook: Hook<unknown, AppEnv, string, unknown> = (result, c) => {
  if (result.success) return
  return c.json(validationError(result.target, result.error), 400)
}

function validationError(slot: string, error: z.ZodError): z.infer<typeof ValidationErrorSchema> {
  const issues = error.issues.map(({ message, path }) => (path.length ? { message, path: path.map(String).join('.') } : { message }))
  return { error: 'Validation failed', issues: [{ slot, issues }] }
}

const app = new OpenAPIHono<AppEnv>({ defaultHook: validationHook })

// ── Schemas ────────────────────────────────────────────────────────────────

const idParam = z.object({
  id: recordId.openapi({ param: { name: 'id', in: 'path' }, example: 'a1b2c3d4e5f6g7h' }),
})

/** `true`/`false`, `1`/`0`, `yes`/`no` in a query string. */
const queryBool = (fallback: boolean, description: string) =>
  z.stringbool().default(fallback).openapi({ type: 'boolean', default: fallback, description })

/**
 * The fields of an upload, checked after the form is received. The form isn't
 * declared to the validator, which would read the whole video into memory;
 * uploadBody describes it for the OpenAPI document.
 */
export const uploadSchema = z.object({
  video: z.custom<ReceivedFile>((v) => v !== undefined, { message: 'video must be a file upload' }),
  interval: z.coerce.number().positive().max(3600).default(2),
  mode: z.enum(GUIDE_MODES).default('interval'),
})

/** The API also takes a webhook URL for this guide only. */
const apiUploadSchema = uploadSchema.extend({
  callbackUrl: z
    .string()
    .trim()
    .max(2000)
    .optional()
    .transform((v) => v || undefined),
})

const uploadBody = {
  type: 'object' as const,
  required: ['video'],
  properties: {
    video: {
      type: 'string' as const,
      format: 'binary',
      description: `The screen recording (any format ffmpeg reads), up to ${MAX_UPLOAD_MB} MB`,
    },
    interval: {
      type: 'number' as const,
      exclusiveMinimum: 0,
      maximum: 3600,
      default: 2,
      description: 'Seconds between screenshots',
      example: 2,
    },
    mode: {
      type: 'string' as const,
      enum: [...GUIDE_MODES],
      default: 'interval',
      description: '`interval` keeps every screenshot; `changes` leaves out the ones where nothing changed since the last',
    },
    callbackUrl: {
      type: 'string' as const,
      format: 'uri',
      maxLength: 2000,
      description:
        "Where to POST the guide when it's completed or fails, instead of your default webhook. " +
        'Signed with your webhook secret (see the Webhooks page).',
      example: 'https://example.com/hooks/video-2-image',
    },
  },
}

const relatedFilesBody = {
  type: 'object' as const,
  required: ['files'],
  properties: { files: { type: 'array' as const, items: { type: 'string' as const, format: 'binary' } } },
}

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

const ProgressSchema = z
  .object({
    step: z.string().openapi({ example: 'Extracting screenshots' }),
    done: z.number().int(),
    total: z.number().int().openapi({ description: '0 when unknown' }),
  })
  .openapi('Progress')

const RelatedFileSchema = z
  .object({
    id: z.string().openapi({ description: 'The stored name, used in its URL', example: 'meeting_notes_x8k2m4p9q1.pdf' }),
    name: z.string().openapi({ example: 'meeting_notes.pdf' }),
    url: z.string(),
  })
  .openapi('RelatedFile')

const GuideSchema = z
  .object({
    id: z.string(),
    status: z.enum(['queued', 'processing', 'completed', 'failed']),
    videoName: z.string().openapi({ description: 'Original file name without extension' }),
    intervalSeconds: z.number(),
    mode: z.enum(GUIDE_MODES).openapi({ description: 'interval: every screenshot is kept. changes: repeats are left out' }),
    durationSeconds: z.number().nullable().openapi({ description: 'Length of the video; null when unknown' }),
    width: z.number().int().nullable(),
    height: z.number().int().nullable(),
    frameCount: z.number().int(),
    sizeBytes: z.number().int().openapi({ description: 'Storage used by the video and everything made from it' }),
    queuePosition: z.number().int().nullable().openapi({ description: 'While queued: 1 = next to be processed' }),
    progress: ProgressSchema.nullable().openapi({ description: 'While processing: the current step' }),
    error: z.object({ message: z.string(), details: z.string().optional() }).nullable(),
    transcript: z.object({
      status: z.enum(['completed', 'no_audio', 'failed']).nullable(),
      error: z.string().nullable(),
      text: z.string().nullable(),
    }),
    webhook: z.object({
      url: z.string().nullable().openapi({ description: "This guide's own callbackUrl, if it has one" }),
      status: z.enum(['pending', 'delivered', 'failed']).nullable(),
      error: z.string().nullable(),
    }),
    description: z.string().nullable().openapi({ description: 'Added by the owner once the guide is completed' }),
    tags: z.array(z.string()),
    files: z.array(RelatedFileSchema).openapi({ description: 'Related files the owner attached' }),
    createdAt: z.string(),
    updatedAt: z.string(),
    links: z.object({
      self: z.string(),
      events: z.string(),
      frames: z.string(),
      video: z.string().nullable(),
      pdf: z.string().nullable(),
      zip: z.string().nullable(),
      transcript: z.string().nullable(),
    }),
  })
  .openapi('Guide')

const ShareLinkSchema = z
  .object({
    id: z.string(),
    url: z.string().openapi({ example: 'https://video2image.example.com/s/k3J9...' }),
    expiresAt: z.string().nullable().openapi({ description: 'null: never expires' }),
    revokedAt: z.string().nullable(),
    active: z.boolean(),
    lastViewedAt: z.string().nullable(),
    createdAt: z.string(),
  })
  .openapi('ShareLink')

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
  401: error('Missing, invalid, expired or revoked API key'),
  403: error('The API key is read-only'),
} as const
const withGuide = { ...common, 404: error('Guide not found') } as const
const rateLimited = error(`More than ${UPLOAD_RATE_LIMIT} uploads and retries in the last hour. See the Retry-After header`)

/** Either header works: see the security schemes registered in index.ts. */
const security: Record<string, string[]>[] = [{ bearerAuth: [] }, { apiKeyHeader: [] }]
const route = <R extends Parameters<typeof createRoute>[0]>(r: R) => createRoute({ tags: ['Guides'], security, ...r })

// ── Helpers ────────────────────────────────────────────────────────────────

async function findGuide(id: string, userId: string): Promise<Guide> {
  const guide = await getGuide(id, userId)
  if (!guide) throw new HTTPException(404, { message: `Guide not found: ${id}` })
  return guide
}

function presentLink(origin: string, link: ShareLink): z.infer<typeof ShareLinkSchema> {
  return {
    id: link.id,
    url: shareUrl(origin, link),
    expiresAt: link.expiresAt || null,
    revokedAt: link.revokedAt || null,
    active: isActive(link),
    lastViewedAt: link.lastViewedAt || null,
    createdAt: link.created,
  }
}

// ── Routes ─────────────────────────────────────────────────────────────────

app.openapi(
  route({
    method: 'post',
    path: '/',
    operationId: 'createGuide',
    summary: 'Create a guide',
    description:
      'Upload a recording. It is checked (it must be a video, and make at most ' +
      `${MAX_FRAMES || 'any number of'} screenshots), stored and queued; guides are processed in the order they arrive. ` +
      'Returns 202 with the queued guide: follow `links.events` for progress, poll `links.self`, or set a webhook. ' +
      'Add `?wait=true` to block until it finishes and get the final guide back.',
    request: {
      body: { required: true, content: { 'multipart/form-data': { schema: uploadBody } } },
      query: z.object({ wait: queryBool(false, 'Block until the guide is finished') }),
    },
    responses: {
      201: json(GuideSchema, 'Finished guide (with `?wait=true`)'),
      202: json(GuideSchema, 'Guide accepted and queued'),
      ...common,
      413: error(`The video is larger than ${MAX_UPLOAD_MB} MB, too large for storage, or over your storage quota`),
      422: json(GuideSchema, 'Processing failed (with `?wait=true`)'),
      429: rateLimited,
      502: error('File storage rejected the upload'),
      507: error('The server has no disk space left'),
      503: error('ffmpeg or ImageMagick is missing on the server, or PocketBase is unreachable'),
    },
  }),
  async (c) => {
    const result = await withVideoForm(c, async ({ fields, files }) => {
      const form = apiUploadSchema.safeParse({ ...fields, video: files[0] })
      return form.success ? startGuide(c.get('userId'), form.data.video, form.data) : form.error
    })
    // The cast: zod-openapi doesn't match this to the 400 response declared above, though it has the same shape
    if (result instanceof z.ZodError) return c.json(validationError('form', result), 400) as never
    const guide = result
    c.header('Location', `/api/guides/${guide.id}`)

    if (c.req.valid('query').wait) {
      const done = await waitForGuide(guide.id)
      return done.status === 'completed' ? c.json(presentGuide(done), 201) : c.json(presentGuide(done), 422)
    }
    return c.json(presentGuide(guide, { queuePosition: await queuePosition(guide) }), 202)
  }
)

app.openapi(
  route({
    method: 'get',
    path: '/',
    operationId: 'listGuides',
    summary: 'List guides',
    description: "The key owner's guides, newest first, a page at a time.",
    request: {
      query: z.object({
        page: z.coerce.number().int().min(1).default(1).openapi({ type: 'integer', default: 1 }),
        perPage: z.coerce.number().int().min(1).max(200).default(50).openapi({ type: 'integer', default: 50, maximum: 200 }),
        search: z.string().trim().max(200).optional().openapi({ description: 'Only guides whose name, description or tags contain this' }),
      }),
    },
    responses: {
      200: json(
        z.object({
          guides: z.array(GuideSchema),
          page: z.number().int(),
          perPage: z.number().int(),
          totalItems: z.number().int(),
          totalPages: z.number().int(),
        }),
        'A page of your guides'
      ),
      ...common,
    },
  }),
  async (c) => {
    const { page, perPage, search } = c.req.valid('query')
    const result = await listGuides(c.get('userId'), { page, perPage, search })
    const positions = result.items.some((g) => g.status === 'queued') ? await queuePositions() : new Map<string, number>()
    return c.json(
      {
        guides: result.items.map((g) => presentGuide(g, { queuePosition: positions.get(g.id) ?? null })),
        page: result.page,
        perPage: result.perPage,
        totalItems: result.totalItems,
        totalPages: result.totalPages,
      },
      200
    )
  }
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
  async (c) => {
    const guide = await findGuide(c.req.valid('param').id, c.get('userId'))
    return c.json(presentGuide(guide, { queuePosition: await queuePosition(guide) }), 200)
  }
)

app.openapi(
  route({
    method: 'get',
    path: '/{id}/events',
    operationId: 'getGuideEvents',
    summary: 'Follow progress (server-sent events)',
    description:
      'A `text/event-stream` with an `update` event, whose data is the guide as JSON, now and whenever its ' +
      'status, progress or queue position changes. The stream ends once the guide is completed or failed. ' +
      '`ping` events are sent every 20 seconds to keep the connection open.',
    request: { params: idParam },
    responses: {
      200: { content: { 'text/event-stream': { schema: z.string() } }, description: 'The event stream' },
      ...withGuide,
    },
  }),
  async (c) => guideEvents(c, await findGuide(c.req.valid('param').id, c.get('userId')))
)

app.openapi(
  route({
    method: 'post',
    path: '/{id}/retry',
    operationId: 'retryGuide',
    summary: 'Retry a failed guide',
    description:
      'Queue a failed guide again, using the video that is already stored. Its screenshots, PDF and transcript ' +
      'from the failed attempt are deleted. Counts toward the upload rate limit.',
    request: { params: idParam },
    responses: {
      202: json(GuideSchema, 'Guide queued again'),
      ...withGuide,
      409: error('The guide has not failed, or its video is no longer stored'),
      429: rateLimited,
    },
  }),
  async (c) => {
    const guide = await retryGuide(await findGuide(c.req.valid('param').id, c.get('userId')))
    return c.json(presentGuide(guide, { queuePosition: await queuePosition(guide) }), 202)
  }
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
  async (c) => pdfResponse(await findGuide(c.req.valid('param').id, c.get('userId')), c.req.valid('query').download)
)

app.openapi(
  route({
    method: 'get',
    path: '/{id}/zip',
    operationId: 'getGuideZip',
    summary: 'Download everything as a zip',
    description: 'The PDF, screenshots, transcript and related files in one zip.',
    request: { params: idParam },
    responses: {
      200: binary(['application/zip'], 'The zip'),
      ...withGuide,
      409: error('The guide is not completed'),
      413: error('The guide is over 4 GB, too large for a zip'),
    },
  }),
  async (c) => zipResponse(await findGuide(c.req.valid('param').id, c.get('userId')))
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
  async (c) => videoResponse(await findGuide(c.req.valid('param').id, c.get('userId')), c.req.header('Range'))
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
    const times = frameTimes(guide)
    const speech = segmentsByFrame(guide.transcriptSegments ?? [], times)
    return c.json(
      {
        id: guide.id,
        status: guide.status,
        frames: guide.frames.map((name, i) => ({
          index: i + 1,
          name,
          timestampSeconds: times[i]!,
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
        index: frameIndex.openapi({
          type: 'integer',
          param: { name: 'index', in: 'path' },
          description: '1-based',
          example: 1,
        }),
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
    return frameResponse(await findGuide(id, c.get('userId')), index, c.req.valid('query').thumb)
  }
)

app.openapi(
  route({
    method: 'delete',
    path: '/{id}',
    operationId: 'deleteGuide',
    summary: 'Delete a guide',
    description: 'Removes the guide, all its files and its share links.',
    request: { params: idParam },
    responses: {
      204: { description: 'Deleted' },
      ...withGuide,
      409: error('The guide is still processing'),
    },
  }),
  async (c) => {
    await removeGuide(await findGuide(c.req.valid('param').id, c.get('userId')))
    return c.body(null, 204)
  }
)

// ── Details: description, tags and related files ───────────────────────────

const DetailsSchema = z
  .object({
    description: z
      .string()
      .max(MAX_DESCRIPTION_LENGTH)
      .nullable()
      .optional()
      .openapi({ description: `Up to ${MAX_DESCRIPTION_LENGTH} characters; null or "" clears it` }),
    tags: z
      .array(z.string().max(MAX_TAG_LENGTH))
      .max(MAX_TAGS)
      .optional()
      .openapi({
        description: `Replaces the tags: up to ${MAX_TAGS}, each up to ${MAX_TAG_LENGTH} characters without commas. Duplicates are dropped`,
        example: ['onboarding', 'billing'],
      }),
  })
  .openapi('GuideDetails')

app.openapi(
  route({
    method: 'patch',
    path: '/{id}',
    operationId: 'updateGuide',
    summary: "Edit a guide's description and tags",
    description: 'Only for completed guides. Fields you leave out are not changed.',
    request: { params: idParam, body: { required: true, content: { 'application/json': { schema: DetailsSchema } } } },
    responses: {
      200: json(GuideSchema, 'The updated guide'),
      ...withGuide,
      409: error('The guide is not completed'),
    },
  }),
  async (c) => {
    const guide = await findGuide(c.req.valid('param').id, c.get('userId'))
    const { description, tags } = c.req.valid('json')
    const updated = await updateDetails(guide, { description: description === null ? '' : description, tags })
    return c.json(presentGuide(updated), 200)
  }
)

const fileParams = idParam.extend({
  fileId: relatedFileName.openapi({ param: { name: 'fileId', in: 'path' }, example: 'meeting_notes_x8k2m4p9q1.pdf' }),
})

app.openapi(
  route({
    method: 'post',
    path: '/{id}/files',
    operationId: 'addGuideFiles',
    summary: 'Attach related files',
    description:
      `Only for completed guides. Send one or more \`files\` fields: up to ${MAX_RELATED_FILE_MB} MB each, ` +
      `${MAX_RELATED_UPLOAD_MB} MB per request, and ${MAX_RELATED_FILES} files per guide. They count toward your storage ` +
      'and are included in the zip and on share links.',
    request: {
      params: idParam,
      body: {
        required: true,
        content: {
          'multipart/form-data': { schema: relatedFilesBody },
        },
      },
    },
    responses: {
      201: json(GuideSchema, 'The guide with its files'),
      ...withGuide,
      409: error('The guide is not completed'),
      413: error('A file or the request is too large, or over your storage quota'),
      502: error('File storage rejected the upload'),
    },
  }),
  async (c) => {
    const guide = await findGuide(c.req.valid('param').id, c.get('userId'))
    requireCompleted(guide, 'adding files is')
    const updated = await withRelatedFilesForm(c, ({ files }) => attachFiles(guide, c.get('userId'), files))
    return c.json(presentGuide(updated), 201)
  }
)

app.openapi(
  route({
    method: 'get',
    path: '/{id}/files/{fileId}',
    operationId: 'getGuideFile',
    summary: 'Download a related file',
    request: { params: fileParams },
    responses: {
      200: binary(['application/octet-stream'], 'The file'),
      ...common,
      404: error('Guide or file not found'),
    },
  }),
  async (c) => {
    const { id, fileId } = c.req.valid('param')
    return relatedFileResponse(await findGuide(id, c.get('userId')), fileId)
  }
)

app.openapi(
  route({
    method: 'delete',
    path: '/{id}/files/{fileId}',
    operationId: 'deleteGuideFile',
    summary: 'Remove a related file',
    request: { params: fileParams },
    responses: { 204: { description: 'Removed' }, ...common, 404: error('Guide or file not found') },
  }),
  async (c) => {
    const { id, fileId } = c.req.valid('param')
    await deleteRelatedFile(await findGuide(id, c.get('userId')), fileId)
    return c.body(null, 204)
  }
)

// ── Share links ────────────────────────────────────────────────────────────

const linkParams = idParam.extend({
  linkId: recordId.openapi({ param: { name: 'linkId', in: 'path' }, example: 'q9w8e7r6t5y4u3i' }),
})

app.openapi(
  route({
    method: 'post',
    path: '/{id}/share-links',
    operationId: 'createShareLink',
    tags: ['Share links'],
    summary: 'Create a share link',
    description:
      'A public, read-only link to a completed guide: anyone with it can see the screenshots and transcript ' +
      'and download the PDF and zip, but not the original video. It works until it expires or is revoked.',
    request: {
      params: idParam,
      body: {
        required: false,
        content: {
          'application/json': {
            schema: z.object({
              expiresInDays: z
                .number()
                .int()
                .refine((d) => (SHARE_EXPIRY_DAYS as readonly number[]).includes(d), {
                  message: `expiresInDays must be one of ${SHARE_EXPIRY_DAYS.join(', ')}`,
                })
                .default(7)
                .openapi({ description: `One of ${SHARE_EXPIRY_DAYS.join(', ')}; 0 = never expires`, example: 7 }),
            }),
          },
        },
      },
    },
    responses: {
      201: json(ShareLinkSchema, 'The new link'),
      ...withGuide,
      409: error('The guide is not completed'),
    },
  }),
  async (c) => {
    const guide = requireCompleted(await findGuide(c.req.valid('param').id, c.get('userId')), 'sharing is')
    const body = c.req.valid('json') as { expiresInDays?: number } | undefined
    const link = await createShareLink(guide, body?.expiresInDays ?? 7)
    return c.json(presentLink(publicOrigin(c), link), 201)
  }
)

app.openapi(
  route({
    method: 'get',
    path: '/{id}/share-links',
    operationId: 'listShareLinks',
    tags: ['Share links'],
    summary: 'List share links',
    description: "A guide's share links, newest first, including expired and revoked ones.",
    request: { params: idParam },
    responses: { 200: json(z.object({ links: z.array(ShareLinkSchema) }), 'The links'), ...withGuide },
  }),
  async (c) => {
    const guide = await findGuide(c.req.valid('param').id, c.get('userId'))
    const origin = publicOrigin(c)
    return c.json({ links: (await listShareLinks(guide.id)).map((l) => presentLink(origin, l)) }, 200)
  }
)

app.openapi(
  route({
    method: 'delete',
    path: '/{id}/share-links/{linkId}',
    operationId: 'revokeShareLink',
    tags: ['Share links'],
    summary: 'Revoke a share link',
    request: { params: linkParams },
    responses: { 204: { description: 'Revoked' }, ...common, 404: error('Guide or link not found, or already revoked') },
  }),
  async (c) => {
    const { id, linkId } = c.req.valid('param')
    const guide = await findGuide(id, c.get('userId'))
    if (!(await revokeShareLink(guide.id, linkId))) {
      throw new HTTPException(404, { message: 'Share link not found or already revoked' })
    }
    return c.body(null, 204)
  }
)

export default app
