# Direct uploads and a processing queue

**Status:** the queue (part 2) is implemented: see `src/lib/queue.ts` and the
README's *How it works*. So are three memory fixes from the table below:
building the PDF in chunks joined with qpdf, sending files to PocketBase from
disk, and not transcribing while the PDF is built. Direct uploads (part 2) are
still a proposal, but less pressing: since December 2026 the app streams uploads
to disk (`src/lib/upload.ts`), so two 512 MB videos at once peak at about 170 MB
of memory instead of about 1.5 GB each. Direct uploads would still save disk
space, bandwidth and a pass through the app's proxy.

The rest describes how things were before both changes, when every video was held
in the app's memory and processing started the moment it arrived:

1. **Direct uploads.** The browser or API client sends the video straight to
   S3-compatible storage with a presigned URL. The app never receives the bytes.
2. **A queue.** Guides wait in PocketBase and are processed one at a time, so
   memory use no longer depends on how many people upload at once.

The two parts are independent. [Build the queue first](#rollout): it needs no
new infrastructure and removes most of the risk.

## Where the memory goes today

Measured on a Mac with Bun 1.4.5, so treat the numbers as a guide:

| Step | Memory or disk used | Fix |
| --- | --- | --- |
| Receiving a 500 MB upload and saving it to PocketBase | ~1.5 GB in the app | Direct uploads |
| Sending a 500 MB file to PocketBase from memory, as `processGuide` does with the PDF | ~1.5 GB (~1 GB from a file on disk) | Store the PDF in the bucket |
| Building a PDF from 120 1080p screenshots in one `magick` call | ~750 MB, plus 2.1 GB of disk cache | Build it in chunks |
| Several guides at once | All of the above, multiplied | Queue |
| Transcribing while the PDF is being built | Both tools' memory at once | Run them one after the other |

The same measurements for the proposed replacements:

| Step | Memory used |
| --- | --- |
| Downloading 500 MB from S3 to disk with `Bun.write(path, s3.file(key))` | ~20 MB |
| Uploading 500 MB from disk to S3 with `s3.write(key, Bun.file(path))` | ~150 MB |
| A `magick` call for 19 screenshots | ~470 MB, no disk cache |

**The PDF step limits long recordings more than upload size does.** ImageMagick
needs about 24 MB per 1080p screenshot, and spills to disk when it runs out of
memory. A one-hour recording at the default 2-second interval is 1,800
screenshots, or roughly 43 GB of temporary disk. Raising the upload limit
without fixing this only moves the failure.

## How it works

```
client                     app                         bucket          PocketBase
  │ 1. name, size, interval │                             │                 │
  ├────────────────────────►│ create guide: "uploading" ──┼────────────────►│
  │◄── presigned PUT URL ───┤                             │                 │
  │ 2. PUT video ───────────┼────────────────────────────►│                 │
  │ 3. complete             │                             │                 │
  ├────────────────────────►│ check the object's size ───►│                 │
  │◄── 202 queued ──────────┤ set "queued" ───────────────┼────────────────►│
  │                         │                             │                 │
  │                  worker │ take the oldest "queued" ───┼────────────────►│
  │                         │ stream the video to disk ◄──┤                 │
  │                         │ screenshots, PDF, transcript│                 │
  │                         │ store the PDF ─────────────►│                 │
  │                         │ store the rest, "completed" ┼────────────────►│
```

Guide statuses become:

```
uploading ──► queued ──► processing ──► completed
                ▲            │     └──► failed
                └────────────┘
          restarted mid-guide (once)
```

Videos and PDFs go in the bucket. Screenshots and transcripts stay in
PocketBase, which makes the thumbnails, and are sent in small batches already.

## Part 1: the queue

PocketBase is the queue: a guide with `status = "queued"` is a job. There is no
Redis or other service to run, and queued guides survive a restart. This relies
on running **one instance of the app**, which is already a requirement.

### Schema

New fields on `guides`, in `src/lib/schema.ts`:

| Field | Type | Purpose |
| --- | --- | --- |
| `status` | add the value `uploading` | Waiting for the client to finish uploading |
| `queuedAt` | date | Queue order |
| `attempts` | number | Stops a guide that crashes the app from being retried forever |
| `videoKey`, `pdfKey` | text | Object keys in the bucket (part 2) |
| `videoSize` | number | The size the client declared (part 2) |

> **`ensureCollections()` can't make the `status` change yet.** It only adds
> missing *fields*, so existing databases would reject `uploading`. Extend
> `ensure()` to add missing `values` to existing select fields. New indexes
> aren't added to existing collections either.

Also add `uploading` to the `GuideStatus` type (`src/lib/guides.ts`), to the
status enum in `GuideSchema` (`src/routes/guides.ts`), and to the status badge
styles. `isRunning()` stays as it is, so an unfinished upload can be deleted.

### The worker: `src/lib/queue.ts`

```ts
import { type Guide, processGuide } from './guides'
import { pb } from './pb'

const CONCURRENCY = Number(process.env.MAX_CONCURRENT_GUIDES) || 1
const MAX_ATTEMPTS = 2

const guides = () => pb.collection<Guide>('guides')

// Status changes that read first and then write run one at a time, so two
// workers can't take the same guide
let lock: Promise<unknown> = Promise.resolve()
function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const result = lock.then(fn)
  lock = result.catch(() => {})
  return result
}

let wake = Promise.withResolvers<void>()

/** Queue a guide whose video is stored. Safe to call twice for the same guide. */
export function enqueue(id: string): Promise<Guide> {
  return exclusive(async () => {
    const guide = await guides().getOne(id)
    if (guide.status !== 'uploading') return guide
    const queued = await guides().update(id, { status: 'queued', queuedAt: new Date().toISOString() })
    wake.resolve()
    wake = Promise.withResolvers()
    return queued
  })
}

function takeNext(): Promise<Guide | null> {
  return exclusive(async () => {
    const page = await guides().getList(1, 1, { filter: 'status = "queued"', sort: 'queuedAt', skipTotal: true })
    const next = page.items[0]
    if (!next) return null
    // A retry starts again, so drop screenshots saved by the first attempt
    return guides().update(next.id, { status: 'processing', 'attempts+': 1, frames: [] })
  })
}

async function worker(): Promise<never> {
  for (;;) {
    const woken = wake.promise // before looking, so a guide queued meanwhile isn't missed
    try {
      const guide = await takeNext()
      if (guide) {
        await processGuide(guide)
        continue
      }
    } catch (err) {
      console.error('Queue worker:', err)
    }
    await Promise.race([woken, Bun.sleep(30_000)])
  }
}

/** Replaces failInterruptedGuides(): put interrupted guides back in the queue, once. */
async function recover(): Promise<void> {
  for (const guide of await guides().getFullList({ filter: 'status = "processing"' })) {
    const retry = guide.attempts < MAX_ATTEMPTS
    await guides().update(
      guide.id,
      retry
        ? { status: 'queued' }
        : {
            status: 'failed',
            errorMessage:
              'The server stopped twice while processing this guide, possibly because it ran out of memory. ' +
              'Try a larger screenshot interval or a shorter recording.',
          }
    )
  }
}

export async function startQueue(): Promise<void> {
  // `bun --hot` runs index.ts again on every change: don't start more workers
  const g = globalThis as { queueStarted?: boolean }
  if (g.queueStarted) return
  g.queueStarted = true
  await recover()
  for (let i = 0; i < CONCURRENCY; i++) void worker()
}
```

In `src/index.ts`, `await startQueue()` replaces `await failInterruptedGuides()`.

### Changes to `processGuide`

- **Take only the guide**, not the uploaded file, and fetch the video from
  storage. Nothing is then held in memory while a guide waits. Guides without a
  `videoKey` are read from PocketBase:

  ```ts
  if (guide.videoKey) await Bun.write(videoPath, storage.file(guide.videoKey))
  else await Bun.write(videoPath, new Response(await openGuideFile(guide, guide.video)))
  ```

- **Leave `status: 'processing'` to the worker**, which has already set it.
- **Transcribe after the PDF is built**, not alongside it. Guides take somewhat
  longer, but whisper and ImageMagick no longer compete for memory.
- **Build the PDF in chunks** of 20 screenshots, then join them. Each
  `magick` call then stays within its memory limits. Add `qpdf` to the
  Dockerfile's `apk add` line and to `missingDependencies()`:

  ```
  magick frame_0001.png … frame_0020.png pdf:part_0001.pdf
  magick frame_0021.png … frame_0040.png pdf:part_0002.pdf
  qpdf --empty --pages part_0001.pdf part_0002.pdf … -- guide.pdf
  ```

### Limits and API behaviour

- **Per-user limit.** Refuse new uploads with `429` when a user already has 20
  guides that are uploading, queued or processing. Otherwise one person can
  fill the queue and the disk.
- **`?wait=true`** can now include time in the queue. Wait up to 200 seconds,
  inside the server's 255-second idle timeout, then return `202` with the
  current guide. Clients must already handle `202` by polling. Platforms with
  shorter timeouts still cut the request off.
- **Queue position.** Show "2 guides ahead of yours" on the guide page: count
  the `queued` guides with an earlier `queuedAt`.

### What this does and doesn't guarantee

The queue caps how much work runs at once. It can't make a single huge guide
fit: an 8K recording can still exhaust a small server. Two backstops:

- **Set a memory limit on the app container** (`mem_limit` in
  `docker-compose.yml`), so running out of memory affects the app and not
  PocketBase or the whole host.
- **`attempts`** means a guide that takes the app down is tried twice, then
  marked `failed`, and the queue moves on. If only a tool is killed (exit code
  137), the guide fails immediately with the existing message.

Keep `MAX_CONCURRENT_GUIDES=1` on 4 GiB. Try 2 on 8 GiB, and check memory with
`docker stats` while two long recordings are processed.

## Part 2: direct uploads

### Choosing storage

Any S3-compatible service works, such as AWS S3, Cloudflare R2 or Backblaze B2.
Use a separate private bucket rather than the one PocketBase might use for its
own files.

**Azure Blob Storage is not S3-compatible.** If videos must stay in Azure, the
same design works with SAS URLs and the `@azure/storage-blob` package. Only
`src/lib/storage.ts` and the client's `PUT` change (Azure also requires an
`x-ms-blob-type: BlockBlob` header). Decide this before starting.

