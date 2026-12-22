# Deploying to Coolify

This guide deploys video-2-image to a Coolify instance that is already running.
It assumes Coolify v4; menu names may differ slightly between versions.

## Quickest: Docker Compose

Coolify can deploy the repository's `docker-compose.yml` as one resource:

1. **+ New → Application**, choose your repository, and set **Build Pack** to
   **Docker Compose** (**Docker Compose Location** `/docker-compose.yml`).
2. Under **Environment Variables**, set `PB_SUPERUSER_EMAIL`,
   `PB_SUPERUSER_PASSWORD`, `APP_URL` (the app's public URL, for share links
   and webhooks) and `TRUST_PROXY=true` (Coolify's proxy sets
   `X-Forwarded-For`). See [step 4](#4-set-environment-variables) for the
   optional limits.
3. Give the `app` service a domain, e.g. `https://video2image.example.com`
   (port `3000`). Optionally give `pocketbase` one for its dashboard (port
   `8090`).
4. Deploy. Coolify keeps the `pb_data` volume across redeploys. Then follow
   steps 1 ("Create user accounts") and 6 below.

Coolify manages host ports itself, so the `ports` entries in the Compose file
aren't needed there. The rest of this guide sets up the two services as
separate resources instead.

## Separate resources

You deploy two things:

1. **PocketBase**: the database, user accounts and file storage. Users, API
   keys, guides, uploaded videos, screenshots, PDFs and the request log all live
   here.
2. **video-2-image**: the web UI and REST API, built from this repository's
   `Dockerfile`. It keeps nothing on disk, so it needs no volume.

When you're done you'll have the app on its own HTTPS domain. Users sign in at
`/`, upload recordings and create their own API keys.

## What gets deployed

The `Dockerfile` builds a two-stage image:

- **Base:** `oven/bun:1-alpine`, with production dependencies only
  (`bun install --frozen-lockfile --production`)
- **System tools:** `ffmpeg` (extracts screenshots and audio), ImageMagick 7
  with its PDF writer (builds the PDF), `whisper-cli` from whisper.cpp
  (transcribes the audio, compiled in a build stage) with the `base.en`
  speech model (142 MB), and `curl` (for the health check)
- **User:** runs as the non-root `bun` user (uid `1000`)
- **Port:** listens on `3000`
- **Storage:** none of its own. Each upload is processed in a temporary folder
  under `/tmp`, and the results are stored in PocketBase.
- **Health check:** `GET /health` every 30 seconds. It returns `503` if
  `ffmpeg` or ImageMagick are missing, or if PocketBase can't be reached.
- **Start command:** `bun run src/index.ts`. On startup the app signs in to
  PocketBase and creates its collections if they don't exist yet.

## Before you start

You need:

- Access to the Coolify dashboard, with a server (or the Coolify host itself)
  available to deploy to.
- This repository pushed somewhere Coolify can reach: GitHub, GitLab, Gitea,
  Bitbucket, or any public Git URL. The build needs these files committed:
  `Dockerfile`, `.dockerignore`, `package.json`, `bun.lock`, `tsconfig.json`,
  `src/` and `scripts/`.
- A domain or subdomain (for example `video2image.example.com`) with a DNS
  `A`/`AAAA` record pointing at the server Coolify deploys to. This is needed
  for HTTPS.

## 1. Deploy PocketBase

1. In your **Project** and **Environment**, click **+ New → Service** and pick
   **PocketBase** from the list of one-click services. (Or deploy the official
   PocketBase binary or image your own way.)
2. Give it a domain if you want to reach its admin dashboard from your browser,
   for example `https://pb.video2image.example.com`. The app itself can use the
   internal Docker network instead (step 4).
3. Make sure its data directory (`/pb_data` in most images) is on a persistent
   volume. The one-click service sets this up. **This volume now holds
   everything**: accounts, API keys, guides and all their files.
4. Deploy it, then open the dashboard at `https://<pocketbase domain>/_/` and
   create the first superuser.

### Create a superuser for the app

The app connects to PocketBase as a superuser, so it can create its
collections and manage files. Create a dedicated one under **System →
Superusers** (for example `video2image@example.com` with a long random
password). You'll need its email and password in step 4.

### Create user accounts

There's no public signup. Create each person's account in the PocketBase
dashboard under **Collections → users → + New record** (email and password), or,
once the app is running, in its terminal: `bun run user create <email>`.
They then sign in to the video-2-image UI with those details.

## 2. Create the application

1. Click **+ New** and choose an application source:
   - **Public Repository:** paste the repository URL.
   - **Private Repository (with GitHub App):** pick a GitHub App you have
     already connected to Coolify.
   - **Private Repository (with Deploy Key):** add Coolify's deploy key to the
     repository first.
2. Pick the same server and destination network as PocketBase, the repository,
   and the branch to deploy, for example `main`.

## 3. Configure the build and domain

On the application's **Configuration → General** page:

| Setting | Value |
| --- | --- |
| **Build Pack** | `Dockerfile` |
| **Base Directory** | `/` |
| **Dockerfile Location** | `/Dockerfile` |
| **Ports Exposes** | `3000` |
| **Domains** | `https://video2image.example.com` |

Make sure **Build Pack** is `Dockerfile`, not Nixpacks. Nixpacks would build an
image without `ffmpeg` and ImageMagick, and every upload would fail.

Leave **Ports Mappings** empty. Coolify's proxy (Traefik or Caddy) reaches the
container over the internal Docker network. It routes the domain to port `3000`
and requests a Let's Encrypt certificate on the first deploy. Always use
`https://`: passwords, session cookies and API keys travel with requests.

No persistent storage is needed for this application.

## 4. Set environment variables

Under **Environment Variables**:

| Variable | Required | Description |
| --- | --- | --- |
| `POCKETBASE_URL` | yes | PocketBase's URL as seen from this container. Its public domain works (`https://pb.video2image.example.com`); on the same Docker network, the internal address is faster (for example `http://pocketbase-<uuid>:8080`; check the PocketBase service for its container name and port) |
| `PB_SUPERUSER_EMAIL` | yes | The superuser from step 1 |
| `PB_SUPERUSER_PASSWORD` | yes | Its password. Tick **Is Secret** / lock it |
| `PORT` | no | Port the server listens on (default `3000`). If you change it, change **Ports Exposes** to match |
| `APP_URL` | recommended | The app's public URL, e.g. `https://video2image.example.com`. Used for share link URLs and the links in webhooks, and by the CSRF check (see Troubleshooting) |
| `TRUST_PROXY` | recommended | `true`: Coolify's proxy (Traefik or Caddy) sets `X-Forwarded-For`, so the app logs and rate-limits the client's IP instead of the proxy's. `2` if Cloudflare's proxy is in front of Coolify too |
| `MAX_CONCURRENT_GUIDES`, `MAX_FRAMES`, `LOGIN_RATE_LIMIT`, `UPLOAD_RATE_LIMIT`, `STORAGE_QUOTA_MB`, `REQUEST_LOG_DAYS` | no | Limits; see the README's Configuration table. The defaults suit a small team |

These are runtime variables; none of them need **Build Variable** checked.

## 5. Deploy

Click **Deploy** and follow the build in the **Deployments** log. The first
build takes a minute or two while Alpine installs `ffmpeg` and ImageMagick;
later builds reuse the cached layers.

On its first start the app logs `Creating PocketBase collection "guides"`
(and `api_keys`, `requests`). The application status should then turn
**Running (healthy)**. If PocketBase isn't up yet, the app retries for about
30 seconds before exiting, and Coolify restarts it.

## 6. Sign in and create an API key

Open `https://video2image.example.com`, sign in with a user account from step
1, and open **API keys**. Enter a name and click **Create key**. Copy the key
(it starts with `v2i_`): it's shown only once.

Keys can also be managed from the application's **Terminal** tab:

```sh
bun run api-key create <user-email> my-laptop
bun run api-key list [user-email]
bun run api-key revoke <id>
```

## 7. Check the deployment

```sh
export V2I_BASE_URL=https://video2image.example.com
export V2I_KEY=v2i_...

# Should print {"ok":true,"missing":[],"pocketbase":true,"transcription":{"available":true,...}}
curl $V2I_BASE_URL/health

# Should print 401: API routes need a key
curl -i $V2I_BASE_URL/api/guides

# Upload a short recording and wait for the result
curl -H "Authorization: Bearer $V2I_KEY" \
  -F video=@recording.mov \
  "$V2I_BASE_URL/api/guides?wait=true"
```

The guide also shows up in the web UI. See
[getting-started.md](getting-started.md) for the full API walkthrough.

## Migrating from the SQLite version

Earlier versions kept API keys in SQLite and guides in `/app/data`. To move
them into PocketBase, mount the old volume at `/app/data` once, then run
from the **Terminal** tab:

```sh
bun run scripts/migrate-from-sqlite.ts <owner-email> /app/data
```

All the old keys and guides are assigned to the user `<owner-email>`. Existing
keys keep working, since their hashes are copied. Guides are not de-duplicated,
so run it once, then remove the old volume.

## Updating

Push to the deployed branch and click **Redeploy**. To deploy on every push
instead, turn on **Auto Deploy** (available with the GitHub App) or add the
webhook Coolify shows under **Webhooks** to your Git provider.

Data lives in PocketBase, so redeploying the app loses nothing. A guide that is
still processing when the app restarts is marked `failed`; upload it again.

## Backups

Everything is in PocketBase's data volume. Use PocketBase's built-in backups
(**Settings → Backups** in its dashboard, optionally to S3), or Coolify's
volume backups. PocketBase can also store files in S3 instead of on disk
(**Settings → Files storage**).

To free space, delete old guides in the UI or with `DELETE /api/guides/:id`.
The `requests` collection grows with every request; delete old entries from
the PocketBase dashboard or API.

## Limits to know about

- **Upload size:** videos can be up to 512 MB. They are streamed to the app's
  temporary folder, so they need disk space there rather than memory. A proxy in front may allow less (Cloudflare's free plan
  stops at 100 MB). Compress long recordings first, for example
  `ffmpeg -i in.mov -vcodec libx264 -crf 28 out.mp4`.
- **Long requests:** `?wait=true` holds the connection open while the guide
  waits in the queue and is built. For long videos, upload without `wait` and
  follow `GET /api/guides/:id/events`, poll `GET /api/guides/:id`, or set a
  webhook, so the request isn't cut off by an idle timeout in Bun or the proxy.
- **Queue:** guides are processed one at a time by default
  (`MAX_CONCURRENT_GUIDES`), so memory use stays the same however many people
  upload. Size the server for one guide at a time, times that setting; `ffmpeg`
  and ImageMagick are CPU- and memory-heavy. You can cap the container under
  **Resource Limits** in Coolify.
- **One app instance:** the queue isn't shared between instances, and on
  startup the app requeues every guide that is processing. Don't run more than
  one replica against the same PocketBase. A redeploy requeues the guides the
  old container was working on, so they start again from the beginning.
- **Key scope:** a key has full access to its owner's guides, including
  deleting them, and no access to anyone else's.

## Troubleshooting

| Problem | Likely cause and fix |
| --- | --- |
| App exits with `Set PB_SUPERUSER_EMAIL and PB_SUPERUSER_PASSWORD` | The variables from step 4 are missing |
| App exits with `Could not sign in to PocketBase ... 400` | Wrong superuser email or password, or the account is a regular user instead of a superuser |
| App exits with `Could not sign in to PocketBase ... 0` | `POCKETBASE_URL` is wrong, or the two aren't on the same network. Try PocketBase's public URL |
| `/health` returns `503` with `"pocketbase": false` | PocketBase is down or unreachable from the app |
| `/health` returns `503` with tools listed in `missing` | The image wasn't built from the `Dockerfile`. Set **Build Pack** to `Dockerfile` and redeploy |
| Build fails at `bun install --frozen-lockfile` | `bun.lock` is missing or out of date. Run `bun install` locally and commit `bun.lock` |
| `502 Bad Gateway` or `no available server` | **Ports Exposes** doesn't match `PORT`, or the container is still starting or crashing. Check the application **Logs** |
| Sign-in or upload forms return `403` | The CSRF check couldn't match the request's origin, usually because a proxy rewrote headers. Set `APP_URL` to the public URL |
| "Wrong email or password" | The account must be in PocketBase's `users` collection (not a superuser). Check it in the dashboard |
| `401 Missing API key` / `Invalid or revoked API key` | Send `Authorization: Bearer <key>` or `X-API-Key: <key>`. Check the key's status on the **API keys** page |
| Upload fails with `413` or the connection drops | The file is over 512 MB, a proxy in front has a lower limit, or the request timed out. Compress the video, or upload without `?wait=true` |
| Guide fails with `ran out of memory … (exit code 137)` | The container hit its memory limit. Lower `MAGICK_MEMORY_LIMIT` / `MAGICK_MAP_LIMIT` (defaults `256MiB` / `512MiB`), raise the container's memory limit, or use a larger screenshot interval |
| Transcript says `failed` or `/health` shows `"transcription": {"available": false}` | Read the `problem` / transcript error. The image wasn't built from this `Dockerfile`, or `WHISPER_MODEL` points at a missing file. Guides still complete without a transcript |
| First build is slow | Compiling whisper.cpp takes a minute or two, and the speech model is a 142 MB download. Later builds reuse the cached layers |
| Guide status is `failed` | Open it in the UI, or check `error.message` and `error.details` in `GET /api/guides/:id`. Usually the upload isn't a valid video, or the app restarted mid-guide |
