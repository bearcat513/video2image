// In-memory rate limits: at most `limit` hits per key in any `windowMs`.
// They are per server process, so they reset on restart and aren't shared
// between several app instances.

export class RateLimiter {
  private hits = new Map<string, number[]>()
  private lastSweep = Date.now()

  constructor(
    readonly limit: number,
    readonly windowMs: number
  ) {}

  /** Count a hit for `key`. Returns 0 if allowed, or how many seconds until it would be. */
  hit(key: string, now = Date.now()): number {
    if (this.limit <= 0) return 0
    this.sweep(now)
    const since = now - this.windowMs
    const times = (this.hits.get(key) ?? []).filter((t) => t > since)
    if (times.length >= this.limit) {
      this.hits.set(key, times)
      return Math.max(1, Math.ceil((times[0]! + this.windowMs - now) / 1000))
    }
    times.push(now)
    this.hits.set(key, times)
    return 0
  }

  /** Drop keys with no recent hits, so the map doesn't grow forever. */
  private sweep(now: number): void {
    if (now - this.lastSweep < this.windowMs) return
    this.lastSweep = now
    const since = now - this.windowMs
    for (const [key, times] of this.hits) {
      if (!times.some((t) => t > since)) this.hits.delete(key)
    }
  }
}
