// Creates the app's PocketBase collections on startup, or adds fields that are
// missing from existing ones. Fields, rules and indexes you change in the
// PocketBase dashboard are left alone.
//
//   guides     one per upload: status, the video, the frames and the PDF
//   api_keys   API keys (only a SHA-256 hash of each key is stored)
//   requests   a log of every request to this app
//
// Users are PocketBase's built-in `users` auth collection.

import type { CollectionField, CollectionModel } from 'pocketbase'
import { isNotFound, pb } from './pb'

const MB = 1024 * 1024

type FieldDef = Partial<CollectionField> & { name: string; type: string }

interface CollectionDef {
  name: string
  fields: FieldDef[]
  indexes: string[]
  // null = superusers only (this server); a filter = also the matching users
  listRule: string | null
  viewRule: string | null
}

const timestamps: FieldDef[] = [
  { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
  { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
]

function definitions(usersId: string, apiKeysId: string): CollectionDef[] {
  const owner = { name: 'user', type: 'relation', required: true, collectionId: usersId, cascadeDelete: true, maxSelect: 1 }
  // Users may read their own records through the PocketBase API too; all writes go through this app.
  const ownRecords = 'user = @request.auth.id'
  return [
    {
      name: 'guides',
      fields: [
        owner,
        { name: 'status', type: 'select', required: true, maxSelect: 1, values: ['queued', 'processing', 'completed', 'failed'] },
        { name: 'videoName', type: 'text', required: true, max: 255 },
        { name: 'interval', type: 'number', required: true, min: 0.001, max: 3600 },
        { name: 'frameCount', type: 'number', onlyInt: true, min: 0 },
        // Protected files need a file token, so they are only served through this app
        { name: 'video', type: 'file', maxSelect: 1, maxSize: 2048 * MB, protected: true },
        { name: 'frames', type: 'file', maxSelect: 100_000, maxSize: 50 * MB, protected: true, mimeTypes: ['image/png'], thumbs: ['480x0'] },
        { name: 'pdf', type: 'file', maxSelect: 1, maxSize: 2048 * MB, protected: true, mimeTypes: ['application/pdf'] },
        { name: 'errorMessage', type: 'text', max: 1000 },
        { name: 'errorDetails', type: 'text', max: 10_000 },
        // Transcription (whisper.cpp). Empty status: the guide predates transcription or is still processing
        { name: 'transcriptStatus', type: 'select', maxSelect: 1, values: ['completed', 'no_audio', 'failed'] },
        { name: 'transcriptSegments', type: 'json', maxSize: 5 * MB },
        { name: 'transcript', type: 'file', maxSelect: 3, maxSize: 20 * MB, protected: true },
        { name: 'transcriptError', type: 'text', max: 1000 },
        { name: 'transcriptDetails', type: 'text', max: 10_000 },
        ...timestamps,
      ],
      indexes: ['CREATE INDEX idx_guides_user_created ON guides (user, created)'],
      listRule: ownRecords,
      viewRule: ownRecords,
    },
    {
      name: 'api_keys',
      fields: [
        owner,
        { name: 'name', type: 'text', required: true, max: 100 },
        { name: 'prefix', type: 'text', required: true, max: 20 },
        { name: 'keyHash', type: 'text', required: true, hidden: true, max: 64 },
        { name: 'lastUsedAt', type: 'date' },
        { name: 'revokedAt', type: 'date' },
        ...timestamps,
      ],
      indexes: [
        'CREATE UNIQUE INDEX idx_api_keys_hash ON api_keys (keyHash)',
        'CREATE INDEX idx_api_keys_user ON api_keys (user)',
      ],
      listRule: ownRecords,
      viewRule: ownRecords,
    },
    {
      name: 'requests',
      fields: [
        { name: 'method', type: 'text', required: true, max: 10 },
        { name: 'path', type: 'text', required: true, max: 2000 },
        { name: 'query', type: 'text', max: 2000 },
        { name: 'status', type: 'number', onlyInt: true },
        { name: 'durationMs', type: 'number' },
        // Not cascading: deleting a key or a user keeps its log entries
        { name: 'apiKey', type: 'relation', collectionId: apiKeysId, maxSelect: 1, cascadeDelete: false },
        { name: 'user', type: 'relation', collectionId: usersId, maxSelect: 1, cascadeDelete: false },
        { name: 'ip', type: 'text', max: 100 },
        { name: 'userAgent', type: 'text', max: 1000 },
        { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
      ],
      indexes: [
        'CREATE INDEX idx_requests_created ON requests (created)',
        'CREATE INDEX idx_requests_api_key ON requests (apiKey)',
      ],
      listRule: null,
      viewRule: null,
    },
  ]
}

async function find(name: string): Promise<CollectionModel | null> {
  try {
    return await pb.collections.getOne(name)
  } catch (err) {
    if (isNotFound(err)) return null
    throw err
  }
}

async function ensure(def: CollectionDef): Promise<CollectionModel> {
  const existing = await find(def.name)
  if (!existing) {
    console.log(`Creating PocketBase collection "${def.name}"`)
    return pb.collections.create({
      name: def.name,
      type: 'base',
      fields: def.fields,
      indexes: def.indexes,
      listRule: def.listRule,
      viewRule: def.viewRule,
      createRule: null,
      updateRule: null,
      deleteRule: null,
    })
  }
  const have = new Set(existing.fields.map((f) => f.name))
  const missing = def.fields.filter((f) => !have.has(f.name))
  if (missing.length === 0) return existing
  console.log(`Adding fields to "${def.name}": ${missing.map((f) => f.name).join(', ')}`)
  return pb.collections.update(existing.id, { fields: [...existing.fields, ...missing] })
}

export async function ensureCollections(): Promise<void> {
  const users = await find('users')
  if (!users) throw new Error('PocketBase has no "users" collection; it is created with every new PocketBase instance')

  // api_keys first: requests has a relation to it
  const [guides, apiKeys] = definitions(users.id, '')
  await ensure(guides!)
  const keys = await ensure(apiKeys!)
  await ensure(definitions(users.id, keys.id)[2]!)
}
