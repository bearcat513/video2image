// Webhooks: when a guide is completed or fails, the server POSTs it to a URL.
//
// Each user can set a default URL on the Webhooks page; an API upload can
// override it for one guide with `callbackUrl`. Every request is signed with
// the user's secret (stored in the `webhooks` collection):
//
//   X-Webhook-Id         a unique id per delivery (the same on every retry)
//   X-Webhook-Event      guide.completed, guide.failed or ping
//   X-Webhook-Timestamp  Unix seconds
//   X-Webhook-Signature  sha256=<hex HMAC-SHA256 of "<timestamp>.<body>" with the secret>
//
// Failed deliveries are retried after 10 s, 1 min and 5 min. Retries are kept
// in memory, so a restart drops them.
//
//   WEBHOOK_ALLOW_PRIVATE=true   allow URLs on private networks and localhost.
//                                Off by default, so users can't reach services
//                                inside the server's network (PocketBase, etc.).

import { lookup } from 'node:dns/promises'
import { BlockList, isIP } from 'node:net'
import type { RecordModel } from 'pocketbase'
import { type Guide, guides } from './guides'
import { isNotFound, pb } from './pb'
import { APP_URL, presentGuide } from './present'

export interface WebhookSettings extends RecordModel {
  user: string
  url: string
  secret: string
}

export const ALLOW_PRIVATE = /^(1|true|yes)$/i.test(process.env.WEBHOOK_ALLOW_PRIVATE?.trim() ?? '')

const RETRY_DELAYS_MS = [10_000, 60_000, 300_000]
const TIMEOUT_MS = 10_000

const webhooks = () => pb.collection<WebhookSettings>('webhooks')

const newSecret = () => `whsec_${Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString('base64url')}`

export async function getWebhookSettings(userId: string): Promise<WebhookSettings | null> {
  try {
    return await webhooks().getFirstListItem(pb.filter('user = {:userId}', { userId }))
  } catch (err) {
    if (isNotFound(err)) return null
    throw err
  }
}

/** The user's settings, created (with a new secret and no URL) if they have none yet. */
export async function ensureWebhookSettings(userId: string): Promise<WebhookSettings> {
  return (await getWebhookSettings(userId)) ?? webhooks().create({ user: userId, url: '', secret: newSecret() })
}

/** Set (or with '', remove) the user's default webhook URL. Check it with webhookUrlProblem() first. */
export async function saveWebhookUrl(userId: string, url: string): Promise<WebhookSettings> {
  const settings = await ensureWebhookSettings(userId)
  return webhooks().update(settings.id, { url })
}

export async function regenerateWebhookSecret(userId: string): Promise<WebhookSettings> {
  const settings = await ensureWebhookSettings(userId)
  return webhooks().update(settings.id, { secret: newSecret() })
}

// ── Checking URLs ──────────────────────────────────────────────────────────

const privateRanges = new BlockList()
for (const [net, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3],
] as const) {
  privateRanges.addSubnet(net, prefix, 'ipv4')
}
for (const [net, prefix] of [['::', 127], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]] as const) {
  privateRanges.addSubnet(net, prefix, 'ipv6')
}

function isPrivateAddress(address: string): boolean {
  // IPv4 written as IPv6, e.g. ::ffff:127.0.0.1
  const mapped = address.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i)?.[1]
  if (mapped) return privateRanges.check(mapped, 'ipv4')
  return privateRanges.check(address, isIP(address) === 6 ? 'ipv6' : 'ipv4')
}

/** Why a webhook URL can't be used as written, or null. Doesn't look the host up. */
export function webhookUrlProblem(raw: string): string | null {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return 'The webhook URL is not a valid URL.'
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return 'The webhook URL must start with https:// or http://.'
  if (url.username || url.password) return "The webhook URL can't contain a user name or password."
  if (raw.length > 2000) return 'The webhook URL is too long (2,000 characters at most).'
  return null
}

