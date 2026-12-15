// SQLite storage (bun:sqlite) for API keys and the request log.
// The database lives at DATA_DIR/app.db unless DB_PATH is set.

import { Database } from 'bun:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

const DATA_DIR = resolve(process.env.DATA_DIR ?? './data')
export const DB_PATH = resolve(process.env.DB_PATH ?? join(DATA_DIR, 'app.db'))

mkdirSync(dirname(DB_PATH), { recursive: true })

export const db = new Database(DB_PATH, { create: true, strict: true })

db.run('PRAGMA journal_mode = WAL')
db.run('PRAGMA foreign_keys = ON')
db.run('PRAGMA busy_timeout = 5000')

db.run(`
  CREATE TABLE IF NOT EXISTS api_keys (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    name         TEXT    NOT NULL,
    key_prefix   TEXT    NOT NULL,          -- first characters, for identifying a key
    key_hash     TEXT    NOT NULL UNIQUE,   -- SHA-256 of the full key; the key itself is never stored
    created_at   TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    last_used_at TEXT,
    revoked_at   TEXT
  )
`)

db.run(`
  CREATE TABLE IF NOT EXISTS requests (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    method      TEXT    NOT NULL,
    path        TEXT    NOT NULL,
    query       TEXT,
    status      INTEGER NOT NULL,
    duration_ms REAL    NOT NULL,
    api_key_id  INTEGER REFERENCES api_keys(id) ON DELETE SET NULL,
    ip          TEXT,
    user_agent  TEXT
  )
`)
db.run('CREATE INDEX IF NOT EXISTS requests_created_at ON requests(created_at)')
db.run('CREATE INDEX IF NOT EXISTS requests_api_key_id ON requests(api_key_id)')

// ---------------------------------------------------------------- API keys

export interface ApiKey {
  id: number
  name: string
  key_prefix: string
  created_at: string
  last_used_at: string | null
  revoked_at: string | null
}

const KEY_PREFIX = 'v2i_'

export function hashKey(key: string): string {
  return new Bun.CryptoHasher('sha256').update(key).digest('hex')
}

/** Create a key. The plaintext key is returned once and never stored. */
export function createApiKey(name: string): { key: string; apiKey: ApiKey } {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  const key = KEY_PREFIX + Buffer.from(bytes).toString('base64url')
  const apiKey = db
    .query<ApiKey, { name: string; prefix: string; hash: string }>(
      `INSERT INTO api_keys (name, key_prefix, key_hash)
       VALUES ($name, $prefix, $hash)
       RETURNING id, name, key_prefix, created_at, last_used_at, revoked_at`
    )
    .get({ name, prefix: key.slice(0, KEY_PREFIX.length + 6), hash: hashKey(key) })!
  return { key, apiKey }
}

const findActiveKey = db.query<ApiKey, { hash: string }>(
  `SELECT id, name, key_prefix, created_at, last_used_at, revoked_at
   FROM api_keys WHERE key_hash = $hash AND revoked_at IS NULL`
)
const touchKey = db.query<null, { id: number }>(
  `UPDATE api_keys SET last_used_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = $id`
)

/** Look up an active (non-revoked) key and mark it as used. */
export function verifyApiKey(key: string): ApiKey | null {
  const apiKey = findActiveKey.get({ hash: hashKey(key) })
  if (apiKey) touchKey.run({ id: apiKey.id })
  return apiKey
}

export function listApiKeys(): ApiKey[] {
  return db
    .query<ApiKey, []>(
      `SELECT id, name, key_prefix, created_at, last_used_at, revoked_at
       FROM api_keys ORDER BY id`
    )
    .all()
}

export function revokeApiKey(id: number): boolean {
  const res = db
    .query<null, { id: number }>(
      `UPDATE api_keys SET revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
       WHERE id = $id AND revoked_at IS NULL`
    )
    .run({ id })
  return res.changes > 0
}

// ------------------------------------------------------------ request log

export interface RequestLog {
  method: string
  path: string
  query: string | null
  status: number
  durationMs: number
  apiKeyId: number | null
  ip: string | null
  userAgent: string | null
}

const insertRequest = db.query<
  null,
  {
    method: string
    path: string
    query: string | null
    status: number
    duration_ms: number
    api_key_id: number | null
    ip: string | null
    user_agent: string | null
  }
>(
  `INSERT INTO requests (method, path, query, status, duration_ms, api_key_id, ip, user_agent)
   VALUES ($method, $path, $query, $status, $duration_ms, $api_key_id, $ip, $user_agent)`
)

export function logRequest(r: RequestLog): void {
  insertRequest.run({
    method: r.method,
    path: r.path,
    query: r.query,
    status: r.status,
    duration_ms: r.durationMs,
    api_key_id: r.apiKeyId,
    ip: r.ip,
    user_agent: r.userAgent,
  })
}
