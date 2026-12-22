// One-off migration from the SQLite version of this app to PocketBase.
//
//   bun run scripts/migrate-from-sqlite.ts <owner-email> [data-dir]
//
// Copies, for the PocketBase user <owner-email>:
//   - API keys from DATA_DIR/app.db (their hashes, so existing keys keep working;
//     keys that are already in PocketBase are skipped)
//   - guides from DATA_DIR/<uuid>/job.json, with the video, frames and PDF
//
// The request log is not copied. Original creation dates can't be set on
// PocketBase autodate fields, so migrated records show the migration time.
// Guides are not de-duplicated: run this once, then remove the old data folder.

import { Database } from 'bun:sqlite'
import { readdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { connectPocketBase, isNotFound, pb } from '../src/lib/pb'
import { ensureCollections } from '../src/lib/schema'

const [email, dataDirArg] = process.argv.slice(2)
if (!email) {
  console.error('Usage: bun run scripts/migrate-from-sqlite.ts <owner-email> [data-dir]')
  process.exit(1)
}
const dataDir = resolve(dataDirArg ?? process.env.DATA_DIR ?? './data')

await connectPocketBase({ retries: 1 })
await ensureCollections()

const user = await pb
  .collection('users')
  .getFirstListItem(pb.filter('email = {:email}', { email }))
  .catch((err) => {
    if (isNotFound(err)) {
      console.error(`No PocketBase user with email ${email}. Create one first: bun run user create <email>`)
      process.exit(1)
    }
    throw err
  })

// ------------------------------------------------------------------ API keys

const dbPath = join(dataDir, 'app.db')
if (await Bun.file(dbPath).exists()) {
  const db = new Database(dbPath, { readonly: true })
  const rows = db
    .query<
      { name: string; key_prefix: string; key_hash: string; last_used_at: string | null; revoked_at: string | null },
      []
    >('SELECT name, key_prefix, key_hash, last_used_at, revoked_at FROM api_keys ORDER BY id')
    .all()
  db.close()

  let copied = 0
  for (const row of rows) {
    const exists = await pb
      .collection('api_keys')
      .getFirstListItem(pb.filter('keyHash = {:hash}', { hash: row.key_hash }))
      .then(() => true)
      .catch((err) => (isNotFound(err) ? false : Promise.reject(err)))
    if (exists) continue
    await pb.collection('api_keys').create({
      user: user.id,
      name: row.name,
      prefix: row.key_prefix,
      keyHash: row.key_hash,
      lastUsedAt: row.last_used_at ?? '',
      revokedAt: row.revoked_at ?? '',
    })
    copied++
  }
  console.log(`API keys: copied ${copied}, skipped ${rows.length - copied} already in PocketBase`)
} else {
  console.log(`No database at ${dbPath}; skipping API keys`)
}

// ------------------------------------------------------------------ guides

interface OldJob {
  id: string
  status: string
  videoName: string
  videoFile: string
  intervalSeconds: number
  frameCount: number
  pdfFile: string | null
  error: { message: string; details?: string } | null
}

async function fileFrom(path: string, name: string, type: string): Promise<File | null> {
  const f = Bun.file(path)
  return (await f.exists()) ? new File([await f.arrayBuffer()], name, { type }) : null
}

let guides = 0
for (const id of await readdir(dataDir).catch(() => [] as string[])) {
  if (!/^[0-9a-f-]{36}$/.test(id)) continue
  const jobFile = Bun.file(join(dataDir, id, 'job.json'))
  if (!(await jobFile.exists())) continue
  const job = (await jobFile.json()) as OldJob
  const dir = join(dataDir, id)
  const completed = job.status === 'completed'

  const video = await fileFrom(join(dir, job.videoFile), job.videoName + job.videoFile.replace(/^input/, ''), '')
  const pdf = completed && job.pdfFile ? await fileFrom(join(dir, job.pdfFile), `${job.videoName}.pdf`, 'application/pdf') : null

  let record = await pb.collection('guides').create({
    user: user.id,
    status: completed ? 'completed' : 'failed',
    videoName: job.videoName,
    interval: job.intervalSeconds,
    frameCount: job.frameCount,
    errorMessage: completed ? '' : (job.error?.message ?? 'Did not finish before the migration').slice(0, 1000),
    errorDetails: (job.error?.details ?? '').slice(-10_000),
    ...(video ? { video } : {}),
    ...(pdf ? { pdf } : {}),
  })

  const frameNames = (await readdir(join(dir, 'frames')).catch(() => [] as string[]))
    .filter((f) => /^frame_\d{4,}\.png$/.test(f))
    .sort()
  for (let i = 0; i < frameNames.length; i += 25) {
    const batch = await Promise.all(
      frameNames.slice(i, i + 25).map(async (n) => (await fileFrom(join(dir, 'frames', n), n, 'image/png'))!)
    )
    record = await pb.collection('guides').update(record.id, { 'frames+': batch })
  }
  console.log(`Guide "${job.videoName}" (${id}) → ${record.id}: ${frameNames.length} frames${pdf ? ', PDF' : ''}`)
  guides++
}
console.log(`Guides: copied ${guides}`)
