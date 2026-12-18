// The client's IP address, for the request log and rate limits.
//
//   TRUST_PROXY   unset or false: ignore X-Forwarded-For, since any client can
//                 send it, and use the address of the connection.
//                 true or 1: the app runs behind one reverse proxy (Coolify,
//                 Traefik, nginx, Azure...), so use the address it added.
//                 A number N: behind N proxies in a row (e.g. 2 for Cloudflare
//                 in front of Coolify).
//
// Proxies append to X-Forwarded-For, so the addresses they added are the last
// ones; anything before them came from the client and can't be trusted.

import type { Context } from 'hono'

function parseHops(raw: string | undefined): number {
  const value = raw?.trim().toLowerCase() ?? ''
  if (value === 'true' || value === 'yes') return 1
  const n = Number(value)
  return Number.isInteger(n) && n > 0 ? n : 0
}

export const TRUSTED_PROXY_HOPS = parseHops(process.env.TRUST_PROXY)

/**
 * Some proxies (Azure App Service) add the client's port: "1.2.3.4:5678" or
 * "[2001:db8::1]:5678". The port changes per connection, so drop it.
 */
function withoutPort(address: string): string {
  const v6 = address.match(/^\[([^\]]+)\](?::\d+)?$/)
  if (v6) return v6[1]!
  const v4 = address.match(/^(\d+\.\d+\.\d+\.\d+):\d+$/)
  return v4 ? v4[1]! : address
}

type BunServer = { requestIP?: (r: Request) => { address: string } | null }

export function clientIp(c: Context): string | null {
  if (TRUSTED_PROXY_HOPS > 0) {
    const chain = (c.req.header('X-Forwarded-For') ?? '').split(',').map((s) => s.trim()).filter(Boolean)
    const ip = chain[chain.length - TRUSTED_PROXY_HOPS]
    if (ip) return withoutPort(ip)
  }
  return (c.env as BunServer | undefined)?.requestIP?.(c.req.raw)?.address ?? null
}

/**
 * The origin people reach this app at, for links shown to them (share links):
 * APP_URL if set; behind a trusted proxy, the host and scheme it forwarded;
 * otherwise the request's own.
 */
export function publicOrigin(c: Context): string {
  const appUrl = process.env.APP_URL?.trim().replace(/\/+$/, '')
  if (appUrl) return appUrl
  const url = new URL(c.req.url)
  if (TRUSTED_PROXY_HOPS > 0) {
    const proto = c.req.header('X-Forwarded-Proto')?.split(',')[0]?.trim()
    const host = c.req.header('X-Forwarded-Host')?.split(',')[0]?.trim()
    if (host && /^[\w.-]+(:\d+)?$/.test(host)) return `${proto === 'https' ? 'https' : url.protocol.slice(0, -1)}://${host}`
  }
  return url.origin
}
