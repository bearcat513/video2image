import { beforeEach, describe, expect, test } from 'bun:test'
import app from '../../src/app'
import { ALICE, addGuide, addKey, BOB, db, useFakePocketBase } from '../fakePocketBase'

const KEY = 'v2i_test'

beforeEach(() => {
  useFakePocketBase()
  addKey(KEY)
})

const api = (path: string, init: RequestInit = {}, key = KEY) =>
  app.request(`/api/guides${path}`, { ...init, headers: { 'X-API-Key': key, ...init.headers } })
const json = (method: string, body: unknown): RequestInit => ({
  method,
  body: JSON.stringify(body),
  headers: { 'Content-Type': 'application/json' },
})

describe('API keys', () => {
  test('are required', async () => {
    expect((await app.request('/api/guides')).status).toBe(401)
    expect((await api('', {}, 'v2i_wrong')).status).toBe(401)
    expect((await api('')).status).toBe(200)
    expect((await app.request('/api/guides', { headers: { Authorization: `Bearer ${KEY}` } })).status).toBe(200)
  })
  test('stop working when they expire or are revoked', async () => {
    addKey('v2i_old', { expiresAt: '2020-01-01 00:00:00.000Z' })
    addKey('v2i_later', { expiresAt: '2999-01-01 00:00:00.000Z' })
    expect((await api('', {}, 'v2i_old')).status).toBe(401)
    expect((await api('', {}, 'v2i_later')).status).toBe(200)
  })
  test('read-only keys cannot change anything', async () => {
    addKey('v2i_read', { scope: 'read' })
    const guide = addGuide()
    expect((await api(`/${guide.id}`, {}, 'v2i_read')).status).toBe(200)
    expect((await api(`/${guide.id}`, { method: 'DELETE' }, 'v2i_read')).status).toBe(403)
    expect((await api('', { method: 'POST' }, 'v2i_read')).status).toBe(403)
    expect(db.guides).toHaveLength(1)
  })
})

describe('guides', () => {
  test("another user's guide is not found", async () => {
    const guide = addGuide({ user: BOB })
    for (const path of ['', '/pdf', '/zip', '/frames', '/frames/1', '/transcript', '/video', '/share-links']) {
      expect((await api(`/${guide.id}${path}`)).status).toBe(404)
    }
    expect((await api(`/${guide.id}`, { method: 'DELETE' })).status).toBe(404)
    expect(db.guides).toHaveLength(1)
  })
  test('an unfinished guide answers 409', async () => {
    const { id } = addGuide({ status: 'processing' })
    expect((await api(`/${id}/pdf`)).status).toBe(409)
    expect((await api(`/${id}/zip`)).status).toBe(409)
    expect((await api(`/${id}`, { method: 'DELETE' })).status).toBe(409)
    expect((await api(`/${id}`, json('PATCH', { tags: ['a'] }))).status).toBe(409)
    expect((await api(`/${id}/files`, { method: 'POST' })).status).toBe(409)
    expect((await api(`/${id}/share-links`, json('POST', {}))).status).toBe(409)
  })
  test('invalid input is explained', async () => {
    const res = await api('/not-an-id')
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({
      error: 'Validation failed',
      issues: [{ slot: 'param', issues: [{ message: 'Invalid id', path: 'id' }] }],
    })
    const { id } = addGuide()
    expect((await api(`/${id}/transcript?format=doc`)).status).toBe(400)
    expect((await api(`/${id}`, json('PATCH', { tags: ['a,b'] }))).status).toBe(400)
  })
  test('details are saved', async () => {
    const { id } = addGuide()
    const res = await api(`/${id}`, json('PATCH', { description: ' Hi ', tags: ['A', 'a', 'b'] }))
    expect(await res.json()).toMatchObject({ description: 'Hi', tags: ['A', 'b'] })
  })
  test('screenshots have their real times and speech', async () => {
    const { id } = addGuide({ mode: 'changes', frameTimes: [0, 4, 30] })
    const { frames } = (await (await api(`/${id}/frames`)).json()) as { frames: { timestampSeconds: number; transcript: string }[] }
    expect(frames.map((f) => [f.timestampSeconds, f.transcript])).toEqual([[0, 'First'], [4, 'Then'], [30, '']])
  })
  test('a guide too large for a zip is refused', async () => {
    const { id } = addGuide({ sizeBytes: 5 * 1024 ** 3 })
    expect((await api(`/${id}/zip`)).status).toBe(413)
  })
})

