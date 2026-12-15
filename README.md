# video-2-image

Turn a screen recording into a process guide: the server takes a screenshot of
the video every few seconds and combines them into a single PDF.

This is a REST API version of the `video-2-image.sh` script, built with
[Hono](https://hono.dev) and running on [Bun](https://bun.sh). The API is
protected by API keys, and every request is logged to a SQLite database
(using Bun's built-in `bun:sqlite`).

## Requirements

- [Bun](https://bun.sh)
- `ffmpeg`, to extract the screenshots
- `magick` (ImageMagick 7), to build the PDF

```sh
brew install ffmpeg imagemagick        # macOS
sudo apt install ffmpeg imagemagick    # Debian / Ubuntu
```

## Getting started

```sh
bun install
bun run dev
```

The server starts on http://localhost:3000 with hot reload. `GET /` lists the
endpoints, and `GET /health` tells you whether `ffmpeg` and `magick` were found.

Every `/api/*` endpoint needs an API key, so create one before calling them:

```sh
bun run api-key create my-laptop
```

See [Authentication](#authentication) for the details.

### Configuration

| Variable | Default | Description |
| --- | --- | --- |
| `DATA_DIR` | `./data` | Where uploads, screenshots, PDFs and the database are stored |
| `DB_PATH` | `$DATA_DIR/app.db` | The SQLite database (API keys and the request log) |

## Deployment

The project ships with a `Dockerfile`, so it runs anywhere Docker does. The
steps below cover [Coolify](https://coolify.io); plain Docker is at the end.

### What the image contains

- Alpine Linux with Bun, `ffmpeg` and ImageMagick 7 (with its PDF writer)
- Production dependencies only; runs as the non-root `bun` user
- Listens on port `3000`
- Stores everything in `/app/data` (declared as a volume)
- A `HEALTHCHECK` that calls `GET /health` every 30 seconds

### Before you start

- A running Coolify instance with a server attached
- This project in a Git repository Coolify can reach (GitHub, GitLab, Gitea,
  or any public repo). Commit `Dockerfile`, `.dockerignore`, `package.json`,
  `bun.lock`, `tsconfig.json`, `src/` and `scripts/`.
- A domain or subdomain pointing at the Coolify server, if you want HTTPS

### Deploy to Coolify

Menu names below are from Coolify v4 and may differ slightly between versions.

1. **Create the resource.** In your project, choose **+ New → Application**
   and select your Git source (a public repository, or a private one through
   a GitHub App or deploy key). Pick the repository and branch.
2. **Choose the build pack.** Set **Build Pack** to **Dockerfile**. Leave
   **Base Directory** as `/` and **Dockerfile Location** as `/Dockerfile`.
3. **Set the port.** Set **Ports Exposes** to `3000`.
4. **Add a domain.** Under **Domains**, enter for example
   `https://video2image.example.com`. Coolify's proxy routes it to port 3000
   and issues a Let's Encrypt certificate.
5. **Add persistent storage.** In **Persistent Storage**, add a volume:
   - Name: `video2image-data` (any name)
   - Destination path: `/app/data`

   **Don't skip this.** Without it, every guide is deleted on each redeploy.
6. **Environment variables** (optional). The defaults work, so you only need
   these to change something:

   | Variable | Default in image | Description |
   | --- | --- | --- |
   | `PORT` | `3000` | Port the server listens on. If you change it, change **Ports Exposes** to match |
   | `DATA_DIR` | `/app/data` | Storage folder. Keep it on the persistent volume |
   | `DB_PATH` | `/app/data/app.db` | SQLite database. Keep it on the persistent volume, or your API keys are lost on redeploy |

7. **Health check** (optional). Coolify uses the image's own `HEALTHCHECK`. To
   set one in Coolify instead, use path `/health` and port `3000`.
8. **Deploy.** Click **Deploy** and watch the build log. The first build takes
   a minute or two while it installs `ffmpeg` and ImageMagick.
9. **Create an API key.** Open the application's **Terminal** in Coolify and
   run:

   ```sh
   bun run api-key create <name>
   ```

   Copy the key it prints; it can't be shown again. The key is stored in the
   database on the volume, so it survives redeploys.

### Check the deployment

```sh
# Should return {"ok":true,"missing":[]}
curl https://video2image.example.com/health

# Upload a short recording and wait for the result
curl -H "Authorization: Bearer $API_KEY" \
  -F video=@recording.mov "https://video2image.example.com/api/guides?wait=true"
```

Then download the PDF from the `links.pdf` URL in the response (with the same
`Authorization` header).

### Updating

Push to the deployed branch and click **Redeploy**, or turn on automatic
deployments (a webhook or the GitHub App) to deploy on every push. Guides are
kept across redeploys as long as the volume from step 5 is attached. A guide
that is still processing when the container restarts is marked `failed`;
upload it again.

### Backups

Everything (uploads, screenshots, PDFs, job metadata, and the SQLite database
with API keys and the request log) is in the `/app/data` volume. Back up that
volume, or set up Coolify's volume backups. The database runs in WAL mode, so
copy `app.db` together with `app.db-wal` and `app.db-shm`, or take a
consistent copy with `sqlite3 /app/data/app.db ".backup backup.db"`.
To free space, delete old guides with `DELETE /api/guides/:id`. The request
log grows with every request; see [Request log](#request-log) for how to trim it.

### Security

Every `/api/*` endpoint requires an API key (see
[Authentication](#authentication)). `GET /` and `GET /health` stay public so
health checks keep working.

- Always use HTTPS (step 4), since the key is sent with every request.
- Give each client its own key, so you can revoke one without affecting the
  others and see who made each request in the request log.
- All keys have full access: any valid key can list, download and delete
  every guide.

### Troubleshooting

| Problem | Likely cause and fix |
| --- | --- |
| `401` with `Missing API key` or `Invalid or revoked API key` | Send `Authorization: Bearer <key>` or `X-API-Key: <key>`. Check the key with `bun run api-key list` (it shows the first characters and whether it's revoked). If keys vanished after a redeploy, the database isn't on the volume |
| `/health` returns `503` with `missing` tools | The image wasn't built from this `Dockerfile`. Check that **Build Pack** is **Dockerfile**, not Nixpacks |
| Uploads fail with `413` or the connection drops | The file is over Bun's 128 MB limit, or over a limit set on the proxy. Use a shorter recording, or compress it first (for example `ffmpeg -i in.mov -vcodec libx264 -crf 28 out.mp4`) |
| Guide fails with `EACCES` / permission denied | The volume is a host bind mount owned by root. Use a Docker volume (as in step 5), or give the folder to uid `1000` (`chown -R 1000:1000 <host path>`) |
| Guides disappear after a redeploy | No persistent storage is mounted at `/app/data` (step 5) |
| `502 Bad Gateway` | **Ports Exposes** doesn't match `PORT`, or the container is still starting. Check the application logs |
| Guide status is `failed` | Look at `error.message` and `error.details` in `GET /api/guides/:id`. Usually the upload isn't a valid video |

### Plain Docker

```sh
docker build -t video-2-image .
docker run -d --name video-2-image \
  -p 3000:3000 \
  -v video2image-data:/app/data \
  --restart unless-stopped \
  video-2-image
```

Then open http://localhost:3000/health, and create an API key:

```sh
docker exec -it video-2-image bun run api-key create <name>
```

## How it works

Each upload becomes a **guide** (a job) that goes through the same three steps
as the shell script:

1. **Store the upload.** The video is saved in a new folder, `DATA_DIR/<id>/`.
2. **Extract screenshots.** `ffmpeg` saves one PNG every `interval` seconds
   (`-vf fps=1/<interval>`) as `frames/frame_0001.png`, `frame_0002.png`, ...
3. **Build the PDF.** `magick` combines the screenshots, in order, into
   `<video name>.pdf`.

The job's status moves from `queued` to `processing`, then to `completed` or
`failed`. If a step fails, the job keeps the error message and the tool's
error output so you can see what went wrong (for example, an invalid video).

By default `POST /api/guides` returns `202 Accepted` right away and the work
continues in the background; poll `GET /api/guides/:id` until it is finished.
Add `?wait=true` to make the request wait and return the finished job instead.

### Storage

```
data/
  app.db              SQLite database: API keys and the request log
  <id>/
    job.json          job metadata (status, frame count, errors, timestamps)
    input.mp4         the uploaded video
    frames/           frame_0001.png, frame_0002.png, ...
    My Recording.pdf  the process guide
```

Jobs are kept in memory and also written to `job.json`, so the list survives a
server restart. A job that was still running when the server stopped is
marked `failed` on the next start.

### Authentication

Every `/api/*` request must carry an API key, in either header:

```
Authorization: Bearer v2i_...
X-API-Key: v2i_...
```

Without a valid key the API returns `401`. `GET /` and `GET /health` don't
need a key.

Manage keys from the command line (in Docker, prefix with
`docker exec -it <container>`):

```sh
bun run api-key create <name>   # prints a new key once; it can't be shown again
bun run api-key list            # id, name, first characters, created, last used, status
bun run api-key revoke <id>     # the key stops working immediately
```

Keys start with `v2i_`. The database stores only a SHA-256 hash of each key
and its first few characters (so you can tell keys apart), never the key
itself. A lost key can't be recovered: revoke it and create a new one.

### Request log

Every request, including rejected ones, is written to the `requests` table in
the SQLite database:

| Column | Description |
| --- | --- |
| `created_at` | When the request arrived (UTC, ISO 8601) |
| `method`, `path`, `query` | What was requested |
| `status` | The response status |
| `duration_ms` | How long the server took to respond |
| `api_key_id` | The key used (`NULL` if there was no valid key); joins to `api_keys.id` |
| `ip` | The client IP, from `X-Forwarded-For` if a proxy set it |
| `user_agent` | The client's `User-Agent` header |

Query it with the `sqlite3` CLI, for example:

```sh
# Requests per key in the last day
sqlite3 data/app.db "
  SELECT k.name, count(*) AS requests
  FROM requests r LEFT JOIN api_keys k ON k.id = r.api_key_id
  WHERE r.created_at >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-1 day')
  GROUP BY k.name ORDER BY requests DESC"

# Recent failed authentication attempts
sqlite3 data/app.db "SELECT created_at, ip, path FROM requests WHERE status = 401 ORDER BY id DESC LIMIT 20"

# Trim entries older than 90 days
sqlite3 data/app.db "DELETE FROM requests WHERE created_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-90 days')"
```

The log is never trimmed automatically. If writing a log entry fails, the
error is printed and the request still completes.

### Differences from the shell script

- The video is uploaded instead of read from a local path, so the output is
  stored in `DATA_DIR` rather than next to the video.
- The screenshot interval can be set per upload (the script always uses 2
  seconds).

## API

All `/api/*` endpoints require an API key (see
[Authentication](#authentication)); without one they return `401`.

| Method | Path | Description |
| --- | --- | --- |
| GET | `/` | Lists the endpoints (no key needed) |
| GET | `/health` | Checks that `ffmpeg` and `magick` are installed (`503` if not) |
| POST | `/api/guides` | Upload a video and start a guide (see below) |
| GET | `/api/guides` | List guides, newest first |
| GET | `/api/guides/:id` | A guide's status and links |
| GET | `/api/guides/:id/pdf` | Download the PDF (`?download=false` to view it in the browser) |
| GET | `/api/guides/:id/frames` | List the screenshots with their timestamps |
| GET | `/api/guides/:id/frames/:index` | One screenshot as a PNG (numbered from 1) |
| DELETE | `/api/guides/:id` | Delete a guide and all its files |

### `POST /api/guides`

Send `multipart/form-data` with:

| Field | Required | Description |
| --- | --- | --- |
| `video` | yes | The screen recording |
| `interval` | no | Seconds between screenshots, default `2` (max `3600`) |

Query parameter `wait=true` waits for the guide to finish.

| Status | Meaning |
| --- | --- |
| `202` | Accepted; processing in the background |
| `201` | Finished (with `?wait=true`) |
| `422` | Processing failed (with `?wait=true`); see `error` |
| `400` | Missing or invalid fields |
| `401` | Missing, invalid or revoked API key |
| `503` | `ffmpeg` or `magick` is not installed |

Example response:

```json
{
  "id": "ec49f8a8-90be-427e-9762-ef605f28b738",
  "status": "completed",
  "videoName": "My Recording",
  "intervalSeconds": 2,
  "frameCount": 4,
  "pdfFile": "My Recording.pdf",
  "error": null,
  "links": {
    "self": "/api/guides/ec49f8a8-90be-427e-9762-ef605f28b738",
    "frames": "/api/guides/ec49f8a8-90be-427e-9762-ef605f28b738/frames",
    "pdf": "/api/guides/ec49f8a8-90be-427e-9762-ef605f28b738/pdf"
  }
}
```

Errors come back as JSON: `{ "error": "..." }`, or for invalid input
`{ "error": "Validation failed", "issues": [...] }`.

### Examples

```sh
export API_KEY=v2i_...   # from: bun run api-key create <name>

# Upload and wait for the result
curl -H "Authorization: Bearer $API_KEY" \
  -F video=@recording.mov "http://localhost:3000/api/guides?wait=true"

# Upload with a screenshot every 5 seconds, in the background
curl -H "X-API-Key: $API_KEY" \
  -F video=@recording.mov -F interval=5 http://localhost:3000/api/guides

# Check progress, then download the PDF
curl -H "X-API-Key: $API_KEY" http://localhost:3000/api/guides/<id>
curl -H "X-API-Key: $API_KEY" -OJ http://localhost:3000/api/guides/<id>/pdf

# Clean up
curl -H "X-API-Key: $API_KEY" -X DELETE http://localhost:3000/api/guides/<id>
```

## Project layout

```
src/
  index.ts           Hono app: /, /health, error handling, mounts the routes
  middleware.ts      API key check and request logging
  routes/guides.ts   /api/guides endpoints and input validation (zod)
  lib/db.ts          SQLite (bun:sqlite): api_keys and requests tables
  lib/jobs.ts        Job store: folders, job.json, the processing steps
  lib/media.ts       Runs ffmpeg and magick; checks they are installed
scripts/
  api-key.ts         CLI to create, list and revoke API keys
video-2-image.sh     The original shell script
Dockerfile           Production image (Bun + ffmpeg + ImageMagick)
.dockerignore        Keeps node_modules, data and local files out of the image
```

## Limits

- Bun rejects request bodies over 128 MB by default, so larger recordings
  can't be uploaded yet.
- Jobs run as soon as they are uploaded, with no queue or limit on how many
  run at once.
- A guide can't be deleted while it is still processing (`409`).
- API keys have no scopes or expiry; every key can do everything.
- The Hono CLI (`hono request`, `hono batch`) can't run this app: it runs apps
  under Node, which has no `bun:sqlite`.
