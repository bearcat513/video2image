import { describe, expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { receiveForm } from '../../src/lib/upload'

let lastPath = ''
const app = new Hono()
app.post('/', async (c) => {
  const form = await receiveForm(c, { field: 'files', maxFiles: 2, maxBytes: 100_000, tooLarge: 'Too big' })
  lastPath = form.files[0]?.path ?? ''
  const files = await Promise.all(form.files.map(async (f) => ({ name: f.name, type: f.type, size: f.size, text: await Bun.file(f.path).text() })))
  await form.dispose()
  return c.json({ fields: form.fields, files })
})
app.onError((err, c) => c.text(err.message, err instanceof HTTPException ? err.status : 500))

const post = (body: BodyInit, headers?: HeadersInit) => app.request('/', { method: 'POST', body, headers })

function form(...files: File[]) {
  const data = new FormData()
  data.set('interval', '5')
  for (const f of files) data.append('files', f)
  return data
}

describe('receiveForm', () => {
  test('returns the fields and the files, and cleans up', async () => {
    const res = await post(form(new File(['hello'], 'Démo “1”.MP4', { type: 'video/mp4' }), new File([''], 'empty.txt', { type: 'text/plain' })))
    expect(await res.json()).toEqual({
      fields: { interval: '5' },
      files: [
        { name: 'Démo “1”.MP4', type: 'video/mp4', size: 5, text: 'hello' },
        { name: 'empty.txt', type: expect.stringContaining('text/plain'), size: 0, text: '' },
      ],
    })
    expect(lastPath).toEndWith('/1.mp4')
    expect(existsSync(lastPath)).toBe(false)
  })

  test('a file name cannot leave the temporary folder', async () => {
    await post(form(new File(['x'], '../../evil.sh/../a.p/../ng')))
    expect(lastPath).toMatch(/v2i-upload-\w+\/1[.\w]*$/)
  })

  test('refuses too much, with and without a Content-Length', async () => {
    const big = form(new File(['x'.repeat(200_000)], 'big.bin'))
    const encoded = new Response(big)
    const type = encoded.headers.get('Content-Type')!
    const bytes = new Uint8Array(await encoded.arrayBuffer())
    const declared = await post(bytes, { 'Content-Type': type, 'Content-Length': String(bytes.length) })
    expect([declared.status, await declared.text()]).toEqual([413, 'Too big'])
    const chunked = await post(new Blob([bytes]).stream(), { 'Content-Type': type })
    expect([chunked.status, await chunked.text()]).toEqual([413, 'Too big'])
  })

  test('refuses too many files, other bodies and broken forms', async () => {
    const f = () => new File(['x'], 'x.txt')
    expect((await post(form(f(), f(), f()))).status).toBe(400)
    expect((await post('{}', { 'Content-Type': 'application/json' })).status).toBe(400)
    const cut = '--b\r\nContent-Disposition: form-data; name="files"; filename="a.txt"\r\n\r\nhalf a fi'
    expect((await post(cut, { 'Content-Type': 'multipart/form-data; boundary=b' })).status).toBe(400)
  })
})
