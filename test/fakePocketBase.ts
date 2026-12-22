// Stands in for PocketBase in the route tests: answers the SDK's requests from
// a few records in memory. Filters are matched by the values in them.

import type { SendOptions } from 'pocketbase'
import { ClientResponseError } from 'pocketbase'
import { hashKey } from '../src/lib/apiKeys'
import type { Guide } from '../src/lib/guides'
import { pb } from '../src/lib/pb'

type Row = Record<string, unknown> & { id: string }

export const db: Record<string, Row[]> = {}

export const ALICE = 'alice0000000000'
export const BOB = 'bob000000000000'

export function useFakePocketBase(): void {
  for (const name of ['guides', 'api_keys', 'requests', 'share_links', 'webhooks']) db[name] = []
  pb.send = (async (path: string, options: SendOptions) => {
    const [, collection, id] = path.match(/^\/api\/collections\/(\w+)\/records(?:\/(\w+))?$/) ?? []
    const rows = db[collection ?? '']
    if (!rows) throw new Error(`The fake PocketBase has no ${path}`)
    const notFound = () => new ClientResponseError({ url: path, status: 404, response: {} })
    const row = rows.find((r) => r.id === id)
    if (options.method === 'POST') {
      const created = { id: `new${String(rows.length).padStart(12, '0')}`, ...options.body } as Row
      rows.push(created)
      return created
    }
    if (id && !row) throw notFound()
    if (options.method === 'PATCH') return Object.assign(row!, options.body)
    if (options.method === 'DELETE') return void rows.splice(rows.indexOf(row!), 1)
    if (row) return row
    // e.g. (user = 'alice' && status = "queued"): every quoted value must be in the record
    const values = [...String(options.query?.filter ?? '').matchAll(/= ?['"]([^'"]+)['"]/g)].map((m) => m[1])
    const items = rows.filter((r) => values.every((v) => Object.values(r).includes(v)))
    return { items, page: 1, perPage: 50, totalItems: items.length, totalPages: 1 }
  }) as typeof pb.send
}

export function addKey(key: string, fields: Partial<Row> = {}): void {
  db.api_keys!.push({
    id: `key${String(db.api_keys!.length).padStart(12, '0')}`,
    user: ALICE,
    name: 'test',
    keyHash: hashKey(key),
    scope: 'full',
    expiresAt: '',
    lastUsedAt: '',
    revokedAt: '',
    ...fields,
  })
}

export function makeGuide(fields: Partial<Guide> = {}): Guide {
  return {
    id: 'guide0000000001',
    collectionId: 'guides',
    collectionName: 'guides',
    user: ALICE,
    status: 'completed',
    videoName: 'Demo',
    interval: 2,
    mode: 'interval',
    frameCount: 3,
    frameTimes: null,
    video: 'demo.mp4',
    frames: ['a.png', 'b.png', 'c.png'],
    pdf: 'demo.pdf',
    errorMessage: '',
    errorDetails: '',
    transcriptStatus: 'completed',
    transcriptSegments: [
      { start: 0.5, end: 1, text: 'First' },
      { start: 5, end: 6, text: 'Then' },
    ],
    transcript: [],
    transcriptError: '',
    transcriptDetails: '',
    durationSeconds: 6,
    width: 1920,
    height: 1080,
    videoBytes: 1000,
    sizeBytes: 5000,
    progress: null,
    callbackUrl: '',
    webhookStatus: '',
    webhookError: '',
    webhookDelivery: null,
    description: '',
    tags: null,
    relatedFiles: [],
    created: '2026-12-01 10:00:00.000Z',
    updated: '2026-12-01 10:00:00.000Z',
    ...fields,
  }
}

export function addGuide(fields: Partial<Guide> = {}): Guide {
  const guide = makeGuide(fields)
  db.guides!.push(guide)
  return guide
}