### Bucket setup

- **Block public access.** Every object is reached through a presigned URL or the app.
- **Credentials** limited to this bucket: get, put, delete and list objects,
  and abort multipart uploads. Without list permission, AWS reports a missing
  object as `403` instead of `404`.
- **CORS**, so browsers may upload from the app's address:

  ```json
  [
    {
      "AllowedOrigins": ["https://video2image.example.com"],
      "AllowedMethods": ["PUT"],
      "AllowedHeaders": ["content-type"],
      "MaxAgeSeconds": 3600
    }
  ]
  ```

- **Lifecycle rule:** abort incomplete multipart uploads after 1 day. Don't add
  a rule that expires objects: it would delete finished guides' videos.

### Configuration

| Variable | Example | Notes |
| --- | --- | --- |
| `S3_ENDPOINT` | `https://<account>.r2.cloudflarestorage.com` | Must be reachable from **browsers** as well as the app: the host name is part of the signature. A Docker-only name such as `http://storage:9000` won't work |
| `S3_REGION` | `auto` | `auto` for R2, the bucket's region for AWS |
| `S3_BUCKET` | `video-2-image` | |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | | Server only |
| `MAX_CONCURRENT_GUIDES` | `1` | From part 1 |

Add them to `.env.example` and to the `app` service in `docker-compose.yml`.

