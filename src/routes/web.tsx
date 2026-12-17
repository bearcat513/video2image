// The web UI: sign in, upload recordings, manage guides and API keys.
// Pages are rendered on the server with hono/jsx and use plain HTML forms.

import { Hono } from 'hono'
import { csrf } from 'hono/csrf'
import { HTTPException } from 'hono/http-exception'
import * as z from 'zod'
import { createApiKey, listApiKeys, revokeApiKey } from '../lib/apiKeys'
import { serveGuideFile } from '../lib/files'
import { deleteGuide, getGuide, type Guide, isRunning, listGuides, processGuide } from '../lib/guides'
import { formLimit, uploadLimit } from '../lib/limits'
import { signIn, signOut } from '../lib/session'
import { type AppEnv, requireUser } from '../middleware'
import { GuidePage, GuidesPage, KeysPage, LoginPage } from '../views/pages'
import { guideZipResponse } from '../lib/zip'
import { recordId, startGuide, transcriptFormat, transcriptResponse, uploadSchema } from './guides'

const app = new Hono<AppEnv>()

// This app is mounted at '/', so its middleware is scoped to the UI's own
// paths: a bare app.use() would also run for /api requests that fall through.
const PROTECTED = ['/', '/guides', '/guides/*', '/keys', '/keys/*']

// Forms post with the session cookie, so reject posts from other sites
const sameOrigin = csrf({
  origin: (origin, c) => origin === new URL(c.req.url).origin || origin === process.env.APP_URL,
})
for (const path of ['/login', '/logout', ...PROTECTED]) app.use(path, sameOrigin)

/** Only redirect to paths on this site after signing in. */
const safeNext = (next: string | undefined) => (next?.startsWith('/') && !next.startsWith('//') ? next : '/')

// ------------------------------------------------------------------ sign in

app.get('/login', (c) => c.html(<LoginPage next={safeNext(c.req.query('next'))} />))

app.post('/login', formLimit, async (c) => {
  const form = await c.req.parseBody()
  const email = typeof form.email === 'string' ? form.email.trim() : ''
  const password = typeof form.password === 'string' ? form.password : ''
  const next = safeNext(typeof form.next === 'string' ? form.next : undefined)

  if (email && password && (await signIn(c, email, password))) return c.redirect(next, 303)
  c.status(401)
  return c.html(<LoginPage error="Wrong email or password." email={email} next={next} />)
})

app.post('/logout', (c) => {
  signOut(c)
  return c.redirect('/login', 303)
})

// Everything below needs a signed-in user
for (const path of PROTECTED) app.use(path, requireUser)

async function findGuide(id: string, userId: string): Promise<Guide> {
  const guide = recordId.safeParse(id).success ? await getGuide(id, userId) : null
  if (!guide) throw new HTTPException(404, { message: 'Guide not found' })
  return guide
}

// ------------------------------------------------------------------ guides

app.get('/', async (c) => {
  const user = c.get('user')!
  return c.html(<GuidesPage user={user} guides={await listGuides(user.id)} />)
})

app.post('/guides', uploadLimit, async (c) => {
  const user = c.get('user')!
  const parsed = uploadSchema.safeParse(await c.req.parseBody())
  let error: string
  if (parsed.success) {
    try {
      const guide = await startGuide(user.id, parsed.data.video, parsed.data.interval)
      void processGuide(guide, parsed.data.video)
      return c.redirect(`/guides/${guide.id}`, 303)
    } catch (err) {
      if (!(err instanceof HTTPException)) throw err
      error = err.message
      c.status(err.status)
    }
  } else {
    error = parsed.error.issues.map((i) => `${i.path.join('.') || 'form'}: ${i.message}`).join('; ')
    c.status(400)
  }
  return c.html(<GuidesPage user={user} guides={await listGuides(user.id)} error={error} />)
})

app.get('/guides/:id', async (c) => {
  const user = c.get('user')!
  return c.html(<GuidePage user={user} guide={await findGuide(c.req.param('id'), user.id)} />)
})

app.get('/guides/:id/pdf', async (c) => {
  const guide = await findGuide(c.req.param('id'), c.get('userId'))
  if (guide.status !== 'completed' || !guide.pdf) throw new HTTPException(409, { message: 'PDF not available yet' })
  return serveGuideFile(guide, guide.pdf, {
    downloadName: `${guide.videoName}.pdf`,
    disposition: c.req.query('download') === 'true' ? 'attachment' : 'inline',
  })
})

app.get('/guides/:id/zip', async (c) => {
  const guide = await findGuide(c.req.param('id'), c.get('userId'))
  if (guide.status !== 'completed') throw new HTTPException(409, { message: 'The zip is available once the guide is finished' })
  return guideZipResponse(guide)
})

app.get('/guides/:id/transcript/:format', async (c) => {
  const guide = await findGuide(c.req.param('id'), c.get('userId'))
  const format = transcriptFormat.safeParse(c.req.param('format'))
  if (!format.success) throw new HTTPException(404, { message: 'Unknown transcript format' })
  return transcriptResponse(guide, format.data)
})

app.get('/guides/:id/video', async (c) => {
  const guide = await findGuide(c.req.param('id'), c.get('userId'))
  if (!guide.video) throw new HTTPException(404, { message: 'Video not found' })
  return serveGuideFile(guide, guide.video, { disposition: 'attachment', range: c.req.header('Range') })
})

app.get('/guides/:id/frames/:index', async (c) => {
  const guide = await findGuide(c.req.param('id'), c.get('userId'))
  const name = guide.frames[Number(c.req.param('index')) - 1]
  if (!name) throw new HTTPException(404, { message: 'Screenshot not found' })
  return serveGuideFile(guide, name, { thumb: c.req.query('thumb') === 'true' ? '480x0' : undefined })
})

app.post('/guides/:id/delete', async (c) => {
  const guide = await findGuide(c.req.param('id'), c.get('userId'))
  if (isRunning(guide)) throw new HTTPException(409, { message: 'Guide is still processing' })
  await deleteGuide(guide.id)
  return c.redirect('/', 303)
})

// ------------------------------------------------------------------ API keys

app.get('/keys', async (c) => {
  const user = c.get('user')!
  return c.html(<KeysPage user={user} keys={await listApiKeys(user.id)} />)
})

const keyName = z.string().trim().min(1, 'Enter a name').max(100, 'The name is too long (100 characters at most)')

app.post('/keys', async (c) => {
  const user = c.get('user')!
  const parsed = keyName.safeParse((await c.req.parseBody()).name)
  if (!parsed.success) {
    c.status(400)
    return c.html(
      <KeysPage user={user} keys={await listApiKeys(user.id)} error={parsed.error.issues[0]!.message} />
    )
  }
  const { key, apiKey } = await createApiKey(user.id, parsed.data)
  // Rendered directly (no redirect) so the key is shown exactly once
  c.status(201)
  c.header('Cache-Control', 'no-store')
  return c.html(
    <KeysPage user={user} keys={await listApiKeys(user.id)} created={{ key, name: apiKey.name }} />
  )
})

app.post('/keys/:id/revoke', async (c) => {
  const id = c.req.param('id')
  if (!recordId.safeParse(id).success || !(await revokeApiKey(id, c.get('userId')))) {
    throw new HTTPException(404, { message: 'API key not found or already revoked' })
  }
  return c.redirect('/keys', 303)
})

export default app
