// End to end: the real server, against a new PocketBase in Docker that is
// removed afterwards. Run it with `bun run test:e2e`, which builds the image.
// Needs Docker, ffmpeg and ImageMagick. Nothing here touches the Compose stack.

import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { unzipSync } from 'fflate'
import { PDFDocument } from 'pdf-lib'
import type { PresentedGuide } from '../../src/lib/present'

const root = resolve(import.meta.dir, '../..')
const IMAGE = 'video-2-image-pocketbase-test'
let dir: string
let container = ''
let env: Record<string, string>
let base: string
let server: Bun.Subprocess | undefined
let key: string
let readKey: string

/** Webhooks received, and what to answer to the next ones. */
const hooks: { id: string; body: { event: string; guide: PresentedGuide } }[] = []
let hookStatus = 200
const receiver = Bun.serve({
  port: 0,
  hostname: '127.0.0.1',
  async fetch(req) {
    hooks.push({ id: req.headers.get('X-Webhook-Id')!, body: (await req.json()) as (typeof hooks)[number]['body'] })
    return new Response(null, { status: hookStatus })
  },
})
const callbackUrl = `http://127.0.0.1:${receiver.port}/`

async function run(cmd: string[], extra: Record<string, string> = {}): Promise<string> {
  const proc = Bun.spawn(cmd, { cwd: root, env: { ...process.env, ...extra }, stdout: 'pipe', stderr: 'pipe' })
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited])
  if (code !== 0) throw new Error(`${cmd.join(' ')} exited with ${code}: ${err || out}`)
  return out
}

async function until<T>(what: string, check: () => Promise<T | false | null | undefined>, seconds = 30): Promise<T> {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await Bun.sleep(100)) {
    const value = await check().catch(() => null)
    if (value) return value
  }
  throw new Error(`Timed out waiting for ${what}`)
}

async function startServer(): Promise<void> {
  server = Bun.spawn(['bun', 'run', 'src/index.ts'], { cwd: root, env: { ...process.env, ...env }, stdout: 'ignore', stderr: 'inherit' })
  await until('the server', async () => (await fetch(`${base}/health`)).ok)
}

async function stopServer(): Promise<void> {
  server?.kill()
  await server?.exited
}

const api = (path: string, init: RequestInit = {}, k = key) =>
  fetch(`${base}/api/guides${path}`, { ...init, headers: { 'X-API-Key': k, ...init.headers } })

function videoForm(fields: Record<string, string>): FormData {
  const form = new FormData()
  for (const [name, value] of Object.entries(fields)) form.set(name, value)
  form.set('video', Bun.file(join(dir, 'demo.mp4')), 'My démo.mp4')
  return form
}

async function upload(fields: Record<string, string>): Promise<PresentedGuide> {
  const res = await api('?wait=true', { method: 'POST', body: videoForm(fields) })
  const guide = (await res.json()) as PresentedGuide
  expect([res.status, guide.error]).toEqual([201, null])
  return guide
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'test-e2e-'))
  await mkdir(join(dir, 'tmp'))
  const superuser = { PB_SUPERUSER_EMAIL: 'e2e@example.com', PB_SUPERUSER_PASSWORD: crypto.randomUUID() }
  const flags = Object.entries(superuser).flatMap(([k, v]) => ['-e', `${k}=${v}`])
  container = (await run(['docker', 'run', '--rm', '-d', '-p', '127.0.0.1::8090', ...flags, IMAGE])).trim()
  const address = (await run(['docker', 'port', container, '8090'])).trim()

  const probe = Bun.serve({ port: 0, fetch: () => new Response() })
  const port = String(probe.port)
  await probe.stop(true)
  base = `http://127.0.0.1:${port}`
  env = {
    ...superuser,
    POCKETBASE_URL: `http://${address}`,
    PORT: port,
    // Its own: at startup the server clears leftovers from the temporary folder
    TMPDIR: join(dir, 'tmp'),
    WEBHOOK_ALLOW_PRIVATE: 'true',
    APP_URL: base,
    UPLOAD_RATE_LIMIT: '0',
    LOGIN_RATE_LIMIT: '0',
  }

  // Three still screens of 3 seconds, with a tone
  const boxes = [0, 200, 400].map((x, i) => `color=white:s=640x360:d=3:r=10,drawbox=x=${x}:y=50:w=150:h=80:c=blue:t=fill[v${i}]`)
  await Promise.all([
    until('PocketBase', async () => (await fetch(`http://${address}/api/health`)).ok),
    run(['ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', 'sine=d=9', '-filter_complex', `${boxes.join(';')};[v0][v1][v2]concat=n=3[v]`,
      '-map', '[v]', '-map', '0:a', '-pix_fmt', 'yuv420p', join(dir, 'demo.mp4')]),
  ])
  await startServer()

  expect(await run(['bun', 'run', 'scripts/user.ts', 'create', 'user@example.com'], env)).toMatch(/Password: \S{20}/)
  const create = async (...args: string[]) =>
    (await run(['bun', 'run', 'scripts/api-key.ts', 'create', 'user@example.com', ...args], env)).match(/v2i_\S+/)![0]
  ;[key, readKey] = await Promise.all([create('full'), create('reader', '--read-only', '--expires-days', '1')])
}, 60_000)

