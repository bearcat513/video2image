# Getting started with the API

This guide walks you through turning a screen recording into a PDF process
guide with the video-2-image API: get a key, upload a video, wait for it to
finish, and download the result.

For the full endpoint reference, deployment and configuration, see the
[README](README.md).

## 1. Get the base URL and an API key

The examples below use a local server at `http://localhost:3000`. Replace it
with your deployment's URL (for example `https://video2image.example.com`).

Every `/api/*` endpoint needs an API key. Whoever runs the server creates one
with:

```sh
bun run api-key create my-laptop
# in Docker: docker exec -it <container> bun run api-key create my-laptop
```

The key starts with `v2i_` and is shown only once, so save it. Then set up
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
are installed on the server:

```sh
curl $V2I_BASE_URL/health
# {"ok":true,"missing":[]}
```

If `ok` is `false`, the server can't build guides and uploads return `503`.

## 3. Upload a recording

Send the video as `multipart/form-data` in the `video` field. The optional
`interval` field sets how many seconds apart the screenshots are (default
`2`, maximum `3600`).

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
  "id": "ec49f8a8-90be-427e-9762-ef605f28b738",
  "status": "completed",
  "videoName": "recording",
  "intervalSeconds": 5,
  "frameCount": 12,
  "pdfFile": "recording.pdf",
  "error": null,
  "createdAt": "2026-12-15T10:00:00.000Z",
  "updatedAt": "2026-12-15T10:00:04.000Z",
  "links": {
    "self": "/api/guides/ec49f8a8-90be-427e-9762-ef605f28b738",
    "frames": "/api/guides/ec49f8a8-90be-427e-9762-ef605f28b738/frames",
    "pdf": "/api/guides/ec49f8a8-90be-427e-9762-ef605f28b738/pdf"
  }
}
```

With `?wait=true` the response is `201` when the guide is done, or `422` if
processing failed (see `error`).

### Long recordings: upload in the background

Without `?wait=true`, the API returns `202 Accepted` straight away with the
guide in `queued` status, and processing carries on in the background. Poll
the guide until its `status` is `completed` or `failed`:

```sh
ID=$(curl -s -H "Authorization: Bearer $V2I_KEY" \
  -F video=@recording.mov "$V2I_BASE_URL/api/guides" | jq -r .id)

while true; do
  STATUS=$(curl -s -H "Authorization: Bearer $V2I_KEY" \
    "$V2I_BASE_URL/api/guides/$ID" | jq -r .status)
  echo "$STATUS"
  [ "$STATUS" = completed ] || [ "$STATUS" = failed ] && break
  sleep 2
done
```

A guide moves through `queued` → `processing` → `completed` or `failed`.

## 4. Download the PDF

Once the guide is `completed`, download the PDF from `links.pdf`:

```sh
curl -H "Authorization: Bearer $V2I_KEY" -OJ "$V2I_BASE_URL/api/guides/$ID/pdf"
```

`-OJ` saves it under the name the server sends (`<video name>.pdf`). Add
`?download=false` to get it with `Content-Disposition: inline`, so a browser
shows it instead of saving it. Asking for the PDF before the guide is done
returns `409`.

## 5. Get individual screenshots (optional)

List the screenshots, each with its position in the video:

```sh
curl -H "Authorization: Bearer $V2I_KEY" "$V2I_BASE_URL/api/guides/$ID/frames"
```

```json
{
  "id": "ec49f8a8-90be-427e-9762-ef605f28b738",
  "status": "completed",
  "frames": [
    { "index": 1, "name": "frame_0001.png", "timestampSeconds": 0, "url": "/api/guides/ec49f8a8-.../frames/1" },
    { "index": 2, "name": "frame_0002.png", "timestampSeconds": 5, "url": "/api/guides/ec49f8a8-.../frames/2" }
  ]
}
```

Download one as a PNG (numbered from 1):

```sh
curl -H "Authorization: Bearer $V2I_KEY" -o step-1.png "$V2I_BASE_URL/api/guides/$ID/frames/1"
```

## 6. Clean up

List all guides, newest first, and delete the ones you no longer need. Deleting
removes the video, screenshots and PDF from the server:

```sh
curl -H "Authorization: Bearer $V2I_KEY" "$V2I_BASE_URL/api/guides"
curl -H "Authorization: Bearer $V2I_KEY" -X DELETE "$V2I_BASE_URL/api/guides/$ID"
```

A guide that is still `queued` or `processing` can't be deleted (`409`).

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
{ "error": "Invalid or revoked API key" }
```

Invalid input (for example a missing `video` field or a negative `interval`)
returns `400` with the details:

```json
{ "error": "Validation failed", "issues": [ ... ] }
```

| Status | What it means | What to do |
| --- | --- | --- |
| `400` | Missing or invalid field, or an empty video | Check the `video` and `interval` fields |
| `401` | Missing, invalid or revoked API key | Check the header and the key |
| `404` | No guide (or screenshot) with that id | Check the id; the guide may have been deleted |
| `409` | PDF requested before the guide finished, or deleting a guide that is still processing | Wait for `completed` or `failed` |
| `413` / dropped connection | The upload is over the 128 MB limit | Use a shorter recording, or compress it |
| `422` | Processing failed (with `?wait=true`) | Read `error.message` and `error.details`; usually not a valid video |
| `503` | `ffmpeg` or ImageMagick is missing on the server | Check `/health`; contact whoever runs the server |

When a guide's `status` is `failed`, `error.message` says what went wrong and
`error.details` carries the tool's own output. A guide that was processing
when the server restarted is also marked `failed`; upload it again.

## Tips

- **Choosing an interval.** `2` seconds suits fast click-through demos. For
  slower walkthroughs, `5` to `10` keeps the PDF shorter. Each screenshot is a
  full PDF page.
- **Keep uploads small.** Uploads are limited to 128 MB. To shrink a recording
  first: `ffmpeg -i in.mov -vcodec libx264 -crf 28 out.mp4`.
- **Use HTTPS** in production, since the key is sent with every request.
- **One key per client**, so you can revoke one without affecting the others.
