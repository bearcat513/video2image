// The processing queue. Guides wait in PocketBase with status "queued", and
// this worker processes the oldest ones, MAX_CONCURRENT_GUIDES at a time, so
// memory use doesn't depend on how many people upload at once.
//
// It assumes one app instance: two instances would both take the same guide.

import { readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { onGuide, publishGuide, publishQueueMoved } from './events'
import { getGuideById, type Guide, guides, isRunning, processGuide } from './guides'
import { MAX_CONCURRENT_GUIDES } from './limits'
import { pb } from './pb'
import { sendGuideWebhook } from './webhooks'

let active = 0
let filling = false
let again = false

/** Check for queued guides now. Call it after queueing one. */
export function kickQueue(): void {
  if (filling) {
    again = true
    return
  }
  void fill()
}

async function fill(): Promise<void> {
  filling = true
  try {
    do {
      again = false
      while (active < MAX_CONCURRENT_GUIDES) {
        const guide = await claimNext()
        if (!guide) break
        active++
        void run(guide).finally(() => {
          active--
          kickQueue()
        })
      }
    } while (again)
  } catch (err) {
    console.error('The queue could not read the next guide; trying again in 30 seconds', err)
  } finally {
    filling = false
  }
}

/** Take the oldest queued guide and mark it as processing. */
async function claimNext(): Promise<Guide | null> {
  const { items } = await guides().getList(1, 1, { filter: 'status = "queued"', sort: 'created' })
  const next = items[0]
  if (!next) return null
  const guide = await guides().update(next.id, { status: 'processing', progress: { step: 'Starting', done: 0, total: 0 } })
  publishGuide(guide)
  publishQueueMoved()
  return guide
}

async function run(guide: Guide): Promise<void> {
  const done = await processGuide(guide)
  publishGuide(done)
  // Not awaited: delivery retries for several minutes and shouldn't hold up the queue
  void sendGuideWebhook(done)
}

/**
 * On startup: guides that were processing when the server stopped go back in
 * the queue (their video is stored), then processing starts. A safety timer
 * checks the queue every 30 seconds too.
 */
export async function startQueue(): Promise<void> {
  await removeLeftoverWorkFolders()
  const interrupted = await guides().getFullList({ filter: 'status = "processing"' })
  for (const guide of interrupted) {
    console.log(`Requeueing guide ${guide.id}, interrupted by a restart`)
    await guides().update(guide.id, {
      status: 'queued',
      frames: [],
      pdf: null,
      transcript: [],
      frameTimes: null,
      progress: null,
      sizeBytes: guide.videoBytes || 0,
    })
  }
  setInterval(kickQueue, 30_000).unref()
  kickQueue()
}

/**
 * A crash or restart leaves the work folders of the guides it interrupted in
 * the temporary directory. Nothing is running yet at startup, so they can go.
 */
async function removeLeftoverWorkFolders(): Promise<void> {
  const dir = tmpdir()
  const leftovers = (await readdir(dir).catch(() => [])).filter((name) => /^v2i-/.test(name))
  for (const name of leftovers) await rm(join(dir, name), { recursive: true, force: true })
  if (leftovers.length) console.log(`Removed ${leftovers.length} leftover work folders from ${dir}`)
}

/** Wait until a guide is completed or failed. */
export function waitForGuide(id: string): Promise<Guide> {
  return new Promise((resolve, reject) => {
    const stop = onGuide(id, (guide) => {
      if (!isRunning(guide)) {
        stop()
        resolve(guide)
      }
    })
    // It may have finished before we started listening
    getGuideById(id).then(
      (guide) => {
        if (guide && !isRunning(guide)) {
          stop()
          resolve(guide)
        }
      },
      (err) => {
        stop()
        reject(err)
      }
    )
  })
}

/** Each queued guide's place in the queue (1 = next), by id. */
export async function queuePositions(): Promise<Map<string, number>> {
  const queued = await guides().getFullList({ filter: 'status = "queued"', sort: 'created', fields: 'id' })
  return new Map(queued.map((g, i) => [g.id, i + 1]))
}

/** One queued guide's place in the queue, or null if it isn't queued. */
export async function queuePosition(guide: Guide): Promise<number | null> {
  if (guide.status !== 'queued') return null
  const { totalItems } = await guides().getList(1, 1, {
    filter: pb.filter('status = "queued" && created < {:created}', { created: guide.created }),
    fields: 'id',
  })
  return totalItems + 1
}