afterAll(async () => {
  await stopServer()
  await receiver.stop(true)
  if (container) await run(['docker', 'rm', '-f', container])
  await rm(dir, { recursive: true, force: true })
})

test('a user cannot be created twice', () => {
  expect(run(['bun', 'run', 'scripts/user.ts', 'create', 'user@example.com', 'password123'], env)).rejects.toThrow(/email/)
})

test('an upload becomes a guide without repeats, which can be downloaded', async () => {
  const guide = await upload({ interval: '1', mode: 'changes', callbackUrl })
  expect(guide).toMatchObject({ videoName: 'My d_mo', mode: 'changes', frameCount: 3, durationSeconds: 9, width: 640 })

  const { frames } = (await (await api(`/${guide.id}/frames`)).json()) as { frames: { timestampSeconds: number }[] }
  const times = frames.map((f) => f.timestampSeconds)
  expect(times[0]).toBe(0)
  expect(times).toEqual([...times].sort((a, b) => a - b))
  expect(times[2]! - times[1]!).toBe(3)

  const pdf = await (await api(`/${guide.id}/pdf`)).arrayBuffer()
  const pages = (await PDFDocument.load(pdf)).getPages()
  expect(pages).toHaveLength(3)
  // Taller than the screenshot: there is a caption
  expect(pages[0]!.getHeight() / pages[0]!.getWidth()).toBeGreaterThan(360 / 640)

  const zip = unzipSync(new Uint8Array(await (await api(`/${guide.id}/zip`)).arrayBuffer()))
  expect(Object.keys(zip).filter((n) => n.endsWith('.png'))).toHaveLength(3)

  const video = await (await api(`/${guide.id}/video`)).bytes()
  expect(Buffer.from(video).equals(Buffer.from(await Bun.file(join(dir, 'demo.mp4')).bytes()))).toBe(true)

  const hook = await until('the webhook', async () => hooks.find((h) => h.body.guide.id === guide.id))
  expect(hook.body.event).toBe('guide.completed')
}, 60_000)

test('interval mode is the default, and keeps every screenshot', async () => {
  expect(await upload({ interval: '1' })).toMatchObject({ mode: 'interval', frameCount: 9 })
}, 60_000)

test('the web UI: sign in, upload, and make a key', async () => {
  const password = 'a-long-password'
  await run(['bun', 'run', 'scripts/user.ts', 'create', 'web@example.com', password], env)
  const post = (path: string, body: BodyInit, cookie = '') =>
    fetch(base + path, { method: 'POST', body, redirect: 'manual', headers: { Origin: base, Cookie: cookie } })
  const signIn = await post('/login', new URLSearchParams({ email: 'web@example.com', password }))
  expect(signIn.status).toBe(303)
  const cookie = signIn.headers.get('Set-Cookie')!.split(';')[0]!
  const page = async (path: string) => (await fetch(base + path, { headers: { Cookie: cookie } })).text()

  expect(await page('/')).toContain('name="mode"')
  const uploaded = await post('/guides', videoForm({ interval: '1', mode: 'changes' }), cookie)
  expect(uploaded.status).toBe(303)
  const path = uploaded.headers.get('Location')!
  const html = await until('the guide', async () => {
    const text = await page(path)
    return text.includes('id="screenshots"') && !text.includes('id="progress-bar"') && text
  })
  expect(html).toContain('if it changed')
  expect(html.match(/<figure>/g)).toHaveLength(3)

  const rejected = await post('/guides', new FormData(), cookie)
  expect(rejected.status).toBe(400)
  expect(await rejected.text()).toContain('video must be a file upload')

  const made = await (await post('/keys', new URLSearchParams({ name: 'laptop', scope: 'read', expiresInDays: '30' }), cookie)).text()
  expect(made).toContain('Read-only')
  const webKey = made.match(/v2i_[\w-]{43}/)![0]
  expect((await api('', {}, webKey)).status).toBe(200)
  expect((await api('', { method: 'POST' }, webKey)).status).toBe(403)
}, 60_000)

