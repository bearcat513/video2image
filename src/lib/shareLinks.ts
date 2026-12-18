// Share links: a read-only public page for one guide, at /s/<token>. It shows
// the screenshots and transcript and offers the PDF and zip, but not the
// original video. A link works until it expires or its owner revokes it, and
// deleting the guide deletes its links.

import type { RecordModel } from 'pocketbase'
import { getGuideById, type Guide } from './guides'
import { isNotFound, pb } from './pb'

export interface ShareLink extends RecordModel {
  user: string
  guide: string
  token: string
  expiresAt: string // '' = never
  revokedAt: string
  lastViewedAt: string
  created: string
}

/** The expiry choices offered, in days (0 = never). */
export const SHARE_EXPIRY_DAYS = [1, 7, 30, 90, 0] as const

const links = () => pb.collection<ShareLink>('share_links')

/** PocketBase dates look like "2026-12-18 10:00:00.000Z". */
const toDate = (value: string) => new Date(value.replace(' ', 'T'))

export function isActive(link: ShareLink, now = new Date()): boolean {
  return !link.revokedAt && (!link.expiresAt || toDate(link.expiresAt) > now)
}

export async function createShareLink(guide: Guide, expiresInDays: number): Promise<ShareLink> {
  const token = Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString('base64url')
  const expiresAt = expiresInDays > 0 ? new Date(Date.now() + expiresInDays * 86_400_000).toISOString() : ''
  return links().create({ user: guide.user, guide: guide.id, token, expiresAt })
}

/** A guide's links, newest first; with `activeOnly`, without expired and revoked ones. */
export async function listShareLinks(guideId: string, { activeOnly = false } = {}): Promise<ShareLink[]> {
  const all = await links().getFullList({ filter: pb.filter('guide = {:guideId}', { guideId }), sort: '-created' })
  return activeOnly ? all.filter((l) => isActive(l)) : all
}

/** Revoke one of a guide's links. Returns false if it doesn't exist, belongs to another guide, or is already revoked. */
export async function revokeShareLink(guideId: string, linkId: string): Promise<boolean> {
  try {
    const link = await links().getOne(linkId)
    if (link.guide !== guideId || link.revokedAt) return false
    await links().update(link.id, { revokedAt: new Date().toISOString() })
    return true
  } catch (err) {
    if (isNotFound(err)) return false
    throw err
  }
}

/** The guide behind an active link, or null for unknown, expired and revoked links. */
export async function resolveShareLink(token: string): Promise<{ link: ShareLink; guide: Guide } | null> {
  if (!/^[\w-]{20,100}$/.test(token)) return null
  let link: ShareLink
  try {
    link = await links().getFirstListItem(pb.filter('token = {:token}', { token }))
  } catch (err) {
    if (isNotFound(err)) return null
    throw err
  }
  if (!isActive(link)) return null
  const guide = await getGuideById(link.guide)
  if (!guide || guide.status !== 'completed') return null

  // At most one write a minute per link, however many images the page loads
  if (!link.lastViewedAt || Date.now() - toDate(link.lastViewedAt).getTime() > 60_000) {
    links()
      .update(link.id, { lastViewedAt: new Date().toISOString() })
      .catch((err) => console.error('Failed to update lastViewedAt', err))
  }
  return { link, guide }
}

/** The public URL of a link. */
export function shareUrl(origin: string, link: ShareLink): string {
  return `${origin}/s/${link.token}`
}