### Storage client: `src/lib/storage.ts`

Bun has an S3 client built in, so there is no new dependency.

```ts
import { S3Client } from 'bun'

const UPLOAD_URL_SECONDS = 60 * 60

// Reads S3_ENDPOINT, S3_REGION, S3_BUCKET and the S3_* credentials
export const storage = new S3Client()

export const newKey = (kind: 'videos' | 'pdfs', ext: string) => `${kind}/${crypto.randomUUID()}${ext}`

/** A URL that lets its holder PUT this one object until it expires. */
export const uploadUrl = (key: string) => storage.presign(key, { method: 'PUT', expiresIn: UPLOAD_URL_SECONDS })

/** The object's size in bytes, or null if it doesn't exist. */
export async function objectSize(key: string): Promise<number | null> {
  return (await storage.exists(key)) ? (await storage.stat(key)).size : null
}
```

### Endpoints

Each step exists twice, as the other routes do: under `/api` with an API key,
and for the web UI with the session cookie. Both call the same functions.

| API | Web UI | Purpose |
| --- | --- | --- |
| `POST /api/guides/uploads` | `POST /guides/uploads` | Start an upload |
| `POST /api/guides/:id/complete` | `POST /guides/:id/complete` | Upload finished: check it and queue the guide |

**Start** takes JSON and returns `201`:

```json
{ "filename": "demo.mov", "size": 734003200, "interval": 2 }
```

```json
{
  "guide": { "id": "a1b2c3d4e5f6g7h", "status": "uploading" },
  "upload": { "method": "PUT", "url": "https://…", "expiresInSeconds": 3600 }
}
```

It rejects sizes of 0 or over `MAX_UPLOAD_MB` (`413`), applies the per-user
limit (`429`), and creates the guide with a `videoKey` and `videoSize`.

**Complete** finds the guide, checking its owner as usual, then:

1. Returns the guide unchanged if it is no longer `uploading`, so retries are safe.
2. Returns `409` if the object doesn't exist.
3. Deletes the object, marks the guide `failed` and returns `400` if the size
   isn't the declared `videoSize`.
4. Calls `enqueue(guide.id)` and returns `202`.

API clients then need three requests:

```bash
FILE=demo.mov
START=$(curl -fsS -H "Authorization: Bearer $V2I_API_KEY" -H 'Content-Type: application/json' \
  -d "{\"filename\":\"$FILE\",\"size\":$(wc -c < "$FILE" | tr -d ' '),\"interval\":2}" \
  "$V2I_BASE_URL/api/guides/uploads")
curl -fS -T "$FILE" "$(jq -r .upload.url <<< "$START")"
curl -fsS -X POST -H "Authorization: Bearer $V2I_API_KEY" \
  "$V2I_BASE_URL/api/guides/$(jq -r .guide.id <<< "$START")/complete"
```

**Keep `POST /api/guides` (multipart)** for existing clients and small files.
Lower its limit to 100 MB, write the video to the bucket, and queue it like any
other guide.

### Web form

The upload form needs JavaScript. `XMLHttpRequest` is used for the `PUT`
because it reports upload progress:

```js
async function upload(file, interval, onProgress) {
  const post = async (url, body) => {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
    })
    const data = await res.json()
    if (!res.ok) throw new Error(data.error ?? 'Upload failed')
    return data
  }
  const { guide, upload } = await post('/guides/uploads', { filename: file.name, size: file.size, interval })
  await new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open(upload.method, upload.url)
    xhr.upload.onprogress = (e) => onProgress(e.loaded / e.total)
    xhr.onload = () => (xhr.status < 300 ? resolve() : reject(new Error(`Storage returned ${xhr.status}`)))
    xhr.onerror = () => reject(new Error('The connection was lost. Try again.'))
    xhr.send(file)
  })
  await post(`/guides/${guide.id}/complete`, {})
  location.href = `/guides/${guide.id}`
}
```

