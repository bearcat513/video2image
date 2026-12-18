import { swaggerUI } from '@hono/swagger-ui'
import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi'
import type { Context } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { logger } from 'hono/logger'
import { backfillGuideSizes } from './lib/guides'
import { MAX_REQUEST_BYTES, MAX_UPLOAD_MB, relatedFilesLimit, STORAGE_QUOTA_BYTES, uploadLimit } from './lib/limits'
import { hasQpdf, missingDependencies } from './lib/media'
import { connectPocketBase, pb } from './lib/pb'
import { startQueue } from './lib/queue'
import { startRequestLogCleanup } from './lib/requestLog'
import { ensureCollections } from './lib/schema'
import { transcriptionUnavailable } from './lib/transcribe'
import { type AppEnv, limitUploads, requireApiKey, trackRequests } from './middleware'
import favicon from './routes/favicon'
import guides, { validationHook } from './routes/guides'
import share from './routes/share'
import web from './routes/web'
import { htmlError } from './views/layout'

await connectPocketBase()
await ensureCollections()
await startQueue()
startRequestLogCleanup()
if (STORAGE_QUOTA_BYTES > 0) void backfillGuideSizes().catch((err) => console.error('Backfilling guide sizes failed', err))
if (!hasQpdf()) console.warn('qpdf is not installed: PDFs are built in one ImageMagick call, which needs more memory')

const app = new OpenAPIHono<AppEnv>({ defaultHook: validationHook })

// Registered before the loggers, so icon requests don't fill the request log
app.route('/', favicon)

app.use(logger())
app.use(trackRequests)

const HealthSchema = z
  .object({
    ok: z.boolean(),
    missing: z.array(z.string()).openapi({ description: 'Required tools that are not installed' }),
    pocketbase: z.boolean(),
    qpdf: z.boolean().openapi({ description: 'Whether qpdf is installed. Optional: without it, PDFs need more memory' }),
    transcription: z.object({ available: z.boolean(), problem: z.string().nullable() }),
  })
  .openapi('Health')

app.openapi(
  createRoute({
    method: 'get',
    path: '/health',
    operationId: 'health',
    tags: ['Server'],
    security: [],
    summary: 'Health check',
    description:
      'Whether ffmpeg, ImageMagick and PocketBase are available, and whether qpdf and transcription are. No API key needed.',
    responses: {
      200: { content: { 'application/json': { schema: HealthSchema } }, description: 'Healthy' },
      503: { content: { 'application/json': { schema: HealthSchema } }, description: 'A required dependency is missing' },
    },
  }),
  async (c) => {
    const missing = missingDependencies()
    const pocketbase = await pb.health.check().then(() => true, () => false)
    const ok = missing.length === 0 && pocketbase
    // Transcription is optional: guides still complete without it
    const transcriptionProblem = await transcriptionUnavailable()
    const transcription = { available: !transcriptionProblem, problem: transcriptionProblem }
    const body = { ok, missing, pocketbase, qpdf: hasQpdf(), transcription }
    return ok ? c.json(body, 200) : c.json(body, 503)
  }
)

