# Deploying to Coolify

This guide deploys video-2-image to a Coolify instance that is already running,
using the project's `Dockerfile`. It assumes Coolify v4; menu names may differ
slightly between versions.

When you're done you'll have the API on its own HTTPS domain, with uploads,
PDFs and API keys stored on a persistent volume that survives redeploys.

## What gets deployed

The `Dockerfile` builds a two-stage image:

- **Base:** `oven/bun:1-alpine`, with production dependencies only
  (`bun install --frozen-lockfile --production`)
- **System tools:** `ffmpeg` (extracts screenshots), ImageMagick 7 with its PDF
  writer (builds the PDF), and `curl` (for the health check)
- **User:** runs as the non-root `bun` user (uid `1000`)
- **Port:** listens on `3000`
- **Storage:** everything is written to `/app/data`, which is declared as a
  volume
- **Health check:** `GET /health` every 30 seconds; it returns `503` if
  `ffmpeg` or ImageMagick are missing
- **Start command:** `bun run src/index.ts`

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

## 1. Create the application

1. In the Coolify dashboard, open a **Project** and an **Environment** (for
   example `production`), or create new ones.
2. Click **+ New** and choose an application source:
   - **Public Repository:** paste the repository URL.
   - **Private Repository (with GitHub App):** pick a GitHub App you have
     already connected to Coolify.
   - **Private Repository (with Deploy Key):** add Coolify's deploy key to the
     repository first.
3. Pick the server (and destination network, if asked), the repository and the
   branch to deploy, for example `main`.

## 2. Configure the build

On the application's **Configuration → General** page:

| Setting | Value |
| --- | --- |
| **Build Pack** | `Dockerfile` |
| **Base Directory** | `/` |
| **Dockerfile Location** | `/Dockerfile` |
| **Ports Exposes** | `3000` |

Make sure **Build Pack** is `Dockerfile`, not Nixpacks. Nixpacks would build an
image without `ffmpeg` and ImageMagick, and every upload would fail.

Leave **Ports Mappings** empty. Coolify's proxy (Traefik or Caddy) reaches the
container over the internal Docker network, so the port doesn't need to be
published on the host.

## 3. Add a domain

In **Domains**, enter the full URL including the scheme:

```
https://video2image.example.com
```

Coolify's proxy routes this domain to port `3000` and requests a Let's Encrypt
certificate on the first deploy. Always use `https://`: the API key is sent
with every request.

If you don't have a domain yet, Coolify can generate an `sslip.io` URL for
testing. Don't use it for real API keys.

## 4. Add persistent storage

**Don't skip this step.** Without a volume, every upload, PDF and API key is
deleted on each redeploy.

Open **Persistent Storage**, click **+ Add**, choose **Volume**, and fill in:

| Field | Value |
| --- | --- |
| **Name** | `video2image-data` (any name) |
| **Destination Path** | `/app/data` |

Use a Docker volume rather than a host directory (bind mount). The container
runs as uid `1000`, and a host directory created by root isn't writable by
it. If you need a bind mount, give the host folder to uid `1000` first:

```sh
sudo chown -R 1000:1000 /path/on/host
```

## 5. Set environment variables (optional)

The image's defaults work, so this step is only needed to change something.
Add variables under **Environment Variables**:

| Variable | Default in the image | Description |
| --- | --- | --- |
| `PORT` | `3000` | Port the server listens on. If you change it, change **Ports Exposes** to match |
| `DATA_DIR` | `/app/data` | Where uploads, screenshots, PDFs and job metadata go. Keep it under the volume |
| `DB_PATH` | `$DATA_DIR/app.db` | SQLite database with API keys and the request log. Keep it under the volume, or keys are lost on redeploy |

These are runtime variables; none of them need **Build Variable** checked.

## 6. Health check

The image has its own `HEALTHCHECK`, and Coolify uses it by default, so
nothing is needed here.

If you prefer to configure it in Coolify (**Health Checks** tab), use:

| Setting | Value |
| --- | --- |
| Path | `/health` |
| Port | `3000` |
| Method | `GET` |
| Return code | `200` |

## 7. Deploy

Click **Deploy** and follow the build in the **Deployments** log. The first
build takes a minute or two while Alpine installs `ffmpeg` and ImageMagick;
later builds reuse the cached layers.

When the deployment finishes, the application status should turn
**Running (healthy)**.

## 8. Create an API key

Every `/api/*` endpoint requires an API key. Keys live in the SQLite database
on the volume, so you create them inside the running container.

Open the application's **Terminal** tab in Coolify, select the container, and
run:

