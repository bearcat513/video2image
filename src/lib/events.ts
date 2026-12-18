// Guide updates inside this server process: the queue publishes them, and the
// progress streams (server-sent events), `?wait=true` and webhooks listen.
// They are not shared between app instances; see queue.ts.

import { EventEmitter } from 'node:events'
import type { Guide } from './guides'

const emitter = new EventEmitter()
// Every open guide page holds a listener; there is no sensible fixed maximum
emitter.setMaxListeners(0)

/** Tell listeners that a guide changed (status or progress). */
export function publishGuide(guide: Guide): void {
  emitter.emit(`guide:${guide.id}`, guide)
}

/** Listen for changes to one guide. Returns a function that stops listening. */
export function onGuide(id: string, listener: (guide: Guide) => void): () => void {
  emitter.on(`guide:${id}`, listener)
  return () => emitter.off(`guide:${id}`, listener)
}

/** Tell listeners the queue moved: a guide was taken from it, so queue positions changed. */
export function publishQueueMoved(): void {
  emitter.emit('queue')
}

/** Listen for the queue moving. Returns a function that stops listening. */
export function onQueueMoved(listener: () => void): () => void {
  emitter.on('queue', listener)
  return () => emitter.off('queue', listener)
}