// Registered before the API key middleware, so it stays public
app.get('/api', (c) =>
  c.json({
    name: 'video-2-image',
    description:
      'Turn a screen recording into a process guide: screenshots every N seconds combined into a PDF.',
    auth: '/api/* requires an API key: Authorization: Bearer <key> or X-API-Key: <key>. Create keys at /keys.',
    docs: '/docs',
    openapi: '/api/openapi.json',
    endpoints: {
      'GET /health': 'Check that ffmpeg and ImageMagick are available',
      'POST /api/guides': `multipart/form-data: video=<file, up to ${MAX_UPLOAD_MB} MB>, interval=<seconds, default 2>, callbackUrl=<optional webhook URL>; ?wait=true to block`,
      'GET /api/guides': 'List your guides (?page, ?perPage, ?search by name, description or tag)',
      'GET /api/guides/:id': 'Guide status, progress and queue position',
      'PATCH /api/guides/:id': 'Edit a completed guide\'s description and tags (JSON: {"description": "...", "tags": ["..."]})',
      'POST /api/guides/:id/files': 'Attach related files to a completed guide (multipart/form-data: files=<file>, repeatable)',
      'GET /api/guides/:id/files/:fileId': 'Download a related file',
      'DELETE /api/guides/:id/files/:fileId': 'Remove a related file',
      'GET /api/guides/:id/events': 'Follow progress as server-sent events',
      'POST /api/guides/:id/retry': 'Queue a failed guide again',
      'GET /api/guides/:id/pdf': 'Download the PDF (?download=false to view inline)',
      'GET /api/guides/:id/video': 'Download the uploaded video',
      'GET /api/guides/:id/zip': 'Download the PDF, screenshots, transcript and related files as a zip',
      'GET /api/guides/:id/transcript': 'Download the transcript (?format=txt, srt, vtt or json)',
      'GET /api/guides/:id/frames': 'List extracted screenshots',
      'GET /api/guides/:id/frames/:index': 'A single screenshot (PNG, 1-based; ?thumb=true for a thumbnail)',
      'DELETE /api/guides/:id': 'Delete a guide and its files',
      'POST /api/guides/:id/share-links': 'Create a public read-only link (JSON: {"expiresInDays": 7})',
      'GET /api/guides/:id/share-links': "List a guide's share links",
      'DELETE /api/guides/:id/share-links/:linkId': 'Revoke a share link',
    },
  })
)

// OpenAPI spec and docs page: public, registered before the API key middleware
app.openAPIRegistry.registerComponent('securitySchemes', 'bearerAuth', {
  type: 'http',
  scheme: 'bearer',
  description: 'An API key, created at /keys: `Authorization: Bearer <key>`',
})
app.openAPIRegistry.registerComponent('securitySchemes', 'apiKeyHeader', {
  type: 'apiKey',
  in: 'header',
  name: 'X-API-Key',
  description: 'The same API key, sent as `X-API-Key: <key>`',
})
app.doc31('/api/openapi.json', {
  openapi: '3.1.0',
  info: {
    title: 'video-2-image API',
    version: '1.0.0',
    description:
      'Turn a screen recording into a process guide: screenshots every N seconds combined into a PDF, with an optional transcript.',
  },
  // Relative, so "Try it out" uses whatever host and scheme served the page (also behind a proxy)
  servers: [{ url: '/' }],
})
app.get('/docs', swaggerUI({ url: '/api/openapi.json', title: 'video-2-image API' }))

app.use('/api/*', requireApiKey)
// Uploads and retries: the rate limit first, so a rejected upload isn't received
app.use('/api/guides', limitUploads, uploadLimit)
app.use('/api/guides/:id/retry', limitUploads)
app.use('/api/guides/:id/files', relatedFilesLimit)
app.route('/api/guides', guides)

// Public share pages: /s/<token>
app.route('/', share)

// Web UI: sign in, guides, API keys, webhooks
app.route('/', web)

/** Browsers get an HTML page; API clients get JSON. */
const wantsHtml = (c: Context) =>
  !c.req.path.startsWith('/api') && (c.req.header('Accept') ?? '').includes('text/html')

app.notFound((c) => (wantsHtml(c) ? htmlError(c, 404, 'This page does not exist.') : c.json({ error: 'Not found' }, 404)))

app.onError((err, c) => {
  if (err instanceof HTTPException) {
    if (wantsHtml(c)) return htmlError(c, err.status, err.message)
    return c.json({ error: err.message }, err.status)
  }
  console.error(err)
  if (wantsHtml(c)) return htmlError(c, 500, 'Internal Server Error')
  return c.json({ error: 'Internal Server Error' }, 500)
})

export default {
  fetch: app.fetch,
  maxRequestBodySize: MAX_REQUEST_BYTES,
  // Seconds. The connection is quiet while a big upload is copied to
  // PocketBase; Bun's default of 10 could cut it off. 255 is the maximum.
  idleTimeout: 255,
}
