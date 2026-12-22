import { describe, expect, test } from 'bun:test'
import { unzipSync } from 'fflate'
import { keyAllows, keyStatus } from '../../src/lib/apiKeys'
import { oneAtATime } from '../../src/lib/pb'
import { RateLimiter } from '../../src/lib/rateLimit'
import { isPrivateAddress, postTo, signWebhook, webhookUrlProblem } from '../../src/lib/webhooks'
import { guideZipEntries, zipProblem, zipSafe, zipStream } from '../../src/lib/zip'
import { makeGuide } from '../fakePocketBase'

describe('RateLimiter', () => {
  test('allows `limit` hits per window, per key', () => {
    const limiter = new RateLimiter(2, 1000)
    const start = Date.now()
    expect([limiter.hit('a', start), limiter.hit('a', start + 100), limiter.hit('b', start + 100)]).toEqual([0, 0, 0])
    expect(limiter.hit('a', start + 200)).toBe(1)
    expect(limiter.hit('a', start + 1001)).toBe(0)
  })
  test('0 turns it off', () => {
    const limiter = new RateLimiter(0, 1000)
    expect([1, 2, 3].map(() => limiter.hit('a'))).toEqual([0, 0, 0])
  })
})

test('oneAtATime keeps updates of a record in order, also after a failure', async () => {
  const log: string[] = []
  const update = (path: string, name: string, ms: number, fail = false) =>
    oneAtATime(path, async () => {
      log.push(`${name} starts`)
      await Bun.sleep(ms)
      log.push(`${name} ends`)
      if (fail) throw new Error(name)
    })
  const results = await Promise.allSettled([update('/a', 'a1', 20, true), update('/a', 'a2', 1), update('/b', 'b1', 5)])
  expect(results.map((r) => r.status)).toEqual(['rejected', 'fulfilled', 'fulfilled'])
  expect(log).toEqual(['a1 starts', 'b1 starts', 'b1 ends', 'a1 ends', 'a2 starts', 'a2 ends'])
})

describe('API keys', () => {
  const now = Date.parse('2026-12-22T12:00:00Z')
  test('keyStatus', () => {
    expect(keyStatus({ revokedAt: '', expiresAt: '' }, now)).toBe('active')
    expect(keyStatus({ revokedAt: '', expiresAt: '2026-12-22 12:00:01.000Z' }, now)).toBe('active')
    expect(keyStatus({ revokedAt: '', expiresAt: '2026-12-22 12:00:00.000Z' }, now)).toBe('expired')
    expect(keyStatus({ revokedAt: '2026-12-01 00:00:00.000Z', expiresAt: '' }, now)).toBe('revoked')
  })
  test('read-only keys only read; keys from before scopes keep full access', () => {
    expect(['GET', 'HEAD', 'POST', 'PATCH', 'DELETE'].map((m) => keyAllows({ scope: 'read' }, m))).toEqual([true, true, false, false, false])
    expect(keyAllows({ scope: '' }, 'DELETE')).toBe(true)
  })
})

describe('webhooks', () => {
  test('webhookUrlProblem', () => {
    expect(webhookUrlProblem('https://example.com/hook')).toBeNull()
    for (const bad of ['nope', 'ftp://example.com', 'https://user:pw@example.com', `https://example.com/${'x'.repeat(2000)}`]) {
      expect(webhookUrlProblem(bad)).toBeString()
    }
  })
  test('isPrivateAddress', () => {
    const inside = ['127.0.0.1', '10.1.2.3', '192.168.1.1', '169.254.169.254', '::1', 'fd00::1', '::ffff:10.0.0.1', '::ffff:7f00:1']
    expect(inside.filter((a) => !isPrivateAddress(a))).toEqual([])
    expect(['93.184.215.14', '2606:4700::1111', '::ffff:5db8:d70e'].filter(isPrivateAddress)).toEqual([])
  })
  test('signWebhook signs the timestamp and body', () => {
    const expected = new Bun.CryptoHasher('sha256', 'secret').update('123.{}').digest('hex')
    expect(signWebhook('secret', 123, '{}')).toBe(`sha256=${expected}`)
  })
  test('postTo connects to the given address, keeps the host name, and leaves redirects', async () => {
    const seen: string[] = []
    const server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      async fetch(req) {
        seen.push(`${req.headers.get('host')} ${await req.text()}`)
        return new Response(null, { status: 302, headers: { Location: '/elsewhere' } })
      },
    })
    try {
      // .invalid never resolves, so this only works without another lookup
      const url = new URL(`http://hooks.invalid:${server.port}/`)
      expect(await postTo(url, { address: '127.0.0.1', family: 4 }, {}, 'héllo')).toBe(302)
      expect(seen).toEqual([`hooks.invalid:${server.port} héllo`])
    } finally {
      await server.stop(true)
    }
  })
})

describe('zip', () => {
  test('zipSafe', () => {
    expect(zipSafe('a/b\\c:"d"')).toBe('a_b_c_d_')
    expect(zipSafe('')).toBe('guide')
  })
  test('zipStream makes a zip others can read', async () => {
    const files = { 'a/one.txt': 'hello', 'a/empty.txt': '', 'a/ünï.txt': 'x'.repeat(200_000) }
    const entries = Object.entries(files).map(([name, text]) => ({ name, open: async () => new Blob([text]).stream() }))
    const zip = unzipSync(new Uint8Array(await new Response(zipStream(entries)).arrayBuffer()))
    expect(Object.fromEntries(Object.entries(zip).map(([k, v]) => [k, new TextDecoder().decode(v)]))).toEqual(files)
  })
  test('related files with the same name are numbered', () => {
    const guide = makeGuide({ relatedFiles: ['notes_aaaaaaaaaa.pdf', 'notes_bbbbbbbbbb.pdf'] })
    expect(guideZipEntries(guide).map((e) => e.name).slice(-2)).toEqual(['Demo/files/notes.pdf', 'Demo/files/notes (2).pdf'])
  })
  test('zipProblem refuses what a zip without ZIP64 cannot hold, not counting the video', () => {
    const GB = 1024 ** 3
    expect(zipProblem(makeGuide({ sizeBytes: 5 * GB, videoBytes: 2 * GB }), 100)).toBeNull()
    expect(zipProblem(makeGuide({ sizeBytes: 5 * GB, videoBytes: GB / 2 }), 100)).toContain('too large for a zip')
    expect(zipProblem(makeGuide(), 70_000)).toContain('too large for a zip')
  })
})
