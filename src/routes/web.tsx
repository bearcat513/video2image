// The web UI: sign in, upload recordings, manage guides, share links, API
// keys, webhooks and the user's profile. Pages are rendered on the server with hono/jsx and use
// plain HTML forms.

import { Hono } from 'hono'
import type { Context } from 'hono'
import { csrf } from 'hono/csrf'
import { HTTPException } from 'hono/http-exception'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import * as z from 'zod'
import { createApiKey, KEY_SCOPES, listApiKeys, revokeApiKey } from '../lib/apiKeys'
import { clientIp, publicOrigin } from '../lib/clientIp'
import { getGuide, type Guide, listGuides, storageUsed } from '../lib/guides'
import { formLimit, LOGIN_RATE_LIMIT, STORAGE_QUOTA_BYTES } from '../lib/limits'
import { APP_URL } from '../lib/present'
import { queuePosition, queuePositions } from '../lib/queue'
import { RateLimiter } from '../lib/rateLimit'
import { changePassword, MAX_NAME_LENGTH, MIN_PASSWORD_LENGTH, signIn, signOut, updateName } from '../lib/session'
import { createShareLink, listShareLinks, revokeShareLink, SHARE_EXPIRY_DAYS, shareUrl } from '../lib/shareLinks'
import {
  ALLOW_PRIVATE,
  getWebhookSettings,
  regenerateWebhookSecret,
  saveWebhookUrl,
  sendTestWebhook,
  webhookUrlProblem,
} from '../lib/webhooks'
import { type AppEnv, checkUploadRate, formatWait, requireUser } from '../middleware'
import { GuidePage, GuidesPage, KeysPage, LoginPage, ProfilePage, WebhooksPage } from '../views/pages'
import { uploadSchema } from './guides'
import {
  attachFiles,
  deleteRelatedFile,
  frameResponse,
  guideEvents,
  pdfResponse,
  recordId,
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

const app = new Hono<AppEnv>()

// This app is mounted at '/', so its middleware is scoped to the UI's own
// paths: a bare app.use() would also run for /api requests that fall through.
const PROTECTED = ['/', '/guides', '/guides/*', '/keys', '/keys/*', '/webhooks', '/webhooks/*', '/profile', '/profile/*']

// Forms post with the session cookie, so reject posts from other sites
const sameOrigin = csrf({
  origin: (origin, c) => origin === new URL(c.req.url).origin || (APP_URL !== '' && origin === APP_URL),
})
for (const path of ['/login', '/logout', ...PROTECTED]) app.use(path, sameOrigin)

/** Only redirect to paths on this site after signing in. */
const safeNext = (next: string | undefined) => (next?.startsWith('/') && !next.startsWith('//') ? next : '/')

// ------------------------------------------------------------------ sign in

const logins = new RateLimiter(LOGIN_RATE_LIMIT, 60_000)

app.get('/login', (c) => c.html(<LoginPage next={safeNext(c.req.query('next'))} />))

app.post('/login', formLimit, async (c) => {
  const form = await c.req.parseBody()
  const email = typeof form.email === 'string' ? form.email.trim() : ''
  const password = typeof form.password === 'string' ? form.password : ''
  const next = safeNext(typeof form.next === 'string' ? form.next : undefined)

  const wait = logins.hit(clientIp(c) ?? 'unknown')
  if (wait > 0) {
    c.header('Retry-After', String(wait))
    c.status(429)
    return c.html(
      <LoginPage error={`Too many sign-in attempts. Try again in ${formatWait(wait)}.`} email={email} next={next} />
    )
  }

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

const UI_PAGE_SIZE = 25

/** The guides page, with an optional error from a failed upload. */
async function renderGuides(c: Context<AppEnv>, error?: string) {
  const user = c.get('user')!
  const search = (c.req.query('q') ?? '').trim().slice(0, 200)
  const page = Math.max(1, Number.parseInt(c.req.query('page') ?? '1', 10) || 1)
  const guides = await listGuides(user.id, { page, perPage: UI_PAGE_SIZE, search })
  const positions = guides.items.some((g) => g.status === 'queued') ? await queuePositions() : new Map<string, number>()
  const storage = STORAGE_QUOTA_BYTES > 0 ? { used: await storageUsed(user.id), quota: STORAGE_QUOTA_BYTES } : undefined
  return c.html(
    <GuidesPage user={user} guides={guides} search={search} queuePositions={positions} storage={storage} error={error} />
  )
}

/** Show an HTTPException's message on `render`'s page instead of an error page. */
async function showingErrors(c: Context<AppEnv>, action: () => Promise<Response>, render: (error: string) => Promise<Response>) {
  try {
    return await action()
  } catch (err) {
    if (!(err instanceof HTTPException)) throw err
    // Headers already set, such as Retry-After, stay on the response
    c.status(err.status as ContentfulStatusCode)
    return render(err.message)
  }
}

app.get('/', (c) => renderGuides(c))

app.post('/guides', (c) =>
  showingErrors(
    c,
    async () => {
      checkUploadRate(c)
      const guide = await withVideoForm(c, ({ fields, files }) => {
        const parsed = uploadSchema.safeParse({ ...fields, video: files[0] })
        if (!parsed.success) {
          const message = parsed.error.issues.map((i) => `${i.path.join('.') || 'form'}: ${i.message}`).join('; ')
          throw new HTTPException(400, { message })
        }
        return startGuide(c.get('userId'), parsed.data.video, parsed.data)
      })
      return c.redirect(`/guides/${guide.id}`, 303)
    },
    (error) => renderGuides(c, error)
  )
)

/** The guide page, with this user's share links. */
async function renderGuide(c: Context<AppEnv>, guide: Guide, extra: { newShareUrl?: string; error?: string } = {}) {
  const origin = publicOrigin(c)
  const links = guide.status === 'completed' ? await listShareLinks(guide.id, { activeOnly: true }) : []
  return c.html(
    <GuidePage
      user={c.get('user')!}
      guide={guide}
      base={`/guides/${guide.id}`}
      queuePosition={await queuePosition(guide)}
      shareLinks={links.map((link) => ({ link, url: shareUrl(origin, link) }))}
      {...extra}
    />
  )
}

app.get('/guides/:id', async (c) => renderGuide(c, await findGuide(c.req.param('id'), c.get('userId'))))

app.get('/guides/:id/events', async (c) => guideEvents(c, await findGuide(c.req.param('id'), c.get('userId'))))

app.post('/guides/:id/retry', async (c) => {
  const guide = await findGuide(c.req.param('id'), c.get('userId'))
  return showingErrors(
    c,
    async () => {
      checkUploadRate(c)
      await retryGuide(guide)
      return c.redirect(`/guides/${guide.id}`, 303)
    },
    (error) => renderGuide(c, guide, { error })
  )
})

app.get('/guides/:id/pdf', async (c) =>
  pdfResponse(await findGuide(c.req.param('id'), c.get('userId')), c.req.query('download') === 'true')
)

app.get('/guides/:id/zip', async (c) => zipResponse(await findGuide(c.req.param('id'), c.get('userId'))))

app.get('/guides/:id/transcript/:format', async (c) => {
  const guide = await findGuide(c.req.param('id'), c.get('userId'))
  const format = transcriptFormat.safeParse(c.req.param('format'))
  if (!format.success) throw new HTTPException(404, { message: 'Unknown transcript format' })
  return transcriptResponse(guide, format.data)
})

app.get('/guides/:id/video', async (c) =>
  videoResponse(await findGuide(c.req.param('id'), c.get('userId')), c.req.header('Range'))
)

app.get('/guides/:id/frames/:index', async (c) =>
  frameResponse(await findGuide(c.req.param('id'), c.get('userId')), c.req.param('index'), c.req.query('thumb') === 'true')
)

// ------------------------------------------------------------------ details

app.post('/guides/:id/details', formLimit, async (c) => {
  const guide = await findGuide(c.req.param('id'), c.get('userId'))
  const form = await c.req.parseBody()
  const text = (v: unknown) => (typeof v === 'string' ? v : '')
  return showingErrors(
    c,
    async () => {
      await updateDetails(guide, { description: text(form.description), tags: text(form.tags).split(',') })
      return c.redirect(`/guides/${guide.id}#details`, 303)
    },
    (error) => renderGuide(c, guide, { error })
  )
})

app.post('/guides/:id/files', async (c) => {
  const guide = await findGuide(c.req.param('id'), c.get('userId'))
  return showingErrors(
    c,
    async () => {
      requireCompleted(guide, 'adding files is')
      await withRelatedFilesForm(c, ({ files }) => attachFiles(guide, c.get('userId'), files))
      return c.redirect(`/guides/${guide.id}#details`, 303)
    },
    (error) => renderGuide(c, guide, { error })
  )
})

app.get('/guides/:id/files/:name', async (c) =>
  relatedFileResponse(await findGuide(c.req.param('id'), c.get('userId')), c.req.param('name'))
)

app.post('/guides/:id/files/:name/delete', async (c) => {
  const guide = await findGuide(c.req.param('id'), c.get('userId'))
  await deleteRelatedFile(guide, c.req.param('name'))
  return c.redirect(`/guides/${guide.id}#details`, 303)
})

app.post('/guides/:id/delete', async (c) => {
  await removeGuide(await findGuide(c.req.param('id'), c.get('userId')))
  return c.redirect('/', 303)
})

// ------------------------------------------------------------------ share links

const expiryDays = z.coerce
  .number()
  .int()
  .refine((d) => (SHARE_EXPIRY_DAYS as readonly number[]).includes(d))
  .catch(7)

app.post('/guides/:id/share', async (c) => {
  const guide = requireCompleted(await findGuide(c.req.param('id'), c.get('userId')), 'sharing is')
  const link = await createShareLink(guide, expiryDays.parse((await c.req.parseBody()).expiresInDays))
  // Rendered directly (no redirect), so the new link is shown at the top
  c.status(201)
  return renderGuide(c, guide, { newShareUrl: shareUrl(publicOrigin(c), link) })
})

app.post('/guides/:id/share/:linkId/revoke', async (c) => {
  const guide = await findGuide(c.req.param('id'), c.get('userId'))
  const linkId = c.req.param('linkId')
  if (!recordId.safeParse(linkId).success || !(await revokeShareLink(guide.id, linkId))) {
    throw new HTTPException(404, { message: 'Share link not found or already revoked' })
  }
  return c.redirect(`/guides/${guide.id}#share`, 303)
})

// ------------------------------------------------------------------ API keys

app.get('/keys', async (c) => {
  const user = c.get('user')!
  return c.html(<KeysPage user={user} keys={await listApiKeys(user.id)} />)
})

const newKey = z.object({
  name: z.string({ message: 'Enter a name' }).trim().min(1, 'Enter a name').max(100, 'The name is too long (100 characters at most)'),
  scope: z.enum(KEY_SCOPES, { message: 'Choose what the key can do' }).default('full'),
  expiresInDays: z.coerce.number().int().min(0).max(3650, 'A key can last 10 years at most').default(0),
})

app.post('/keys', formLimit, async (c) => {
  const user = c.get('user')!
  const parsed = newKey.safeParse(await c.req.parseBody())
  if (!parsed.success) {
    c.status(400)
    return c.html(
      <KeysPage user={user} keys={await listApiKeys(user.id)} error={parsed.error.issues[0]!.message} />
    )
  }
  const { key, apiKey } = await createApiKey(user.id, parsed.data.name, parsed.data)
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

// ------------------------------------------------------------------ webhooks

async function renderWebhooks(c: Context<AppEnv>, notice?: { kind: 'error' | 'success'; text: string }) {
  const user = c.get('user')!
  c.header('Cache-Control', 'no-store')
  return c.html(
    <WebhooksPage user={user} settings={await getWebhookSettings(user.id)} allowPrivate={ALLOW_PRIVATE} notice={notice} />
  )
}

app.get('/webhooks', (c) => renderWebhooks(c))

app.post('/webhooks', formLimit, async (c) => {
  const raw = (await c.req.parseBody()).url
  const url = typeof raw === 'string' ? raw.trim() : ''
  const problem = url ? webhookUrlProblem(url) : null
  if (problem) {
    c.status(400)
    return renderWebhooks(c, { kind: 'error', text: problem })
  }
  await saveWebhookUrl(c.get('userId'), url)
  return renderWebhooks(c, { kind: 'success', text: url ? 'Webhook saved.' : 'Default webhook turned off.' })
})

app.post('/webhooks/secret', async (c) => {
  await regenerateWebhookSecret(c.get('userId'))
  return renderWebhooks(c, { kind: 'success', text: 'New secret made. Update your receivers to use it.' })
})

app.post('/webhooks/test', async (c) => {
  const problem = await sendTestWebhook(c.get('userId'))
  if (problem) c.status(502)
  return renderWebhooks(
    c,
    problem
      ? { kind: 'error', text: `The test event could not be delivered: ${problem}` }
      : { kind: 'success', text: 'Test event delivered.' }
  )
})

// ------------------------------------------------------------------ profile

const passwordChanges = new RateLimiter(LOGIN_RATE_LIMIT, 60_000)

const newName = z.string().trim().max(MAX_NAME_LENGTH, `The name is too long (${MAX_NAME_LENGTH} characters at most)`)

const newPassword = z
  .object({
    currentPassword: z.string({ message: 'Enter your current password' }).min(1, 'Enter your current password'),
    password: z
      .string({ message: 'Enter a new password' })
      .min(MIN_PASSWORD_LENGTH, `The new password is too short (${MIN_PASSWORD_LENGTH} characters at least)`),
    passwordConfirm: z.string({ message: 'Confirm the new password' }),
  })
  .refine((f) => f.password === f.passwordConfirm, { message: 'The new passwords do not match' })

app.get('/profile', (c) => c.html(<ProfilePage user={c.get('user')!} />))

app.post('/profile', formLimit, async (c) => {
  const parsed = newName.safeParse((await c.req.parseBody()).name)
  if (!parsed.success) {
    c.status(400)
    return c.html(<ProfilePage user={c.get('user')!} notice={{ kind: 'error', text: parsed.error.issues[0]!.message }} />)
  }
  const user = await updateName(c.get('userId'), parsed.data)
  return c.html(<ProfilePage user={user} notice={{ kind: 'success', text: 'Name saved.' }} />)
})

app.post('/profile/password', formLimit, async (c) => {
  const user = c.get('user')!
  const failed = (status: ContentfulStatusCode, text: string) => {
    c.status(status)
    return c.html(<ProfilePage user={user} notice={{ kind: 'error', text }} />)
  }
  const parsed = newPassword.safeParse(await c.req.parseBody())
  if (!parsed.success) return failed(400, parsed.error.issues[0]!.message)

  // Like signing in, so an open session can't be used to guess the password
  const wait = passwordChanges.hit(user.id)
  if (wait > 0) {
    c.header('Retry-After', String(wait))
    return failed(429, `Too many attempts. Try again in ${formatWait(wait)}.`)
  }
  const problem = await changePassword(c, user, parsed.data.currentPassword, parsed.data.password)
  if (problem) return failed(400, problem)
  return c.html(<ProfilePage user={user} notice={{ kind: 'success', text: 'Password changed.' }} />)
})

export default app