test('the profile: change the name and password', async () => {
  const email = 'profile@example.com'
  const oldPassword = 'the-old-password'
  const password = 'the-new-password'
  await run(['bun', 'run', 'scripts/user.ts', 'create', email, oldPassword], env)
  const post = (path: string, fields: Record<string, string>, cookie = '') =>
    fetch(base + path, { method: 'POST', body: new URLSearchParams(fields), redirect: 'manual', headers: { Origin: base, Cookie: cookie } })
  const cookieOf = (res: Response) => res.headers.getSetCookie().at(-1)!.split(';')[0]!
  const profile = (cookie: string) => fetch(`${base}/profile`, { headers: { Cookie: cookie } })
  const cookie = cookieOf(await post('/login', { email, password: oldPassword }))
  await Bun.sleep(1100) // tokens made in the same second are identical
  const otherCookie = cookieOf(await post('/login', { email, password: oldPassword }))
  expect(await (await profile(cookie)).text()).toContain(email)

  expect(await (await post('/profile', { name: ' Ada <L> ' }, cookie)).text()).toContain('Name saved.')
  // Also in the other session, which was already verified
  expect(await (await profile(otherCookie)).text()).toContain('<strong>Ada &lt;L&gt;</strong>')
  expect((await post('/profile', { name: 'x'.repeat(256) }, cookie)).status).toBe(400)

  const change = (currentPassword: string, passwordConfirm = password) =>
    post('/profile/password', { currentPassword, password, passwordConfirm }, cookie)
  expect(await (await change(oldPassword, 'something-else')).text()).toContain('do not match')
  const wrong = await change('not-the-password')
  expect([wrong.status, await wrong.text()]).toEqual([400, expect.stringContaining('current password is wrong')])

  const changed = await change(oldPassword)
  expect([changed.status, await changed.text()]).toEqual([200, expect.stringContaining('Password changed.')])
  expect((await profile(cookieOf(changed))).status).toBe(200)
  expect((await profile(cookie)).status).toBe(401)
  expect((await profile(otherCookie)).status).toBe(401)
  expect((await post('/login', { email, password: oldPassword })).status).toBe(401)
  expect((await post('/login', { email, password })).status).toBe(303)
}, 60_000)

test('related files are stored, downloaded and removed', async () => {
  const { id } = await upload({ interval: '3' })
  const form = new FormData()
  form.append('files', new File(['one'], 'notes.txt'))
  form.append('files', new File(['two'], 'notes.txt'))
  const added = (await (await api(`/${id}/files`, { method: 'POST', body: form })).json()) as PresentedGuide
  expect(added.files.map((f) => f.name)).toEqual(['notes.txt', 'notes.txt'])
  expect(await (await fetch(base + added.files[1]!.url, { headers: { 'X-API-Key': key } })).text()).toBe('two')
  expect((await fetch(base + added.files[0]!.url, { method: 'DELETE', headers: { 'X-API-Key': key } })).status).toBe(204)
  const left = (await (await api(`/${id}`)).json()) as PresentedGuide
  expect(left.files).toHaveLength(1)
  expect(left.sizeBytes).toBe(added.sizeBytes - 3)
}, 60_000)

test('changes made at the same moment are all kept', async () => {
  const { id } = await upload({ interval: '3' })
  const patch = (body: object) =>
    api(`/${id}`, { method: 'PATCH', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } })
  for (let i = 0; i < 10; i++) {
    await Promise.all([patch({ description: `text ${i}` }), patch({ tags: [`tag ${i}`] })])
    expect(await (await api(`/${id}`)).json()).toMatchObject({ description: `text ${i}`, tags: [`tag ${i}`], frameCount: 3 })
  }
}, 60_000)

test('a read-only key can look but not upload', async () => {
  expect((await api('', {}, readKey)).status).toBe(200)
  expect((await api('', { method: 'POST', body: videoForm({}) }, readKey)).status).toBe(403)
})

test('no temporary files are left behind', async () => {
  expect((await readdir(join(dir, 'tmp'))).filter((n) => n.startsWith('v2i-'))).toEqual([])
})

test('a restart does not lose a webhook that is waiting to be retried', async () => {
  hookStatus = 500
  const { id } = await upload({ interval: '3', callbackUrl })
  const mine = () => hooks.filter((h) => h.body.guide.id === id)
  await until('the failed attempt', async () => {
    const guide = (await (await api(`/${id}`)).json()) as PresentedGuide
    return mine().length === 1 && guide.webhook.error?.includes('500')
  })
  await stopServer()
  hookStatus = 200
  await startServer()
  // The first retry is due 10 seconds after the failure
  await until('the retry', async () => mine().length === 2)
  expect(mine()[1]!.id).toBe(mine()[0]!.id)
  await until('the new status', async () => ((await (await api(`/${id}`)).json()) as PresentedGuide).webhook.status === 'delivered')
}, 60_000)
