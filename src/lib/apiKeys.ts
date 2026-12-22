// API keys, stored in the PocketBase `api_keys` collection. Each key belongs
// to one user and gives access to that user's guides only. The key itself is
// never stored: only its SHA-256 hash and first few characters.

import type { RecordModel } from 'pocketbase'
import { isNotFound, pb } from './pb'

/** full: everything its owner can do. read: only looking at and downloading guides. */
export const KEY_SCOPES = ['full', 'read'] as const
export type KeyScope = (typeof KEY_SCOPES)[number]

/** The expiry choices offered in the UI, in days (0 = never). */
export const KEY_EXPIRY_DAYS = [0, 30, 90, 365] as const

export interface ApiKey extends RecordModel {
  user: string
  name: string
  prefix: string
  scope: KeyScope | '' // '' for keys made before scopes: full
  expiresAt: string // '' = never
  lastUsedAt: string // '' when never used
  revokedAt: string // '' while active
  created: string
}

const KEY_PREFIX = 'v2i_'
/** lastUsedAt is accurate to this much, to avoid a database write on every request. */
const LAST_USED_RESOLUTION_MS = 60_000
const keys = () => pb.collection<ApiKey>('api_keys')

export function hashKey(key: string): string {
  return new Bun.CryptoHasher('sha256').update(key).digest('hex')
}

/** PocketBase dates look like "2026-12-18 10:00:00.000Z". */
const toTime = (value: string) => new Date(value.replace(' ', 'T')).getTime()

export function keyStatus(key: Pick<ApiKey, 'revokedAt' | 'expiresAt'>, now = Date.now()): 'active' | 'revoked' | 'expired' {
  if (key.revokedAt) return 'revoked'
  return key.expiresAt && toTime(key.expiresAt) <= now ? 'expired' : 'active'
}

/** Whether a key may make this kind of request. */
export function keyAllows(key: Pick<ApiKey, 'scope'>, method: string): boolean {
  return key.scope !== 'read' || method === 'GET' || method === 'HEAD'
}

/** Create a key for a user. The plaintext key is returned once and never stored. */
export async function createApiKey(
  userId: string,
  name: string,
  { scope = 'full', expiresInDays = 0 }: { scope?: KeyScope; expiresInDays?: number } = {}
): Promise<{ key: string; apiKey: ApiKey }> {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  const key = KEY_PREFIX + Buffer.from(bytes).toString('base64url')
  const apiKey = await keys().create({
    user: userId,
    name,
    prefix: key.slice(0, KEY_PREFIX.length + 6),
    keyHash: hashKey(key),
    scope,
    expiresAt: expiresInDays > 0 ? new Date(Date.now() + expiresInDays * 86_400_000).toISOString() : '',
  })
  return { key, apiKey }
}

/** Look up an active (not revoked or expired) key and mark it as used. */
export async function verifyApiKey(key: string): Promise<ApiKey | null> {
  let apiKey: ApiKey
  try {
    apiKey = await keys().getFirstListItem(
      pb.filter('keyHash = {:hash} && revokedAt = ""', { hash: hashKey(key) })
    )
  } catch (err) {
    if (isNotFound(err)) return null
    throw err
  }
  if (keyStatus(apiKey) !== 'active') return null
  // At most one write a minute per key; not awaited, so a failed update doesn't fail the request
  const last = apiKey.lastUsedAt ? toTime(apiKey.lastUsedAt) : 0
  if (Date.now() - last > LAST_USED_RESOLUTION_MS) {
    keys()
      .update(apiKey.id, { lastUsedAt: new Date().toISOString() })
      .catch((err) => console.error('Failed to update lastUsedAt', err))
  }
  return apiKey
}

export function listApiKeys(userId?: string): Promise<ApiKey[]> {
  return keys().getFullList({
    filter: userId ? pb.filter('user = {:userId}', { userId }) : undefined,
    sort: '-created',
    expand: userId ? undefined : 'user',
  })
}

/** Revoke a key. With userId, only if the key belongs to that user. */
export async function revokeApiKey(id: string, userId?: string): Promise<boolean> {
  try {
    const apiKey = await keys().getOne(id)
    if ((userId && apiKey.user !== userId) || apiKey.revokedAt) return false
    await keys().update(id, { revokedAt: new Date().toISOString() })
    return true
  } catch (err) {
    if (isNotFound(err)) return false
    throw err
  }
}
