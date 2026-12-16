// API keys, stored in the PocketBase `api_keys` collection. Each key belongs
// to one user and gives access to that user's guides only. The key itself is
// never stored: only its SHA-256 hash and first few characters.

import type { RecordModel } from 'pocketbase'
import { isNotFound, pb } from './pb'

export interface ApiKey extends RecordModel {
  user: string
  name: string
  prefix: string
  lastUsedAt: string // '' when never used
  revokedAt: string // '' while active
  created: string
}

const KEY_PREFIX = 'v2i_'
const keys = () => pb.collection<ApiKey>('api_keys')

export function hashKey(key: string): string {
  return new Bun.CryptoHasher('sha256').update(key).digest('hex')
}

/** Create a key for a user. The plaintext key is returned once and never stored. */
export async function createApiKey(userId: string, name: string): Promise<{ key: string; apiKey: ApiKey }> {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  const key = KEY_PREFIX + Buffer.from(bytes).toString('base64url')
  const apiKey = await keys().create({
    user: userId,
    name,
    prefix: key.slice(0, KEY_PREFIX.length + 6),
    keyHash: hashKey(key),
  })
  return { key, apiKey }
}

/** Look up an active (non-revoked) key and mark it as used. */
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
  // Not awaited: a failed timestamp update shouldn't fail the request
  keys()
    .update(apiKey.id, { lastUsedAt: new Date().toISOString() })
    .catch((err) => console.error('Failed to update lastUsedAt', err))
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