describe('uploads', () => {
  const upload = (fields: Record<string, string | File>) => {
    const body = new FormData()
    for (const [k, v] of Object.entries(fields)) body.set(k, v)
    return api('', { method: 'POST', body })
  }
  test('are validated, and limited per hour', async () => {
    // This user's own limit, so other tests don't use it up
    db.api_keys = []
    addKey(KEY, { user: 'uploader0000000' })
    const missing = await upload({ interval: '2' })
    expect(missing.status).toBe(400)
    expect(await missing.json()).toMatchObject({ issues: [{ slot: 'form', issues: [{ message: 'video must be a file upload', path: 'video' }] }] })
    const video = new File(['not a video'], 'demo.mp4')
    expect((await upload({ video, interval: '-1' })).status).toBe(400)
    expect((await upload({ video, mode: 'sometimes' })).status).toBe(400)
    if (Bun.which('ffprobe') && Bun.which('magick')) {
      const res = await upload({ video })
      expect([res.status, ((await res.json()) as { error: string }).error]).toEqual([400, expect.stringContaining("isn't a video")])
    } else await upload({ video })
    await upload({ video, interval: '-1' })
    const limited = await upload({ video })
    expect(limited.status).toBe(429)
    expect(Number(limited.headers.get('Retry-After'))).toBeGreaterThan(0)
  })
  test('are described in the OpenAPI document', async () => {
    const doc = (await (await app.request('/api/openapi.json')).json()) as {
      paths: Record<string, { post: { requestBody: { content: Record<string, { schema: { properties: object } }> } } }>
    }
    const properties = (path: string) => Object.keys(doc.paths[path]!.post.requestBody.content['multipart/form-data']!.schema.properties)
    expect(properties('/api/guides')).toEqual(['video', 'interval', 'mode', 'callbackUrl'])
    expect(properties('/api/guides/{id}/files')).toEqual(['files'])
  })
})

describe('share links', () => {
  const token = 'a'.repeat(32)
  const link = (fields = {}, guide: Parameters<typeof addGuide>[0] = {}) => {
    addGuide(guide)
    db.share_links!.push({ id: 'link00000000001', user: ALICE, guide: 'guide0000000001', token, expiresAt: '', revokedAt: '', lastViewedAt: '', ...fields })
    return app.request(`/s/${token}`)
  }
  test('show the guide, but not the video', async () => {
    const res = await link()
    expect(res.status).toBe(200)
    expect(res.headers.get('X-Robots-Tag')).toContain('noindex')
    expect(await res.text()).not.toContain('/video')
    expect((await app.request(`/s/${token}/video`)).status).toBe(404)
  })
  test('show the description and tags, read-only', async () => {
    const html = await (await link({}, { description: 'How to file an expense', tags: ['billing', 'onboarding'] })).text()
    expect(html).toContain('<p class="description">How to file an expense</p>')
    expect(html).toContain('<ul class="tags"><li>billing</li><li>onboarding</li></ul>')
    expect(html).not.toContain('name="description"')
    expect(html).not.toContain('/details"')
  })
  test('stop working when they expire', async () => {
    expect((await link({ expiresAt: '2020-01-01 00:00:00.000Z' })).status).toBe(404)
  })
  test('stop working when they are revoked', async () => {
    expect((await link({ revokedAt: '2026-01-01 00:00:00.000Z' })).status).toBe(404)
  })
})

describe('API docs', () => {
  test('are public, link to the app and offer the spec as a download', async () => {
    const res = await app.request('/docs', { headers: { Accept: 'text/html' } })
    expect(res.status).toBe(200)
    const html = await res.text()
    expect(html).toContain('<a class="brand" href="/">')
    expect(html).toContain('href="/login?next=%2Fdocs"')
    expect(html).toContain('href="/api/openapi.json" download="openapi.json"')
    expect((await app.request('/api/openapi.json')).status).toBe(200)
  })
})

describe('web UI', () => {
  const login = (origin: string) =>
    app.request('/login', {
      method: 'POST',
      body: new URLSearchParams({ email: '', password: '' }),
      headers: { Origin: origin },
    })
  test('forms are accepted from APP_URL, even written with a trailing slash, and not from other sites', async () => {
    expect((await login('https://evil.example')).status).toBe(403)
    expect((await login('https://v2i.example.com')).status).toBe(401)
  })
  test('sign-in attempts are limited', async () => {
    const statuses: number[] = []
    for (let i = 0; i < 4; i++) statuses.push((await login('https://v2i.example.com')).status)
    expect(statuses.at(-1)).toBe(429)
  })
  test('pages need a signed-in user', async () => {
    const res = await app.request('/', { headers: { Accept: 'text/html' } })
    expect([res.status, res.headers.get('Location')]).toEqual([302, '/login?next=%2F'])
    const profile = await app.request('/profile', { headers: { Accept: 'text/html' } })
    expect([profile.status, profile.headers.get('Location')]).toEqual([302, '/login?next=%2Fprofile'])
    const change = (origin: string) => app.request('/profile/password', { method: 'POST', headers: { Origin: origin }, body: new URLSearchParams() })
    expect((await change('https://evil.example')).status).toBe(403)
    expect((await change('https://v2i.example.com')).status).toBe(401)
  })
})