```sh
bun run api-key create my-laptop
```

Copy the key it prints (it starts with `v2i_`). It's shown only once.

Other key commands:

```sh
bun run api-key list          # show keys, their prefixes and last use
bun run api-key revoke <id>   # revoke a key by its id
```

If the Terminal tab isn't available, run the same command over SSH on the
server. Find the container name with `docker ps` (Coolify names containers
after the application's UUID), then:

```sh
docker exec -it <container> bun run api-key create my-laptop
```

## 9. Check the deployment

```sh
export V2I_BASE_URL=https://video2image.example.com
export V2I_KEY=v2i_...

# Should print {"ok":true,"missing":[]}
curl $V2I_BASE_URL/health

# Should print 401: API routes need a key
curl -i $V2I_BASE_URL/api/guides

# Upload a short recording and wait for the result
curl -H "Authorization: Bearer $V2I_KEY" \
  -F video=@recording.mov \
  "$V2I_BASE_URL/api/guides?wait=true"
```

Then download the PDF from the `links.pdf` URL in the response, with the same
`Authorization` header. See [getting-started.md](getting-started.md) for the
full API walkthrough.

## Updating

Push to the deployed branch and click **Redeploy**. To deploy on every push
instead, turn on **Auto Deploy** (available with the GitHub App) or add the
webhook Coolify shows under **Webhooks** to your Git provider.

Guides and API keys are kept across redeploys as long as the volume from
step 4 is attached. A guide that is still processing when the container
restarts is marked `failed`; upload it again.

## Backups

Everything is in the `/app/data` volume:

```
/app/data/
  app.db, app.db-wal, app.db-shm   SQLite: API keys and request log
  <guide id>/                      upload, screenshots, PDF and job metadata
```

Back up the volume, or take a consistent copy of the database from the
Terminal tab (the database runs in WAL mode, so don't copy `app.db` alone
while the app is running):

```sh
sqlite3 /app/data/app.db ".backup /app/data/backup.db"
```

`sqlite3` isn't installed in the image. Either run the command on the host
against the volume's directory (`docker volume inspect video2image-data` shows
its path), or stop the application and copy all three `app.db*` files.

To free space, delete old guides with `DELETE /api/guides/:id`.

## Limits to know about

- **Upload size:** Bun rejects request bodies over 128 MB by default. Compress
  long recordings first, for example
  `ffmpeg -i in.mov -vcodec libx264 -crf 28 out.mp4`.
- **Long requests:** `?wait=true` holds the connection open while the guide
  is built. For long videos, upload without `wait` and poll
  `GET /api/guides/:id` instead, so the request isn't cut off by an idle
  timeout in Bun or the proxy.
- **No queue:** jobs start as soon as they're uploaded, with no limit on how
  many run at once. Size the server for the number of concurrent uploads you
  expect; `ffmpeg` and ImageMagick are CPU- and memory-heavy. You can cap the
  container under **Resource Limits** in Coolify.
- **Key scope:** every key has full access, including deleting any guide.
  Give each client its own key so you can revoke one without affecting the
  others.

## Troubleshooting

| Problem | Likely cause and fix |
| --- | --- |
| Build fails at `bun install --frozen-lockfile` | `bun.lock` is missing or out of date. Run `bun install` locally and commit `bun.lock` |
| `/health` returns `503` with tools listed in `missing` | The image wasn't built from the `Dockerfile`. Set **Build Pack** to `Dockerfile` and redeploy |
| `502 Bad Gateway` or `no available server` | **Ports Exposes** doesn't match `PORT`, or the container is still starting or crashing. Check the application **Logs** |
| Certificate errors | DNS doesn't point at the server yet, or the domain was entered without `https://`. Fix it and redeploy |
| `401 Missing API key` / `Invalid or revoked API key` | Send `Authorization: Bearer <key>` or `X-API-Key: <key>`. Check with `bun run api-key list` |
| API keys or guides disappear after a redeploy | No persistent storage at `/app/data`, or `DATA_DIR`/`DB_PATH` point outside it (steps 4 and 5) |
| Guide fails with `EACCES` / permission denied | The storage is a host bind mount owned by root. Use a Docker volume, or `chown -R 1000:1000` the host folder |
| Upload fails with `413` or the connection drops | The file is over 128 MB, or the request timed out. Compress the video, or upload without `?wait=true` |
| Guide status is `failed` | Check `error.message` and `error.details` in `GET /api/guides/:id`. Usually the upload isn't a valid video, or the container restarted mid-job |
