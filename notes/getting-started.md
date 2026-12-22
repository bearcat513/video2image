# Getting started with the API

This guide walks you through turning a screen recording into a PDF process
guide with the video-2-image API: get a key, upload a video, wait for it to
finish, and download the result.

For the full endpoint reference, deployment and configuration, see the
[README](../README.md).

## 1. Get the base URL and an API key

The examples below use a local server at `http://localhost:3000`. Replace it
with your deployment's URL (for example `https://video2image.example.com`).

Every `/api/*` endpoint needs an API key. Sign in to the web UI (open the base
URL in a browser), go to **API keys**, enter a name and click **Create key**.
Your account is created by whoever runs the server.

The key starts with `v2i_` and is shown only once, so save it. It gives access
to your own guides only. Then set up
your shell:

```sh
export V2I_BASE_URL=http://localhost:3000
export V2I_KEY=v2i_...
```

Send the key with every request, in either header:

```
Authorization: Bearer v2i_...
X-API-Key: v2i_...
```

## 2. Check the server is ready

`/health` doesn't need a key. It tells you whether `ffmpeg` and ImageMagick
are installed on the server, whether it can reach its PocketBase database, and
whether it can transcribe:

```sh
curl $V2I_BASE_URL/health
# {"ok":true,"missing":[],"pocketbase":true,"qpdf":true,"transcription":{"available":true,"problem":null}}
```

If `ok` is `false`, the server can't build guides. If only
`transcription.available` is `false`, guides still work but come without a
transcript; `transcription.problem` says why.

## 3. Upload a recording

Send the video as `multipart/form-data` in the `video` field. The optional
`interval` field sets how many seconds apart the screenshots are (default
`2`, maximum `3600`). A guide can have at most 2,000 screenshots (the server's
`MAX_FRAMES`). If a recording would make more, the upload is rejected with
`400`, and the message says the smallest interval that works.

Screen recordings mostly show a still screen. Add `mode=changes` to leave out
the screenshots where nothing changed since the last one; the default,
`mode=interval`, keeps them all.

Uploads wait in a queue and are processed one at a time, in the order they
arrive.

The quickest way is `?wait=true`, which holds the request open until the
guide is finished:

```sh
curl -H "Authorization: Bearer $V2I_KEY" \
  -F video=@recording.mov \
  -F interval=5 \
  "$V2I_BASE_URL/api/guides?wait=true"
```

```json
{
  "id": "k3x9q2m7v1p8w4z",
  "status": "completed",
  "videoName": "recording",
  "intervalSeconds": 5,
  "mode": "interval",
  "durationSeconds": 61.4,
  "width": 1920,
  "height": 1080,
  "frameCount": 12,
  "sizeBytes": 18734120,
  "queuePosition": null,
  "progress": null,
  "error": null,
  "transcript": {
    "status": "completed",
    "error": null,
    "text": "First, open the settings page. Next, click Export."
  },
  "webhook": { "url": null, "status": null, "error": null },
  "createdAt": "2026-12-15 10:00:00.000Z",
  "updatedAt": "2026-12-15 10:00:04.000Z",
  "links": {
    "self": "/api/guides/k3x9q2m7v1p8w4z",
    "events": "/api/guides/k3x9q2m7v1p8w4z/events",
    "frames": "/api/guides/k3x9q2m7v1p8w4z/frames",
    "video": "/api/guides/k3x9q2m7v1p8w4z/video",
    "pdf": "/api/guides/k3x9q2m7v1p8w4z/pdf",
    "zip": "/api/guides/k3x9q2m7v1p8w4z/zip",
    "transcript": "/api/guides/k3x9q2m7v1p8w4z/transcript"
  }
}
```

Every upload is also transcribed. `transcript.status` is `completed`,
`no_audio` (the video has no sound) or `failed` (see `transcript.error`). A
failed transcription doesn't fail the guide.

With `?wait=true` the response is `201` when the guide is done, or `422` if
processing failed (see `error`).

