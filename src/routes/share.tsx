// Public, read-only guide pages for share links: /s/<token>. No sign-in; the
// token is the access check. The original video is never served here.

import { Hono } from 'hono'
import type { Context } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { resolveShareLink } from '../lib/shareLinks'
import type { AppEnv } from '../middleware'
import { GuidePage } from '../views/pages'
import { frameResponse, pdfResponse, relatedFileResponse, transcriptFormat, transcriptResponse, zipResponse } from './shared'

const app = new Hono<AppEnv>()

app.use('/s/*', async (c, next) => {
  await next()
  // Keep shared guides out of search engines, and the token out of Referer headers
  c.header('X-Robots-Tag', 'noindex, nofollow')
  c.header('Referrer-Policy', 'no-referrer')
})

async function sharedGuide(c: Context<AppEnv>) {
  const shared = await resolveShareLink(c.req.param('token') ?? '')
  if (!shared) throw new HTTPException(404, { message: 'This link has expired, was revoked, or never existed.' })
  return shared.guide
}

app.get('/s/:token', async (c) => {
  const guide = await sharedGuide(c)
  return c.html(<GuidePage guide={guide} base={`/s/${c.req.param('token')}`} shared />)
})

app.get('/s/:token/pdf', async (c) => pdfResponse(await sharedGuide(c), c.req.query('download') === 'true'))

app.get('/s/:token/zip', async (c) => zipResponse(await sharedGuide(c)))

app.get('/s/:token/frames/:index', async (c) =>
  frameResponse(await sharedGuide(c), c.req.param('index'), c.req.query('thumb') === 'true')
)

app.get('/s/:token/files/:name', async (c) => relatedFileResponse(await sharedGuide(c), c.req.param('name')))

app.get('/s/:token/transcript/:format', async (c) => {
  const guide = await sharedGuide(c)
  const format = transcriptFormat.safeParse(c.req.param('format'))
  if (!format.success) throw new HTTPException(404, { message: 'Unknown transcript format' })
  return transcriptResponse(guide, format.data)
})

export default app
