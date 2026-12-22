# video-2-image

Turn a screen recording into a process guide: the server takes a screenshot of
the video every few seconds, leaves out the repeats if you want, transcribes the
narration with [whisper.cpp](https://github.com/ggml-org/whisper.cpp), and
combines it all into a single PDF with what was said under each screenshot.
Each guide can be downloaded as one zip.

Built with [Hono](https://hono.dev) on [Bun](https://bun.sh), with
[PocketBase](https://pocketbase.io) for the database, user accounts and file
storage. It has two interfaces:

- **A web UI** (server-rendered with `hono/jsx`). Users sign in, upload
  recordings, follow their progress, view and download guides, add details
  and related files, share guides with public read-only links, set up webhooks,
  manage their own API keys, and change their name and password.
- **A REST API** under `/api`, protected by per-user API keys, with interactive
  docs at `/docs`.

Uploads are streamed to disk, wait in a queue and are processed one at a time,
so memory use doesn't depend on how many people upload at once, or how much.

## Requirements

- [Bun](https://bun.sh)
- `ffmpeg`, to extract the screenshots
- `magick` (ImageMagick 7), to build the PDF
- `qpdf`, to join the PDF's parts. Optional: without it, each PDF is built in
  one ImageMagick call, which needs much more memory for long recordings
- `whisper-cli` ([whisper.cpp](https://github.com/ggml-org/whisper.cpp)) and a
  speech model, to transcribe the audio. Optional: without them, guides are
  made without a transcript
- A [PocketBase](https://pocketbase.io/docs/) server (v0.23 or later)

```sh
brew install ffmpeg imagemagick qpdf whisper-cpp   # macOS
sudo apt install ffmpeg imagemagick qpdf           # Debian / Ubuntu (build whisper.cpp from source)
bun run whisper-model                         # downloads models/ggml-base.en.bin (142 MB)
```

The Docker image includes all of these and builds `whisper-cli` with the
model, so none of this is needed with Docker Compose.

## Getting started

### With Docker Compose

`docker-compose.yml` runs two services:

| Service | What it is | URL |
| --- | --- | --- |
| `pocketbase` | PocketBase, built from the official release (`pocketbase/Dockerfile`). Its data is in the `pb_data` volume | http://localhost:8090/_/ |
| `app` | The Hono web UI and REST API, built from `Dockerfile`, with `ffmpeg` and ImageMagick | http://localhost:3000 |

1. **Configure.** Copy `.env.example` to `.env` and set
   `PB_SUPERUSER_EMAIL` and `PB_SUPERUSER_PASSWORD`. On startup the
   `pocketbase` service creates this superuser, or resets its password if it
   already exists. You can use it to sign in to the dashboard, and the app
   signs in with it too.
2. **Start.**

   ```sh
   bun run up        # docker compose up -d --build --wait
   ```

   `app` waits for `pocketbase` to be healthy, then creates its collections.
3. **Create a user.** `bun run user:docker create you@example.com` prints a
   generated password. (You can also add users in the PocketBase dashboard, under
   **Collections → users**.)
4. **Open http://localhost:3000** and sign in as that user.

Change the host ports with `APP_PORT` and `PB_PORT` in `.env`. To upgrade
PocketBase, change `PB_VERSION` and the two checksums in `pocketbase/Dockerfile`
(the build fails if the download doesn't match them) and run
`bun run up` again.

### Scripts

| Script | What it does |
| --- | --- |
| `bun run up` | Build and start both services, waiting until they're healthy |
| `bun run down` | Stop both services (the `pb_data` volume is kept) |
| `bun run logs` | Follow both services' logs (`bun run logs app` for one) |
| `bun run dev` | Start the `pocketbase` service, then run the app locally with hot reload |
| `bun run dev:app` | Run the app locally with hot reload, against a PocketBase you started yourself |
| `bun run pocketbase` | Start only the `pocketbase` service |
| `bun run start` | Run the app locally without hot reload |
| `bun run api-key …` | Manage API keys from the command line (see [Authentication](#authentication)) |
| `bun run api-key:docker …` | The same, inside the running `app` container |
| `bun run user create <email> [password]` | Create an account for the web UI. Without a password, one is generated and printed |
| `bun run user:docker …` | The same, inside the running `app` container |
| `bun run whisper-model` | Download the speech model to `models/` for local development (skipped if it's there) |
| `bun run migrate-sqlite …` | Import data from the SQLite version (see [Migrating](#migrating-from-the-sqlite-version)) |
| `bun run check` | Type-check, lint and run the tests (see [Tests](#tests)) |
| `bun run test:e2e` | The end-to-end tests, against a new PocketBase in Docker |

### Local development

`bun run dev` starts PocketBase in Docker and runs the app on your machine with
hot reload. The app uses `POCKETBASE_URL=http://127.0.0.1:8090` from `.env`, so
don't run the `app` service at the same time (`docker compose stop app` if it
is):

```sh
cp .env.example .env    # fill in PB_SUPERUSER_EMAIL and PB_SUPERUSER_PASSWORD
bun install
bun run whisper-model   # once; transcription also needs whisper-cli (brew install whisper-cpp)
bun run dev
```

Then create a user with `bun run user create you@example.com`, and open
http://localhost:3000.

Or run PocketBase without Docker, and the app with `bun run dev:app`:

1. **Start PocketBase.** Download it from
   [pocketbase.io](https://pocketbase.io/docs/), then run `./pocketbase serve`.
   Open http://127.0.0.1:8090/_/ and create a superuser.
2. **Create the app's superuser.** In the PocketBase dashboard, under
   **System → Superusers**, add a superuser for this app. You can reuse the first
   one locally.
3. **Configure and start the app.**

   ```sh
   cp .env.example .env      # fill in PB_SUPERUSER_EMAIL and PB_SUPERUSER_PASSWORD
   bun install
   bun run user create you@example.com   # who signs in to the UI
   bun run dev:app
   ```

   On startup the app signs in to PocketBase and creates its collections
   (`guides`, `api_keys`, `requests`, `share_links`, `webhooks`) if they don't
   exist.
4. **Open http://localhost:3000.** Sign in as the user from step 3, upload a
   recording, and create an API key under **API keys** to use the REST API.

`GET /api` lists the endpoints, and `GET /health` tells you whether `ffmpeg`,
`magick` and PocketBase are available. It also reports whether transcription is
available, but it doesn't fail without it:
`{"ok":true,"missing":[],"pocketbase":true,"qpdf":true,"transcription":{"available":true,"problem":null}}`.

### Tests

`bun run check` type-checks, lints (with [Biome](https://biomejs.dev)) and runs
the unit and route tests. They need no PocketBase; the ones that make
screenshots and PDFs are skipped without `ffmpeg` and `magick`.

`bun run test:e2e` runs the real server against a new PocketBase container,
which it removes afterwards: it creates a user and API keys, uploads a generated
video, checks the results, and restarts the server while a webhook is waiting.
It needs Docker, `ffmpeg` and `magick`, takes about 20 seconds, and doesn't touch
the Compose stack.

### Configuration

| Variable | Default | Description |
| --- | --- | --- |
| `POCKETBASE_URL` | `http://127.0.0.1:8090` | Where PocketBase listens |
| `PB_SUPERUSER_EMAIL` | (required) | A PocketBase superuser the app signs in as |
| `PB_SUPERUSER_PASSWORD` | (required) | Its password |
| `PORT` | `3000` | Port the app listens on |
| `MAGICK_MEMORY_LIMIT` | `256MiB` | How much RAM ImageMagick may use while building a PDF. Past this (plus `MAGICK_MAP_LIMIT`) it uses a disk cache in the guide's temporary folder instead. Raise both on a server with plenty of memory for faster PDFs |
| `MAGICK_MAP_LIMIT` | `512MiB` | How much memory-mapped space ImageMagick may use before the disk cache |
| `WHISPER_MODEL` | `models/ggml-base.en.bin` | The whisper.cpp model file (the Docker image sets `/app/models/ggml-base.en.bin`) |
| `WHISPER_LANGUAGE` | `en` | Spoken language, or `auto` to detect it. `.en` models only do English |
| `WHISPER_THREADS` | all CPUs (max 8) | CPU threads for transcription |
| `PDF_FONT` | DejaVu Sans | A `.ttf` or `.otf` font for the captions in PDFs. The default covers Latin, Greek and Cyrillic; characters it doesn't have are left out, so set this for other scripts, such as Chinese or Japanese |
| `APP_URL` | (unset) | The public URL, e.g. `https://video2image.example.com`. Used for share link URLs and the links in webhooks, and accepted as an origin by the CSRF check. Set it in production |
| `TRUST_PROXY` | (unset) | Set to `true` behind a reverse proxy (Coolify, Traefik, nginx, Azure), or to the number of proxies in a row (e.g. `2` for Cloudflare in front of Coolify). The app then takes the client's IP from `X-Forwarded-For`, for the request log and sign-in rate limit. Leave it unset without a proxy: anyone could fake that header |
| `MAX_CONCURRENT_GUIDES` | `1` | How many guides are processed at the same time. Each one runs ffmpeg, ImageMagick and whisper, so raise it only with plenty of memory and CPU |
| `MAX_FRAMES` | `2000` | The most screenshots a guide may have; longer recordings need a larger interval. `0` = no limit |
| `LOGIN_RATE_LIMIT` | `10` | Sign-in attempts per IP address per minute. `0` = no limit |
| `UPLOAD_RATE_LIMIT` | `30` | Uploads and retries per user per hour. `0` = no limit |
| `STORAGE_QUOTA_MB` | (unset) | Storage per user in MB (the videos and everything made from them). Unset or `0` = no quota |
| `REQUEST_LOG_DAYS` | `90` | Days to keep the request log. `0` = keep it forever |
| `WEBHOOK_ALLOW_PRIVATE` | (unset) | `true` lets webhooks go to localhost and private networks. Off by default, so users can't reach services inside the server's network |

Bun loads `.env` automatically. `.env` is git-ignored.

## Deployment

`bun run up` (or `docker compose up -d --build`) on any Docker host runs the
whole stack. Put a
reverse proxy with HTTPS in front of port `3000`, and back up the `pb_data`
volume. If you don't need the PocketBase dashboard from outside the server,
remove `pocketbase`'s `ports` entry, or bind it to `127.0.0.1:8090:8090`.

The app's `Dockerfile` stores nothing on disk, so the app needs no volume.
Behind a reverse proxy, set `TRUST_PROXY=true` and `APP_URL` to the public URL.
PocketBase holds all the data. [coolify-deployment.md](notes/coolify-deployment.md)
covers deploying to [Coolify](https://coolify.io), with Compose or as two
separate resources. [azure-deployment.md](notes/azure-deployment.md) compares the
options on Azure (a VM with Docker Compose, Container Apps, App Service) and
walks through the first two.

To run the app image on its own, pointed at an existing PocketBase:

```sh
docker build -t video-2-image .
docker run -d --name video-2-image -p 3000:3000 \
  -e POCKETBASE_URL=http://pocketbase:8090 \
  -e PB_SUPERUSER_EMAIL=... -e PB_SUPERUSER_PASSWORD=... \
  --restart unless-stopped video-2-image
```

Use HTTPS in production: passwords, session cookies and API keys travel with
requests.

## How it works

Each upload becomes a **guide**, a record in PocketBase's `guides` collection,
and goes through these steps:

1. **Check and store the upload.** The video is streamed to a temporary file as
   it arrives. `ffprobe` reads its length and size. An
   upload that isn't a video, would make more than `MAX_FRAMES` screenshots, or
   doesn't fit the owner's storage quota is rejected straight away with a
   message saying why. Otherwise the video is saved on the guide record, with
   status `queued`.
2. **Wait in the queue.** A worker takes the oldest queued guide, marks it
   `processing`, and downloads its video to a temporary folder. It runs
   `MAX_CONCURRENT_GUIDES` guides at a time (default 1).
3. **Extract screenshots.** `ffmpeg` saves one PNG every `interval` seconds
   (`fps=1/<interval>`). In `changes` mode, a screenshot is then dropped when it
   looks the same as the last one kept (`src/lib/changes.ts`): less than 0.1% of
   the picture is different, so the mouse pointer moving doesn't count, but a
   menu opening or a line being typed does. Every screenshot's time is stored.
4. **Transcribe.** `ffprobe` checks for an audio track, `ffmpeg` extracts it
   as 16 kHz mono WAV, and `whisper-cli` turns it into timed text (`.txt`,
   `.srt`, `.vtt`, plus the segments as JSON).
5. **Build the PDF.** `magick` turns every 20 screenshots into a PDF, each page
   gets a caption with its number, its time and what was said (as real text, so
   it can be searched and copied), and `qpdf` joins the parts in order.
   ImageMagick holds every image of a call in memory, so this keeps its memory
   use the same for any length of recording. This runs after the transcription
   rather than alongside it, so whisper and ImageMagick never need memory at the
   same time.
6. **Save the screenshots**, straight from disk, 25 per request.
7. **Save the PDF and transcript**, mark the guide `completed`, delete the
   temporary folder, and send the webhook if there is one.

While it runs, the guide's `progress` says which step it is on and how far
along (for example `Building the PDF: 40 of 120`). The guide page shows it
live, and API clients can follow it as server-sent events
(`GET /api/guides/:id/events`).

Transcription never fails a guide. Its result is in `transcriptStatus`:
`completed` (possibly with no speech), `no_audio`, or `failed` with
`transcriptError` saying why. It's empty for guides made before transcription
was added. In the UI and the PDF, each screenshot is captioned with the speech
that starts between it and the next screenshot.

If a step fails, the guide becomes `failed` and keeps two things.
`errorMessage` says which step failed, why, and what to try, for example
*"Building the PDF failed: magick ran out of memory and was stopped by the
system (exit code 137)…"*. `errorDetails` holds the tool's own output or the
storage error. The web UI shows both, and the API returns them as
`error.message` and `error.details`. The video is kept, so a failed guide can
be **retried** without uploading it again (the **Retry** button, or
`POST /api/guides/:id/retry`).

ImageMagick's memory is also capped (see `MAGICK_MEMORY_LIMIT`), so a part
that doesn't fit spills to disk instead of getting the process killed. A guide
that was still processing when the server stopped goes back in the queue on the
next start, and leftover temporary folders are deleted.

### Details: description, tags and related files

Once a guide is completed, its owner can add a **description**, **tags** and
**related files** (notes, documents, anything that goes with the guide) in the
**Details** panel of its page, or with `PATCH /api/guides/:id` and
`POST /api/guides/:id/files`. A guide can have up to 20 tags (40 characters
each, no commas) and 20 related files of up to 100 MB each. Related files count
toward the storage quota, are included in the zip, and are always served as
downloads, never displayed on this site. Searching guides matches the name,
description and tags. Share pages show the details read-only.

### Share links

The owner of a completed guide can create **share links** on its page, or with
`POST /api/guides/:id/share-links`. A link opens a read-only page at
`/s/<token>` that anyone can view without signing in: the screenshots, the
transcript, the details and related files, and the PDF, zip and transcript
downloads. The original video isn't available there. A link expires after 1, 7 (the default), 30 or 90 days, or
never, and its owner can revoke it at any time. Deleting the guide deletes its
links. Share pages ask search engines not to index them, and send no
`Referer`, so the token doesn't leak to other sites.

### Webhooks

When a guide is completed or fails, the server can POST it to a URL as JSON:
`{"id", "event": "guide.completed" | "guide.failed", "createdAt", "guide": {...}}`,
with `guide` as `GET /api/guides/:id` returns it (links are absolute when
`APP_URL` is set). Each user sets a default URL on the **Webhooks** page, and an
API upload can send its own `callbackUrl` for that guide instead.

Requests are signed with the user's secret, shown on the Webhooks page:
`X-Webhook-Signature: sha256=<hex>` is the HMAC-SHA256 of
`<X-Webhook-Timestamp>.<raw body>`. The page shows how to check it. Other
headers: `X-Webhook-Event`, and `X-Webhook-Id`, which stays the same on every
retry of a delivery. Any `2xx` answer counts as delivered. Otherwise the
delivery is retried after 10 seconds, 1 minute and 5 minutes, also if the server
restarts in between. The outcome is saved on the guide (`webhook.status`: `pending`, `delivered` or `failed`).
Redirects aren't followed. URLs on localhost or private networks are refused
unless `WEBHOOK_ALLOW_PRIVATE=true`; the server connects to the address it
checked, so a change in DNS can't get around that. The page also has a **Send a test event**
button, which sends a `ping`.

### Zip downloads

A finished guide can be downloaded as one zip: `<name>/<name>.pdf`,
`<name>/screenshots/screenshot-001.png`, … and
`<name>/transcript.{txt,srt,vtt}` and `<name>/files/…` (the related files).
The original video isn't included. The zip
is built while it downloads, streaming each file from PocketBase in turn, so
it uses almost no memory or disk. Files are stored without recompression,
since PNG and PDF are compressed already. Guides whose files total 4 GB or more
can't be downloaded as a zip (`413`).

### Data model (PocketBase)

| Collection | Contents |
| --- | --- |
| `users` | PocketBase's built-in auth collection. Accounts are created by an admin, with `bun run user` or in the dashboard; there is no public signup |
| `guides` | `user`, `status`, `videoName`, `interval`, `mode`, `frameCount`, `frameTimes` (JSON: seconds), `durationSeconds`, `width`, `height`, `videoBytes`, `sizeBytes`, `progress` (JSON: `step`, `done`, `total`), `errorMessage`, `errorDetails`, `transcriptStatus`, `transcriptSegments` (JSON: `start`, `end`, `text`), `transcriptError`, `transcriptDetails`, `callbackUrl`, `webhookStatus`, `webhookError`, `webhookDelivery` (JSON, while pending), `description`, `tags` (JSON: a list of strings), and five protected file fields: `video`, `frames` (one PNG per screenshot, with 480px thumbnails), `pdf`, `transcript` (`.txt`, `.srt`, `.vtt`) and `relatedFiles` (added by the owner) |
| `api_keys` | `user`, `name`, `prefix` (first characters), `keyHash` (SHA-256, hidden), `scope` (`full` or `read`), `expiresAt`, `lastUsedAt`, `revokedAt` |
| `requests` | The request log: `method`, `path`, `query`, `status`, `durationMs`, `apiKey`, `user`, `ip`, `userAgent`, `created` |
| `share_links` | `user`, `guide`, `token` (hidden), `expiresAt`, `revokedAt`, `lastViewedAt` |
| `webhooks` | One per user: `user`, `url` (the default webhook), `secret` (hidden) |

Every guide, key, share link and webhook setting belongs to a user. Deleting a
user deletes them all; their request log entries are kept.

The app talks to PocketBase as a superuser and checks ownership itself.
PocketBase's own API rules are locked down: users may list and view their own
`guides` and `api_keys` (key hashes stay hidden), and only superusers may write
anything or read `requests`, `share_links` and `webhooks`. Files are **protected**, so they can't be
downloaded straight from PocketBase without a file token. The app streams them
to their owner instead.

The app creates these collections on startup, and adds fields and indexes that
are missing from existing ones. It doesn't change fields, rules or indexes you
edit in the dashboard.

### Authentication

**Web UI.** Users sign in with their PocketBase email and password. The
PocketBase auth token is kept in an `httpOnly`, `SameSite=Lax` cookie and
refreshed as it is used. Form posts are protected against CSRF by Hono's
`csrf()` middleware. Sign-in attempts are limited to `LOGIN_RATE_LIMIT` per IP
address per minute (`429` after that).

**REST API.** Every `/api/*` request except `GET /api` and `GET /api/openapi.json`
must carry an API key, in either header:

```
Authorization: Bearer v2i_...
X-API-Key: v2i_...
```

A key sees and manages only its owner's guides. Without a valid key the API
returns `401`. A key can be **read-only** (only `GET` requests, `403` for others)
and can **expire**; both are chosen when it's created. A key's `lastUsedAt` is updated at most once a minute. Create and revoke keys on the **API keys** page, or from the
command line. With Compose, use `bun run api-key:docker` instead, to run it
inside the `app` container:

```sh
bun run api-key create <user-email> <name>   # prints a new key once
                                             # optional: --read-only, --expires-days <n>
bun run api-key list [user-email]            # id, owner, name, prefix, created, last used, status
bun run api-key revoke <id>                  # the key stops working immediately
```

Keys start with `v2i_`. Only a SHA-256 hash of each key and its first few
characters are stored, never the key itself. A lost key can't be recovered:
revoke it and create a new one.

### Request log

Every request, including rejected ones, is written to the `requests`
collection in the background. Browse and filter it in the PocketBase
dashboard, or query it with the PocketBase API as a superuser, for example
`filter=status=401` for failed authentication. Entries older than
`REQUEST_LOG_DAYS` (default 90) are deleted once a day. If writing an entry
fails, the error is printed and the request still completes.

The `ip` column is the address of the connection, which behind a reverse proxy
is the proxy's. Set `TRUST_PROXY` to log the client's address from
`X-Forwarded-For` instead.

### Migrating from the SQLite version

Earlier versions stored API keys and the request log in `data/app.db`, and
guides in `data/<uuid>/`. To copy keys and guides into PocketBase:

```sh
bun run migrate-sqlite <owner-email> [data-dir]
```

Everything is assigned to the user `<owner-email>`. Keys keep working, because
their hashes are copied, and keys already in PocketBase are skipped. Guides
aren't de-duplicated, so run the script once. The request log isn't copied,
and migrated records get the migration time as their creation date. Once it's
done, `data/` can be deleted.

## API

All `/api/*` endpoints except `GET /api` and `GET /api/openapi.json` require
an API key (see [Authentication](#authentication)); without one they return
`401`. Ids are PocketBase record ids (15 characters, `a-z0-9`).

Interactive API docs (Swagger UI) are at **`/docs`**, generated from the
OpenAPI 3.1 spec at `/api/openapi.json`. Click **Authorize**, paste an API key,
and try requests from the page. **Download openapi.json** saves the spec as a
file. The page has the app's header and colors, and needs no sign-in. The spec
comes from the same Zod schemas that validate requests (`@hono/zod-openapi`), so it can't drift from the code; it
also works with client generators. Invalid input gets `400` with
`{"error":"Validation failed","issues":[{"slot":"query","issues":[{"message":"…","path":"format"}]}]}`.

| Method | Path | Description |
| --- | --- | --- |
| GET | `/health` | Checks `ffmpeg`, `magick` and PocketBase (`503` if any is missing); also reports `qpdf` and transcription |
| GET | `/api` | Lists the endpoints (no key needed) |
| GET | `/api/openapi.json` | OpenAPI 3.1 spec (no key needed) |
| GET | `/docs` | Interactive docs for the spec, with a download button (no key needed) |
| POST | `/api/guides` | Upload a video and queue a guide (see below) |
| GET | `/api/guides` | Your guides, newest first: `?page=` (from 1), `?perPage=` (default 50, max 200), `?search=` (part of the name, description or a tag) |
| GET | `/api/guides/:id` | A guide's status, progress or queue position, details, and links |
| PATCH | `/api/guides/:id` | Edit a completed guide's details. JSON body `{"description": "...", "tags": ["..."]}`; fields left out are unchanged, `tags` replaces the list. `409` until the guide is completed |
| POST | `/api/guides/:id/files` | Attach related files to a completed guide: `multipart/form-data` with one or more `files` fields |
| GET | `/api/guides/:id/files/:fileId` | Download a related file (`fileId` is its `id` in the guide's `files`) |
| DELETE | `/api/guides/:id/files/:fileId` | Remove a related file |
| GET | `/api/guides/:id/events` | Follow progress as server-sent events: an `update` event with the guide on every change, ending once it's finished |
| POST | `/api/guides/:id/retry` | Queue a failed guide again, with its stored video (`409` unless it failed) |
| GET | `/api/guides/:id/pdf` | Download the PDF (`?download=false` to view it in the browser) |
| GET | `/api/guides/:id/zip` | Download the PDF, screenshots, transcript and related files as a zip (`409` until the guide is finished) |
| GET | `/api/guides/:id/transcript` | Download the transcript: `?format=txt` (default), `srt`, `vtt`, or `json` (timed segments). `404` if there is none |
| GET | `/api/guides/:id/video` | Download the uploaded video |
| GET | `/api/guides/:id/frames` | List the screenshots with their timestamps |
| GET | `/api/guides/:id/frames/:index` | One screenshot as a PNG (numbered from 1; `?thumb=true` for a thumbnail) |
| DELETE | `/api/guides/:id` | Delete a guide, all its files and its share links |
| POST | `/api/guides/:id/share-links` | Create a share link. JSON body `{"expiresInDays": 7}`: `1`, `7`, `30`, `90`, or `0` for never (default 7). `409` until the guide is completed |
| GET | `/api/guides/:id/share-links` | A guide's share links, including expired and revoked ones |
| DELETE | `/api/guides/:id/share-links/:linkId` | Revoke a share link |

### `POST /api/guides`

Send `multipart/form-data` with:

| Field | Required | Description |
| --- | --- | --- |
| `video` | yes | The screen recording, up to 512 MB |
| `interval` | no | Seconds between screenshots, default `2` (max `3600`) |
| `mode` | no | `interval` (the default) keeps every screenshot; `changes` leaves out the ones where nothing changed since the last. The web UI selects `changes` |
| `callbackUrl` | no | A webhook for this guide only, instead of your default one (see [Webhooks](#webhooks)) |

Query parameter `wait=true` waits for the guide to finish, including any time
in the queue.

| Status | Meaning |
| --- | --- |
| `202` | Accepted and queued. Follow `links.events`, poll `links.self`, or wait for the webhook |
| `201` | Finished (with `?wait=true`) |
| `422` | Processing failed (with `?wait=true`); see `error` |
| `400` | Missing or invalid fields; the file isn't a video; or it would make more than `MAX_FRAMES` screenshots (the message says the smallest interval that works) |
| `401` | Missing, invalid, expired or revoked API key |
| `403` | The API key is read-only |
| `413` | The video is larger than 512 MB, too large for storage, or over your storage quota |
| `429` | More than `UPLOAD_RATE_LIMIT` uploads and retries in the last hour; `Retry-After` says when to try again |
| `502` | File storage rejected the upload (for example S3 denied the write). The app logs PocketBase's answer, and PocketBase's own logs have the storage error |
| `503` | `ffmpeg` or `magick` is not installed, or PocketBase is unreachable |
| `507` | The server has no disk space left to receive the upload |

Example response:

```json
{
  "id": "k3x9q2m7v1p8w4z",
  "status": "completed",
  "videoName": "My Recording",
  "intervalSeconds": 2,
  "mode": "interval",
  "durationSeconds": 8.2,
  "width": 1920,
  "height": 1080,
  "frameCount": 4,
  "sizeBytes": 2483120,
  "queuePosition": null,
  "progress": null,
  "error": null,
  "transcript": {
    "status": "completed",
    "error": null,
    "text": "First, open the settings page. Next, click Export."
  },
  "webhook": { "url": null, "status": "delivered", "error": null },
  "description": null,
  "tags": [],
  "files": [],
  "createdAt": "2026-12-16 10:00:00.000Z",
  "updatedAt": "2026-12-16 10:00:05.000Z",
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

Errors come back as JSON: `{ "error": "..." }`, or for invalid input
`{ "error": "Validation failed", "issues": [...] }`.

### Examples

```sh
export API_KEY=v2i_...   # from the API keys page

# Upload and wait for the result
curl -H "Authorization: Bearer $API_KEY" \
  -F video=@recording.mov "http://localhost:3000/api/guides?wait=true"

# Upload with a screenshot every 5 seconds, in the background
curl -H "X-API-Key: $API_KEY" \
  -F video=@recording.mov -F interval=5 http://localhost:3000/api/guides

# Check progress, or follow it live, then download the PDF
curl -H "X-API-Key: $API_KEY" http://localhost:3000/api/guides/<id>
curl -N -H "X-API-Key: $API_KEY" http://localhost:3000/api/guides/<id>/events
curl -H "X-API-Key: $API_KEY" -OJ http://localhost:3000/api/guides/<id>/pdf

# Upload, and get the result sent to a webhook
curl -H "X-API-Key: $API_KEY" -F video=@recording.mov \
  -F callbackUrl=https://example.com/hooks/video-2-image http://localhost:3000/api/guides

# Retry a failed guide
curl -H "X-API-Key: $API_KEY" -X POST http://localhost:3000/api/guides/<id>/retry

# Share it for 30 days
curl -H "X-API-Key: $API_KEY" -H "Content-Type: application/json" \
  -d '{"expiresInDays":30}' http://localhost:3000/api/guides/<id>/share-links

# Everything as one zip, or just the subtitles
curl -H "X-API-Key: $API_KEY" -OJ http://localhost:3000/api/guides/<id>/zip
curl -H "X-API-Key: $API_KEY" -OJ "http://localhost:3000/api/guides/<id>/transcript?format=srt"

# Clean up
curl -H "X-API-Key: $API_KEY" -X DELETE http://localhost:3000/api/guides/<id>
```

See [getting-started.md](notes/getting-started.md) for a full walkthrough.

## Web UI

| Path | Page |
| --- | --- |
| `/login` | Sign in |
| `/` | Upload a recording; your guides, 25 per page, with search, progress and storage used (when there's a quota) |
| `/guides/:id` | A guide: live progress or queue position while processing, errors with a **Retry** button, downloads (zip, PDF, transcript, video) and delete, then tabs for details (description, tags, related files), a screenshot gallery captioned with what was said, the transcript and share links. The URL hash opens a tab, e.g. `#details` |
| `/keys` | Create and revoke API keys, with full or read-only access and an optional expiry. A new key is shown once |
| `/webhooks` | Set the default webhook URL, see or replace the signing secret, send a test event |
| `/profile` | Your user record; change your name or password. Changing the password ends your other sessions |
| `/docs` | The API docs, with the spec to download. No sign-in needed |
| `/s/:token` | A guide shared with a link: read-only, no sign-in |
| `/logout` | Sign out (a `POST`, from the profile menu in the header) |

## Project layout

```
src/
  index.ts             Startup, and the Bun server config
  app.ts               Hono app: /health, /api, OpenAPI spec and /docs, error handling, mounts the routes
  middleware.ts        API key and session checks, request logging, the upload rate limit
  routes/guides.ts     /api/guides endpoints, input validation and OpenAPI schemas (@hono/zod-openapi)
  routes/docs.tsx      The API docs page (/docs)
  routes/favicon.ts    The site icon
  routes/web.tsx       Web UI routes: sign in, guides, files, share links, API keys, webhooks, profile
  routes/share.tsx     Public share pages (/s/:token)
  routes/shared.ts     What the API, web UI and share pages have in common: uploads, retries, files, progress stream
  views/layout.tsx     Page layout, header, error page, shared components
  views/styles.ts      The stylesheet, for light and dark mode
  views/docs.tsx       The API docs page: Swagger UI in the app's layout and colors
  views/pages.tsx      Pages (hono/jsx)
  assets/              The site icon files
  lib/pb.ts            PocketBase client, signed in as a superuser
  lib/schema.ts        Creates the PocketBase collections on startup
  lib/guides.ts        Guide records and the processing steps
  lib/queue.ts         The processing queue: takes queued guides in order, requeues interrupted ones
  lib/events.ts        Guide updates inside the process, for progress streams and ?wait=true
  lib/present.ts       A guide as the API and webhooks show it
  lib/shareLinks.ts    Share links: create, list, revoke, resolve
  lib/webhooks.ts      Webhook settings, signing, delivery and retries
  lib/rateLimit.ts     In-memory rate limiter
  lib/clientIp.ts      The client's IP and the public origin (TRUST_PROXY, APP_URL)
  lib/apiKeys.ts       API key creation, verification and revocation
  lib/session.ts       Web sign-in: PocketBase auth token in a cookie
  lib/files.ts         Streams protected PocketBase files to their owner
  lib/requestLog.ts    Writes the request log and deletes old entries
  lib/upload.ts        Receives forms with files, streamed to a temporary folder
  lib/limits.ts        Size limits (MAX_UPLOAD_MB) and the limits set by environment variables
  lib/media.ts         Runs ffmpeg, ffprobe and magick; turns their failures into readable errors
  lib/changes.ts       Finds the screenshots where something changed
  lib/captions.ts      Adds captions to the PDF
  lib/transcribe.ts    Transcription with whisper.cpp; groups speech by screenshot
  lib/zip.ts           Streams a guide's files into a zip download
pocketbase/
  Dockerfile           PocketBase image from the official release (PB_VERSION)
  entrypoint.sh        Creates the superuser from env vars, then starts PocketBase
scripts/
  user.ts              CLI to create users
  api-key.ts           CLI to create, list and revoke API keys
  migrate-from-sqlite.ts  One-off import from the SQLite version
test/                  Unit and route tests, and end-to-end tests in test/e2e
docker-compose.yml     The two services: pocketbase and app
Dockerfile             App image (Bun + ffmpeg + ImageMagick + qpdf + whisper.cpp)
.dockerignore          Keeps local data, models, docs and secrets out of the build context
.env.example           Environment variables to copy into .env
tsconfig.json          TypeScript settings
biome.json             Lint settings
bunfig.toml            Test settings
notes/                 All other docs
  AGENTS.md            Notes for coding agents
  getting-started.md   API walkthrough for users
  coolify-deployment.md  Deploying to Coolify
  azure-deployment.md  Deploying to Azure
  file-upload.md       Proposal: direct uploads (the queue part is done)
  recommendations.md   Suggested improvements and new features
  v2i_v2.md            Plan for a separate REST service for Copilot Studio
```

Git-ignored, local only: `.env` (secrets), `models/` (the whisper model from
`bun run whisper-model`), `data/` (data from the SQLite version, see
[Migrating](#migrating-from-the-sqlite-version)), `testing-content/` (sample
recordings) and `node_modules/`.

## Limits

- Videos can be up to 512 MB (`MAX_UPLOAD_MB` in `src/lib/limits.ts`).
  Uploads are streamed to disk: two 512 MB videos at once peaked at about
  170 MB of memory in the app. They need free space in the temporary folder.
  PocketBase's own limit is 2 GB per video.
- Guides are processed `MAX_CONCURRENT_GUIDES` at a time (default 1); the rest
  wait in the queue. A guide may have at most `MAX_FRAMES` screenshots (default
  2,000).
- Rate limits, `?wait=true` and progress streams live in the app's memory, so a
  restart resets the limits.
- A guide can't be deleted while it is still processing (`409`), and details
  can only be added once it is completed.
- Related files: up to 20 per guide, 100 MB each and 250 MB per upload
  (`MAX_RELATED_*` in `src/lib/limits.ts`).
- Transcription runs on the CPU. With `base.en` on 2 cores, a 20-second
  recording took about 3 seconds end to end; bigger models are slower. Guides made
  before transcription was added aren't transcribed retroactively.
- Zips use the classic format without ZIP64, so a guide's files must total
  less than 4 GB. Larger guides are refused with a message.
- `MAX_FRAMES` counts the screenshots before `changes` mode drops any.
- PDFs made before captions were added don't get them.
- Run one instance of the app per PocketBase. The queue isn't shared between
  instances, and neither is the order of updates: PocketBase writes back whole
  records, so the app makes updates of the same record wait for each other
  (`oneAtATime` in `src/lib/pb.ts`). Two instances would process the same guide, and on startup each one
  requeues every guide that is processing.
- The Hono CLI (`hono request`) runs apps under Node, and this app needs Bun
  (`Bun.spawn`, `Bun.file`) and a running PocketBase.