> **The guides page reloads itself every 5 seconds while a guide is running**
> (the `refresh` meta tag), which would cancel an upload in progress. Replace it
> with a script that skips the reload while uploading, and warn on
> `beforeunload`.

### Other code that uses stored files

- **`serveGuideFile` and `openGuideFile`** (`src/lib/files.ts`): when the guide
  has a `videoKey` or `pdfKey`, fetch a short-lived presigned `GET` URL instead
  of the PocketBase URL. The app keeps streaming the response, so download
  URLs, `Range` requests and zips work as before.
- **Checks on `guide.video` and `guide.pdf`** in `routes/guides.ts`,
  `routes/web.tsx`, `views/pages.tsx` and `lib/zip.ts` must also accept the new
  keys. Otherwise links and PDFs disappear for new guides.
- **`deleteGuide`** must delete the objects too. Guides deleted in the
  PocketBase dashboard, or along with their user, leave theirs behind.
- **Abandoned uploads:** every hour, delete guides that have been `uploading`
  for over 24 hours, along with their objects.
- **Backups:** PocketBase's backups no longer include videos or PDFs. Turn on
  bucket versioning or replication if they matter.

### Security

- A presigned URL works for anyone who has it, until it expires. Don't log it.
- **The size limit isn't enforced by the URL.** Bun's `presign()` signs neither
  the size nor the content type, so a signed-in user could send a bigger file
  than they declared. `complete` catches that and deletes it.
- The URL stays valid after `complete`, so the file could be replaced. Check the
  size again in the worker, just before downloading.
- `filename` is only used for display and its extension. Clean it with the
  existing `safeName()`, and never use it in the key.

### Size limits

One `PUT` can be up to 5 GB on S3 and R2. Set `MAX_UPLOAD_MB` to 2048 to start
with. An interrupted upload has to start again; if that becomes a problem, add
multipart uploads, which resume part by part. Bun's client can't presign
individual parts, so that needs a package such as `@aws-sdk/client-s3`.

## Rollout

| Phase | Work | Result |
| --- | --- | --- |
| 1 | Queue, transcription after the PDF, PDF in chunks | Processing memory is bounded and restarts no longer lose guides. Videos are still uploaded through the app and stored in PocketBase |
| 2 | Bucket, `storage.ts`, new endpoints, web form, PDF in the bucket | Uploads up to 2 GB without using the app's memory |
| 3 | Lower the multipart limit to 100 MB; update the README and the getting-started, Coolify and Azure guides | Old path can't exhaust memory |
| 4 (if needed) | Multipart uploads | Uploads that resume |

In phase 1 the existing upload code creates guides as `uploading` with the video
attached, then calls `enqueue()`. Existing guides keep their files in PocketBase
and need no migration.

**Disk:** the app needs temporary space for one guide at a time (times
`MAX_CONCURRENT_GUIDES`): the video, its screenshots, the audio, and the PDF
twice while it is being joined.

## Test plan

- [ ] Upload five videos at once: one is `processing`, the rest `queued`, and they finish in order
- [ ] Stop the app mid-guide: it finishes after the restart with no duplicate screenshots
- [ ] Stop it twice on the same guide: the guide is `failed` and the next one starts
- [ ] Process a one-hour 1080p recording within the container's memory limit
- [ ] Start against an existing database: `uploading` is accepted and old guides still open
- [ ] Upload 2 GB from a browser while another guide is processing; the app's memory stays flat
- [ ] Call `complete` twice, before the upload, and with the wrong size
- [ ] Use another user's guide id with `complete`: `404`
- [ ] Delete a guide: its objects are gone from the bucket
- [ ] Download the video (with `Range`), PDF and zip for an old guide and a new one

## Decisions needed

1. **Which storage?** An S3-compatible bucket, or Azure Blob Storage with SAS
   URLs if videos must stay in Azure.
2. **How long to keep videos?** They are the largest files and aren't needed
   once a guide is finished, except for downloading the original.