/** Throws if the URL's host is on a private network (unless WEBHOOK_ALLOW_PRIVATE). */
async function checkDestination(url: URL): Promise<void> {
  if (ALLOW_PRIVATE) return
  const host = url.hostname.replace(/^\[|\]$/g, '')
  const addresses = isIP(host) ? [{ address: host }] : await lookup(host, { all: true })
  if (addresses.length === 0) throw new Error(`${host} did not resolve to an address`)
  if (addresses.some((a) => isPrivateAddress(a.address))) {
    throw new Error(`${host} is on a private network; webhooks can only be sent to public addresses`)
  }
}

// ── Sending ────────────────────────────────────────────────────────────────

export type WebhookEvent = 'guide.completed' | 'guide.failed' | 'ping'

/** The signature header value for a body. Exported for tests and docs. */
export function signWebhook(secret: string, timestamp: number, body: string): string {
  return `sha256=${new Bun.CryptoHasher('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`
}

/** One attempt. Returns null on success (any 2xx), or what went wrong. */
async function deliverOnce(url: string, secret: string, id: string, event: WebhookEvent, body: string): Promise<string | null> {
  try {
    const target = new URL(url)
    await checkDestination(target)
    const timestamp = Math.floor(Date.now() / 1000)
    const res = await fetch(target, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'video-2-image-webhook/1',
        'X-Webhook-Id': id,
        'X-Webhook-Event': event,
        'X-Webhook-Timestamp': String(timestamp),
        'X-Webhook-Signature': signWebhook(secret, timestamp, body),
      },
      body,
      // A redirect could point somewhere checkDestination() didn't check
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    await res.body?.cancel()
    if (res.status >= 200 && res.status < 300) return null
    if (res.status >= 300 && res.status < 400) return `the server answered with a redirect (${res.status}); redirects aren't followed`
    return `the server answered ${res.status}`
  } catch (err) {
    if (err instanceof Error && err.name === 'TimeoutError') return `no answer within ${TIMEOUT_MS / 1000} seconds`
    return err instanceof Error ? err.message : String(err)
  }
}

/**
 * Notify the guide's webhook (its own callbackUrl, else the owner's default)
 * that it finished, retrying on failure. Saves how it went on the guide.
 * Never throws.
 */
export async function sendGuideWebhook(guide: Guide): Promise<void> {
  try {
    const settings = await getWebhookSettings(guide.user)
    const url = guide.callbackUrl || settings?.url
    if (!url || !settings) return

    const event: WebhookEvent = guide.status === 'completed' ? 'guide.completed' : 'guide.failed'
    const id = crypto.randomUUID()
    const body = JSON.stringify({ id, event, createdAt: new Date().toISOString(), guide: presentGuide(guide, { origin: APP_URL }) })
    const save = (fields: Partial<Guide>) =>
      guides().update(guide.id, fields).catch((err) => console.error(`Saving webhook status for guide ${guide.id} failed`, err))

    await save({ webhookStatus: 'pending', webhookError: '' })
    let problem: string | null = null
    for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt++) {
      if (attempt > 0) await Bun.sleep(RETRY_DELAYS_MS[attempt - 1]!)
      // The guide may have been deleted (or retried) while waiting
      if (attempt > 0 && !(await stillFinished(guide))) return
      problem = await deliverOnce(url, settings.secret, id, event, body)
      if (!problem) {
        await save({ webhookStatus: 'delivered', webhookError: '' })
        return
      }
      console.warn(`Webhook for guide ${guide.id} failed (attempt ${attempt + 1}): ${problem}`)
    }
    await save({ webhookStatus: 'failed', webhookError: `${problem}`.slice(0, 1000) })
  } catch (err) {
    console.error(`Webhook for guide ${guide.id} failed`, err)
  }
}

async function stillFinished(guide: Guide): Promise<boolean> {
  try {
    const now = await guides().getOne(guide.id, { fields: 'status' })
    return now.status === guide.status
  } catch {
    return false
  }
}

/** Send a `ping` to the user's default URL once, for the "Send test" button. Returns null on success, or the problem. */
export async function sendTestWebhook(userId: string): Promise<string | null> {
  const settings = await getWebhookSettings(userId)
  if (!settings?.url) return 'Save a webhook URL first.'
  const id = crypto.randomUUID()
  const body = JSON.stringify({ id, event: 'ping', createdAt: new Date().toISOString() })
  return deliverOnce(settings.url, settings.secret, id, 'ping', body)
}
