# Recommendations

Suggestions from a read through the code as of December 2026. Each item says
what to change, why, and where. Items marked **✅ Done** have been
implemented; the README describes how they work. They are grouped into three
sections:

1. [Existing features to enhance](#existing-features-to-enhance)
2. [New features](#new-features)
3. [Developer experience](#developer-experience)

## If you only do five things

| # | What | Why |
| --- | --- | --- |
| 1 | ✅ [A processing queue](#1-process-guides-through-a-queue) | Several uploads at once can run the server out of memory |
| 2 | [Tests and a `check` script](#tests) | There are no tests, lint or type-check scripts yet |
| 3 | [Drop duplicate screenshots](#drop-duplicate-screenshots) | Screen recordings are mostly still, so many screenshots are the same |
| 4 | ✅ [Retry failed guides](#3-retry-failed-and-interrupted-guides) | The video is already stored, but the only fix today is to upload it again |
| 5 | [A script to create users](#seed-and-user-scripts) | Every new setup needs a manual trip to the PocketBase dashboard |

---

## Existing features to enhance

### 1. Process guides through a queue

**✅ Done.**

`processGuide` is started with `void processGuide(...)` for each upload
(`src/routes/guides.ts`, `src/routes/web.tsx`), so the number of guides
running at once is unlimited. Each one runs ffmpeg, ImageMagick and whisper,
and ImageMagick alone can use about 750 MB for 120 screenshots. A few uploads
at the same time can get the container killed.

- Add a worker that takes the oldest `queued` guide, one at a time (or
  `MAX_CONCURRENT_GUIDES`). PocketBase already stores the status, so no new
  infrastructure is needed.
- `.md/file-upload.md` already describes this in detail and recommends building
  the queue first.

### 2. Lower memory use while saving results

**✅ Done.**

- Screenshots and the PDF are read into memory with `arrayBuffer()` before
  they are sent to PocketBase (`src/lib/guides.ts`). Send them from disk, or
  store large files in S3 as `.md/file-upload.md` proposes.
- Build the PDF in chunks of about 20 screenshots, then join the chunks
  (`magick` or `qpdf`). This keeps ImageMagick out of its disk cache for long
  recordings.
- Run whisper after the PDF rather than at the same time, or limit both
  through the queue, so their memory use doesn't add up.

### 3. Retry failed and interrupted guides

**✅ Done.**

`failInterruptedGuides` marks every unfinished guide as failed on startup. The
uploaded video is still stored, though, so:

- Put interrupted guides back in the queue instead of failing them.
- Add a **Retry** button to the guide page and `POST /api/guides/{id}/retry`.
  A retry downloads the stored video and runs `processGuide` again. This also
  helps with temporary errors such as running out of disk space.

### 4. Show progress, not just "processing"

**✅ Done.**

The guide page reloads every 3 seconds with `<meta refresh>`, and the API
client has to poll. The `step` variable in `processGuide` already knows what is
happening.

- Save the step (and screenshot n of N) to a `progress` field on the guide.
- Show it in the UI and in the API response.
- Instead of reloading the page, use server-sent events (`hono/streaming`'s
  `streamSSE`) or a small fetch loop, so the page doesn't flicker.

### 5. Check the video before processing

**✅ Done.**

`interval` can be as small as 0.001 seconds, and nothing checks how long the
video is. A one-hour recording at a 0.1-second interval would be 36,000
screenshots.

- Run `ffprobe` on the upload to get its duration and resolution.
- Reject jobs over a limit on the number of screenshots
  (`duration / interval > MAX_FRAMES`) with a clear message.
- Show the duration on the guide.

### 6. Put the transcript in the PDF

The guide page already shows each screenshot with what was said at that time
(`segmentsByFrame`), but the PDF has only the images. Draw that text under
each screenshot, with ImageMagick's `caption:` and `-append`, or by building
the PDF with a library such as `pdf-lib`. The PDF is the main thing people
share, so it should be a complete guide on its own.

### 7. Pagination and search

`listGuides` uses `getFullList`, both in the UI and in `GET /api/guides`. Add
`?page=` and `?perPage=` (PocketBase's `getList`), and search by name. Return
`totalItems` in the API.

### 8. Request log retention

**✅ Done.**

Every request, including each thumbnail, writes a row to `requests`, and
nothing ever deletes them. Add a cleanup job, for example deleting rows older
than 90 days once a day, set by `REQUEST_LOG_DAYS`.

### 9. Fewer writes when API keys are used

**✅ Done.**

`verifyApiKey` updates `lastUsedAt` on every request. Update it only when the
stored value is more than about a minute old.

### 10. Stricter request handling

**✅ Done.**

- `trackRequests` trusts `X-Forwarded-For` from any client, so anyone can fake
  the IP in the log. Only trust it behind a known proxy, for example with a
  `TRUST_PROXY` setting.
- The web route `/guides/:id/frames/:index` uses `Number()` without checking
  the result. The API route does check it, with zod; do the same in the web
  route.
- Add rate limits for `POST /login` and uploads, and a per-user storage limit.

### 11. Remove duplicated routes

**✅ Done.**

The web UI (`src/routes/web.tsx`) and the API (`src/routes/guides.ts`) each
have their own handlers for the PDF, zip, video, frames and delete, and they
already differ slightly. For example, the PDF's `download` flag defaults to
true in the API and false in the UI. Move the shared logic into one set of
helpers, as is already done for `transcriptResponse` and `startGuide`.

---

## New features

### Drop duplicate screenshots

Most screen recordings show the same screen for long stretches, so a fixed
interval produces many identical screenshots. Two options:

- **Remove duplicates:** ffmpeg's `mpdecimate` filter drops frames that barely
  differ from the one before.
- **Capture on scene change:** `select='gt(scene,0.1)'` captures a screenshot
  whenever the screen changes noticeably. Add a minimum gap between captures
  so typing doesn't produce a screenshot per keystroke.

Offer this as a `mode` option (`interval` | `changes`) on upload. Each
screenshot's real timestamp then needs to be stored (from ffmpeg's `showinfo`
output), because `timestampSeconds = i * interval` would no longer hold.

### Edit a guide

Let people:

- delete screenshots,
- add a title and a caption to each step,
- then rebuild the PDF.

Today the only way to change a guide is to record the video again.

### More export formats

Export a guide as Markdown or HTML: one heading per step, the screenshot, then
the transcript text. These paste well into wikis such as Confluence, Notion or
GitHub. Add them to the zip as well.

### Written step descriptions

Optionally, have a language model turn each step's transcript into a short
instruction ("Click **Settings**, then **Billing**"), with the screenshot as
context. Make it opt-in, and keep the original transcript next to it.

### Share links

**✅ Done.**

Add a read-only public link for a guide (a random token, which can be
revoked), so people can share guides with others who have no account.

### Webhooks

**✅ Done.**

Let users send an optional `callbackUrl` with an upload, or register one per API
key. The server then POSTs the guide to it when processing finishes or fails,
so API clients no longer need to poll.

### Image options on upload

- Output format: JPEG or WebP instead of PNG, for much smaller PDFs and zips.
- A maximum width, to downscale 4K recordings.
- A crop region, for example to remove the browser chrome.
- Transcription language, per upload rather than only per server
  (`WHISPER_LANGUAGE`).

### Accounts and admin

- Invite links or sign-up, and password reset. PocketBase can already send
  these emails once SMTP is set up.
- An admin page with the request log and storage used per user. Today this
  means reading the PocketBase dashboard.
- Rename a guide.

---

## Developer experience

### Tests

There are no tests. `bun test` needs no setup, and a lot of the code is pure
functions that are easy to test:

- **Unit tests:** `segmentsByFrame`, `formatTimestamp`, `explain`
  (`src/lib/media.ts`), `safeName`, `zipSafe`, `describeFailure`,
  `uploadFailure`, the `validationHook` output, and `zipStream` (unzip the
  result with fflate and compare).
- **Route tests:** use `app.request()` with Hono's test helpers, and mock the
  PocketBase layer: missing or invalid API key, 404 for another user's guide,
  409 for a guide that isn't finished, and validation errors.
- **End-to-end:** a 5-second sample video generated in the test with
  `ffmpeg -f lavfi -i testsrc=duration=5`, so no video needs to be committed.
  Run it against the Docker Compose PocketBase, and check that the guide ends
  up with a PDF and the expected number of screenshots.

### Scripts for checking work

Add these to `package.json`:

```json
"typecheck": "tsc --noEmit",
"lint": "biome check .",
"format": "biome format --write .",
"test": "bun test",
"check": "bun run typecheck && bun run lint && bun run test"
```

[Biome](https://biomejs.dev) handles both lint and formatting, with one config
file. Then add the `check` command to `AGENTS.md`, so coding agents can check
their work without starting the dev server, which `AGENTS.md` asks them not to
do.

### CI

Add a GitHub Actions workflow that runs `bun run check` and `docker build` on
every push. The Docker build is slow (it compiles whisper.cpp), so cache its
layers with `docker/build-push-action` and the GitHub Actions cache.

### Check settings on startup

Settings are read with `process.env` in several files. Read them all in one
`src/config.ts` with a zod schema: required values, numbers parsed, and every
problem reported at once on startup. The README's configuration table could
then be checked against this file.

### Seed and user scripts

Add `bun run user:create <email> <password>`, which uses the superuser client
the way `scripts/api-key.ts` does, and possibly `bun run seed`, which creates a
user and an API key. This replaces the "open the dashboard and add a record"
step in the README.

### Schema changes

`ensureCollections` adds missing fields but never changes or removes existing
ones. That's fine for now, but renaming a field or changing a limit has to be
done by hand. When that comes up, move to PocketBase's JS migrations
(`pb_migrations/`), which have a history and can be run again safely, or extend
`ensure` to update fields whose options changed.

### Logging

Replace `console.error` with structured logs, one JSON line per event, with the
guide id and step, and how long each step took. This makes performance problems
(see [Lower memory use](#2-lower-memory-use-while-saving-results)) visible in
production, rather than only by measuring locally.

### A typed API client

The API is defined with `@hono/zod-openapi`, so:

- `hc<typeof app>` from `hono/client` gives a typed client for scripts and
  tests at no extra cost.
- The OpenAPI document at `/api/openapi.json` can generate clients in other
  languages.

### Smaller things

- `bun run dev` assumes `ffmpeg` and `magick` are installed. Have it print the
  `/health` result on startup, so missing tools show up immediately rather
  than on the first upload.
- Add a `docker-compose.override.yml` example that mounts `src/` into the `app`
  container with `--hot`, for people who don't want to install ffmpeg,
  ImageMagick and whisper.cpp locally.
- Use descriptive commit messages. Recent history is all `.`, which makes
  `git log` and `git bisect` hard to use.
