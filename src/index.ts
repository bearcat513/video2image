import app from './app'
import { backfillGuideSizes } from './lib/guides'
import { MAX_REQUEST_BYTES, STORAGE_QUOTA_BYTES } from './lib/limits'
import { hasQpdf } from './lib/media'
import { connectPocketBase } from './lib/pb'
import { startQueue } from './lib/queue'
import { startRequestLogCleanup } from './lib/requestLog'
import { ensureCollections } from './lib/schema'
import { resumeWebhooks } from './lib/webhooks'

await connectPocketBase()
await ensureCollections()
// Before the queue, so it only finds deliveries from before the restart
await resumeWebhooks()
await startQueue()
startRequestLogCleanup()
if (STORAGE_QUOTA_BYTES > 0) void backfillGuideSizes().catch((err) => console.error('Backfilling guide sizes failed', err))
if (!hasQpdf()) console.warn('qpdf is not installed: PDFs are built in one ImageMagick call, which needs more memory')

export default {
  fetch: app.fetch,
  maxRequestBodySize: MAX_REQUEST_BYTES,
  // Seconds. The connection is quiet while a big upload is copied to
  // PocketBase; Bun's default of 10 could cut it off. 255 is the maximum.
  idleTimeout: 255,
}
