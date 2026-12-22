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
// Failed deliveries are retried after 10 s, 1 min and 5 min. The state of a
// delivery is saved on the guide, so a restart picks it up again.
//
//   WEBHOOK_ALLOW_PRIVATE=true   allow URLs on private networks and localhost.
//                                Off by default, so users can't reach services
//                                inside the server's network (PocketBase, etc.).

import { lookup } from 'node:dns/promises'
import { type IncomingMessage, request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { BlockList, isIP } from 'node:net'
import type { RecordModel } from 'pocketbase'
import { type Guide, guides, type WebhookDelivery } from './guides'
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

export function isPrivateAddress(address: string): boolean {
  // IPv4 written as IPv6: ::ffff:127.0.0.1, or ::ffff:7f00:1 as URLs write it
  const mapped = address.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i)?.[1]
  if (mapped) return privateRanges.check(mapped, 'ipv4')
  const hex = address.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i)
  if (hex) {
    const [high, low] = [Number.parseInt(hex[1]!, 16), Number.parseInt(hex[2]!, 16)]
    return privateRanges.check([high >> 8, high & 255, low >> 8, low & 255].join('.'), 'ipv4')
  }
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

interface Address {
  address: string
  family: number
}

/**
 * The address to send a webhook to. Throws if the host is on a private network
 * (unless WEBHOOK_ALLOW_PRIVATE).
 */
async function resolveDestination(url: URL): Promise<Address> {
  const host = url.hostname.replace(/^\[|\]$/g, '')
  const addresses: Address[] = isIP(host) ? [{ address: host, family: isIP(host) }] : await lookup(host, { all: true })
  const first = addresses[0]
  if (!first) throw new Error(`${host} did not resolve to an address`)
  if (!ALLOW_PRIVATE && addresses.some((a) => isPrivateAddress(a.address))) {
    throw new Error(`${host} is on a private network; webhooks can only be sent to public addresses`)
  }
  return first
}

// ── Sending ────────────────────────────────────────────────────────────────

export type WebhookEvent = 'guide.completed' | 'guide.failed' | 'ping'

/** The signature header value for a body. Exported for tests and docs. */
export function signWebhook(secret: string, timestamp: number, body: string): string {
  return `sha256=${new Bun.CryptoHasher('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`
}

/**
 * POST to a URL, connecting to `to` rather than looking the host up again: the
 * answer could have changed since it was checked. The Host header and the TLS
 * certificate check still use the URL's host. Returns the status; redirects
 * aren't followed, since they could lead somewhere that wasn't checked.
 */
export function postTo(url: URL, to: Address, headers: Record<string, string>, body: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const send = url.protocol === 'https:' ? httpsRequest : httpRequest
    const req = send(
      url,
      {
        method: 'POST',
        headers: { ...headers, 'Content-Length': String(Buffer.byteLength(body)) },
        // A new connection each time: a pooled one could go to another address
        agent: false,
        lookup: (_host, options, callback) => {
          if (options.all) callback(null, [to])
          else callback(null, to.address, to.family)
        },
      },
      (res: IncomingMessage) => {
        clearTimeout(timer)
        resolve(res.statusCode ?? 0)
        // The answer's body isn't needed
        res.on('error', () => {})
        res.destroy()
      }
    )
    const timer = setTimeout(() => {
      reject(new Error(`no answer within ${TIMEOUT_MS / 1000} seconds`))
      req.destroy()
    }, TIMEOUT_MS)
    req.on('error', (err) => {
      clearTimeout(timer)
      reject(err)
    })
    req.end(body)
  })
}