### Long recordings: upload in the background

Without `?wait=true`, the API returns `202 Accepted` straight away with the
guide in `queued` status, and processing carries on in the background. A guide
moves through `queued` → `processing` → `completed` or `failed`. There are three
ways to find out when it's done.

**Follow it live.** `links.events` is a stream of
[server-sent events](https://developer.mozilla.org/docs/Web/API/Server-sent_events):
an `update` event with the guide as JSON whenever its queue position, progress
or status changes. The stream ends once the guide is finished:

```sh
ID=$(curl -s -H "Authorization: Bearer $V2I_KEY" \
  -F video=@recording.mov "$V2I_BASE_URL/api/guides" | jq -r .id)

curl -sN -H "Authorization: Bearer $V2I_KEY" "$V2I_BASE_URL/api/guides/$ID/events" \
  | sed -n 's/^data: //p' | jq -c '{status, queuePosition, progress}'
# {"status":"queued","queuePosition":2,"progress":null}
# {"status":"processing","queuePosition":null,"progress":{"step":"Extracting screenshots","done":40,"total":120}}
# {"status":"processing","queuePosition":null,"progress":{"step":"Building the PDF","done":60,"total":120}}
# {"status":"completed","queuePosition":null,"progress":null}
```

**Poll it.** `GET /api/guides/:id` has the same `status`, `queuePosition` and
`progress`:

```sh
while true; do
  STATUS=$(curl -s -H "Authorization: Bearer $V2I_KEY" \
    "$V2I_BASE_URL/api/guides/$ID" | jq -r .status)
  echo "$STATUS"
  [ "$STATUS" = completed ] || [ "$STATUS" = failed ] && break
  sleep 2
done
```

**Get a webhook.** See [Webhooks](#webhooks) below.

### Retrying a failed guide

The uploaded video is kept when a guide fails, so you can run it again without
uploading it:

```sh
curl -H "Authorization: Bearer $V2I_KEY" -X POST "$V2I_BASE_URL/api/guides/$ID/retry"
```

It returns `202` with the guide queued again; the results of the failed
attempt are deleted. Only `failed` guides can be retried (`409` otherwise).

## 4. Download the results

The simplest option is one zip with the PDF, every screenshot and the
transcript:

```sh
curl -H "Authorization: Bearer $V2I_KEY" -OJ "$V2I_BASE_URL/api/guides/$ID/zip"
```

```
recording/
  recording.pdf
  screenshots/screenshot-001.png, screenshot-002.png, ...
  transcript.txt, transcript.srt, transcript.vtt
```

Or download just the transcript, as plain text (`txt`, the default),
subtitles (`srt`, `vtt`), or timed segments (`json`):

```sh
curl -H "Authorization: Bearer $V2I_KEY" -OJ "$V2I_BASE_URL/api/guides/$ID/transcript?format=srt"
```

Or just the PDF, from `links.pdf`:

```sh
curl -H "Authorization: Bearer $V2I_KEY" -OJ "$V2I_BASE_URL/api/guides/$ID/pdf"
```

`-OJ` saves it under the name the server sends (`<video name>.pdf`). Add
`?download=false` to get it with `Content-Disposition: inline`, so a browser
shows it instead of saving it. Asking for the PDF before the guide is done
returns `409`, and so does asking for the zip.

## 5. Get individual screenshots (optional)

List the screenshots, each with its position in the video and what was said
between it and the next screenshot:

```sh
curl -H "Authorization: Bearer $V2I_KEY" "$V2I_BASE_URL/api/guides/$ID/frames"
```

```json
{
  "id": "k3x9q2m7v1p8w4z",
  "status": "completed",
  "frames": [
    { "index": 1, "name": "frame_0001_a8c2kd91mz.png", "timestampSeconds": 0, "transcript": "First, open the settings page.", "url": "/api/guides/k3x9q2m7v1p8w4z/frames/1" },
    { "index": 2, "name": "frame_0002_q7v1pls0dx.png", "timestampSeconds": 5, "transcript": "Next, click Export.", "url": "/api/guides/k3x9q2m7v1p8w4z/frames/2" }
  ]
}
```

Download one as a PNG (numbered from 1), or add `?thumb=true` for a
480-pixel-wide thumbnail:

```sh
curl -H "Authorization: Bearer $V2I_KEY" -o step-1.png "$V2I_BASE_URL/api/guides/$ID/frames/1"
```

The original upload is at `GET /api/guides/:id/video`.

## 6. Clean up

List your guides, newest first, and delete the ones you no longer need.
Deleting removes the video, screenshots, PDF and transcript from the server. The web UI
lists the same guides, and can delete them too:

```sh
curl -H "Authorization: Bearer $V2I_KEY" "$V2I_BASE_URL/api/guides"
curl -H "Authorization: Bearer $V2I_KEY" -X DELETE "$V2I_BASE_URL/api/guides/$ID"
```

A guide that is still `queued` or `processing` can't be deleted (`409`).

## 7. Share a guide (optional)

A share link lets anyone view a completed guide without an account: the
screenshots, the transcript, and the PDF and zip downloads, but not the
original video. Links expire after `expiresInDays`: `1`, `7` (the default),
`30`, `90`, or `0` for never.

```sh
curl -H "Authorization: Bearer $V2I_KEY" -H "Content-Type: application/json" \
  -d '{"expiresInDays": 30}' "$V2I_BASE_URL/api/guides/$ID/share-links"
# {"id":"q9w8e7r6t5y4u3i","url":"https://video2image.example.com/s/k3J9…","expiresAt":"2027-01-17 10:00:00.000Z",…}

curl -H "Authorization: Bearer $V2I_KEY" "$V2I_BASE_URL/api/guides/$ID/share-links"   # list
curl -H "Authorization: Bearer $V2I_KEY" -X DELETE \
  "$V2I_BASE_URL/api/guides/$ID/share-links/q9w8e7r6t5y4u3i"                         # revoke
```

The guide page in the web UI can create and revoke links too.

## Webhooks

Instead of polling, the server can POST the guide to your URL when it's
completed or fails. Set a default URL on the **Webhooks** page, or send a
`callbackUrl` with an upload to use one for that guide only:

```sh
curl -H "Authorization: Bearer $V2I_KEY" -F video=@recording.mov \
  -F callbackUrl=https://example.com/hooks/video-2-image "$V2I_BASE_URL/api/guides"
```

The request body is JSON:

```json
{
  "id": "3f6c1d0e-…",
  "event": "guide.completed",
  "createdAt": "2026-12-15T10:00:05.000Z",
  "guide": { "id": "k3x9q2m7v1p8w4z", "status": "completed", "links": { "pdf": "https://…/api/guides/k3x9q2m7v1p8w4z/pdf", … }, … }
}
```

`event` is `guide.completed` or `guide.failed`; the **Send a test event**
button sends `ping`. Answer with any `2xx` status. Otherwise the server tries
again after 10 seconds, 1 minute and 5 minutes, with the same `X-Webhook-Id`, so
you can ignore a delivery you've already handled. The guide's `webhook.status`
says how delivery went.

**Check the signature** before trusting a request. The Webhooks page shows
your secret. `X-Webhook-Signature` is `sha256=` followed by the hex
HMAC-SHA256 of `<X-Webhook-Timestamp>.<raw body>`:

```ts
import { createHmac, timingSafeEqual } from 'node:crypto'

function verify(rawBody: string, timestamp: string, signature: string, secret: string): boolean {
  const expected = 'sha256=' + createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex')
  const fresh = Math.abs(Date.now() / 1000 - Number(timestamp)) < 300 // refuse replays older than 5 minutes
  return fresh && signature.length === expected.length && timingSafeEqual(Buffer.from(signature), Buffer.from(expected))
}
```

Webhooks can only go to public addresses, not to `localhost` or private
networks, unless whoever runs the server allows it.

## Using the API from code

The same flow in TypeScript, using `fetch` (works in Bun, Node 18+ and
browsers):

```ts
const V2I_BASE_URL = 'http://localhost:3000'
const headers = { Authorization: `Bearer ${process.env.V2I_KEY}` }

async function videoToPdf(video: File | Blob, interval = 2): Promise<Blob> {
  const form = new FormData()
  form.append('video', video)
  form.append('interval', String(interval))

  // Upload in the background
  const res = await fetch(`${V2I_BASE_URL}/api/guides`, { method: 'POST', headers, body: form })
  if (!res.ok) throw new Error((await res.json()).error)
  let guide = await res.json()

  // Poll until finished
  while (guide.status === 'queued' || guide.status === 'processing') {
    await new Promise((r) => setTimeout(r, 2000))
    guide = await (await fetch(`${V2I_BASE_URL}${guide.links.self}`, { headers })).json()
  }
  if (guide.status === 'failed') throw new Error(guide.error.message)

  // Download the PDF
  const pdf = await fetch(`${V2I_BASE_URL}${guide.links.pdf}`, { headers })
  return pdf.blob()
}

// Example (Bun)
const pdf = await videoToPdf(Bun.file('recording.mov'), 5)
await Bun.write('recording.pdf', pdf)
```

## Errors

Errors come back as JSON with an HTTP status:

```json
{ "error": "Invalid, expired or revoked API key" }
```

Invalid input (for example a missing `video` field or a negative `interval`)
returns `400` with the details:

```json
{ "error": "Validation failed", "issues": [ ... ] }
```

| Status | What it means | What to do |
| --- | --- | --- |
| `400` | Missing or invalid field, an empty file, a file that isn't a video, or a recording that would make too many screenshots | Read `error`: it says which, and for too many screenshots, the smallest interval that works |
| `401` | Missing, invalid, expired or revoked API key | Check the header and the key |
| `403` | The API key is read-only | Use a key with full access |
| `404` | No guide (or screenshot) with that id, it belongs to another user, or the guide has no transcript | Check the id; the guide may have been deleted. For transcripts, check `transcript.status` |
| `409` | PDF, zip or share link requested before the guide finished; deleting a guide that is still processing; or retrying one that hasn't failed | Wait for `completed` or `failed` |
| `413` / dropped connection | The upload is over the 512 MB limit, or over your storage quota | Use a shorter recording, compress it, or delete old guides |
| `429` | Too many uploads and retries in the last hour (30 by default) | Wait the number of seconds in the `Retry-After` header |
| `422` | Processing failed (with `?wait=true`) | Read `error.message` and `error.details`; usually not a valid video |
| `502` | The server's file storage rejected the upload | Not a problem with your video; contact whoever runs the server |
| `503` | `ffmpeg` or ImageMagick is missing on the server, or it can't reach its database | Check `/health`; contact whoever runs the server |

When a guide's `status` is `failed`, `error.message` says what went wrong and
`error.details` carries the tool's own output. Fix what it says, or
[retry it](#retrying-a-failed-guide) if the problem was temporary. A guide
that was processing when the server restarted goes back in the queue on its
own.

## Tips

- **Choosing an interval.** `2` seconds suits fast click-through demos. For
  slower walkthroughs, `5` to `10` keeps the PDF shorter, and so does
  `mode=changes`. Each screenshot is a full PDF page, with what was said under it.
- **Keep uploads small.** Uploads are limited to 512 MB. To shrink a recording
  first: `ffmpeg -i in.mov -vcodec libx264 -crf 28 out.mp4`.
- **Use HTTPS** in production, since the key is sent with every request.
- **Give a key only what it needs.** A read-only key can list and download
  guides but not upload, change or delete them, and a key can expire.
- **One key per client**, so you can revoke one (on the **API keys** page)
  without affecting the others.
