import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { logger } from 'hono/logger'
import { loadJobs } from './lib/jobs'
import { missingDependencies } from './lib/media'
import { type AppEnv, requireApiKey, trackRequests } from './middleware'
import guides from './routes/guides'

await loadJobs()

const app = new Hono<AppEnv>()

app.use(logger())
app.use(trackRequests)

app.get('/', (c) =>
  c.json({
    name: 'video-2-image',
    description:
      'Turn a screen recording into a process guide: screenshots every N seconds combined into a PDF.',
    auth: '/api/* requires an API key: Authorization: Bearer <key> or X-API-Key: <key>',
    endpoints: {
      'GET /health': 'Check that ffmpeg and ImageMagick are available',
      'POST /api/guides': 'multipart/form-data: video=<file>, interval=<seconds, default 2>; ?wait=true to block',
      'GET /api/guides': 'List guides',
      'GET /api/guides/:id': 'Guide status',
      'GET /api/guides/:id/pdf': 'Download the PDF (?download=false to view inline)',
      'GET /api/guides/:id/frames': 'List extracted screenshots',
      'GET /api/guides/:id/frames/:index': 'A single screenshot (PNG, 1-based)',
      'DELETE /api/guides/:id': 'Delete a guide and its files',
    },
  })
)

app.get('/health', (c) => {
  const missing = missingDependencies()
  return c.json(
    { ok: missing.length === 0, missing },
    missing.length === 0 ? 200 : 503
  )
})

app.use('/api/*', requireApiKey)
app.route('/api/guides', guides)

app.notFound((c) => c.json({ error: 'Not found' }, 404))

app.onError((err, c) => {
  if (err instanceof HTTPException) {
    // Validation failures from defineHandler() carry their issues in cause
    const cause = err.cause as { issues?: unknown } | undefined
    if (cause?.issues) return err.getResponse()
    return c.json({ error: err.message }, err.status)
  }
  console.error(err)
  return c.json({ error: 'Internal Server Error' }, 500)
})

export default app