/** One attempt. Returns null on success (any 2xx), or what went wrong. */
async function deliverOnce(url: string, secret: string, id: string, event: WebhookEvent, body: string): Promise<string | null> {
  try {
    const target = new URL(url)
    const address = await resolveDestination(target)
    const timestamp = Math.floor(Date.now() / 1000)
    const status = await postTo(
      target,
      address,
      {
        'Content-Type': 'application/json',
        'User-Agent': 'video-2-image-webhook/1',
        'X-Webhook-Id': id,
        'X-Webhook-Event': event,
        'X-Webhook-Timestamp': String(timestamp),
        'X-Webhook-Signature': signWebhook(secret, timestamp, body),
      },
      body
    )
    if (status >= 200 && status < 300) return null
    if (status >= 300 && status < 400) return `the server answered with a redirect (${status}); redirects aren't followed`
    return `the server answered ${status}`
  } catch (err) {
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
    if (!settings || !(guide.callbackUrl || settings.url)) return
    const now = new Date().toISOString()
    await deliver(guide, { id: crypto.randomUUID(), createdAt: now, attempts: 0, nextAttemptAt: now })
  } catch (err) {
    console.error(`Webhook for guide ${guide.id} failed`, err)
  }
}

/** On startup: carry on with the deliveries that a restart interrupted, each when its next attempt is due. */
export async function resumeWebhooks(): Promise<void> {
  const pending = await guides().getFullList({ filter: 'webhookStatus = "pending"' })
  if (pending.length) console.log(`Resuming ${pending.length} webhook deliveries interrupted by a restart`)
  for (const guide of pending) {
    // Not awaited: they can take minutes. Without a saved delivery (from an older version), start over
    if (!guide.webhookDelivery) void sendGuideWebhook(guide)
    else void deliver(guide, guide.webhookDelivery).catch((err) => console.error(`Webhook for guide ${guide.id} failed`, err))
  }
}

/** Make the attempts a delivery has left. */
async function deliver(guide: Guide, delivery: WebhookDelivery): Promise<void> {
  const save = (fields: Partial<Guide>) =>
    guides()
      .update(guide.id, fields)
      .catch((err) => console.error(`Saving webhook status for guide ${guide.id} failed`, err))

  const event: WebhookEvent = guide.status === 'completed' ? 'guide.completed' : 'guide.failed'
  const body = JSON.stringify({
    id: delivery.id,
    event,
    createdAt: delivery.createdAt,
    guide: presentGuide(guide, { origin: APP_URL }),
  })
  if (delivery.attempts === 0) await save({ webhookStatus: 'pending', webhookError: '', webhookDelivery: delivery })

  for (;;) {
    const wait = new Date(delivery.nextAttemptAt).getTime() - Date.now()
    if (wait > 0) await Bun.sleep(wait)
    // The guide may have been deleted or retried, or the webhook changed, while waiting
    if (delivery.attempts > 0 && !(await isCurrent(guide, delivery))) return
    const settings = await getWebhookSettings(guide.user)
    const url = guide.callbackUrl || settings?.url
    if (!settings || !url) {
      await save({ webhookStatus: '', webhookError: '', webhookDelivery: null })
      return
    }

    const problem = await deliverOnce(url, settings.secret, delivery.id, event, body)
    if (!problem) {
      await save({ webhookStatus: 'delivered', webhookError: '', webhookDelivery: null })
      return
    }
    const attempts = delivery.attempts + 1
    console.warn(`Webhook for guide ${guide.id} failed (attempt ${attempts}): ${problem}`)
    const delay = RETRY_DELAYS_MS[attempts - 1]
    const webhookError = problem.slice(0, 1000)
    if (delay === undefined) {
      await save({ webhookStatus: 'failed', webhookError, webhookDelivery: null })
      return
    }
    delivery = { ...delivery, attempts, nextAttemptAt: new Date(Date.now() + delay).toISOString() }
    await save({ webhookError, webhookDelivery: delivery })
  }
}

/** Whether this is still the delivery the guide is waiting for. */
async function isCurrent(guide: Guide, delivery: WebhookDelivery): Promise<boolean> {
  try {
    const now = await guides().getOne(guide.id, { fields: 'webhookDelivery' })
    return now.webhookDelivery?.id === delivery.id
  } catch (err) {
    // Deleted: stop. Anything else (PocketBase restarting, for example): carry on
    return !isNotFound(err)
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
