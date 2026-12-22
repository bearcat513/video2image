# Recommendations

Where the app stands as of 22 December 2026, and what to do next, from a read
through the code. Finished items are summarized under
[Done](#done); the README describes how they work.

1. [Where things stand](#where-things-stand)
2. [Existing features to enhance](#existing-features-to-enhance)
3. [New features](#new-features)
4. [Developer experience](#developer-experience)
5. [Done](#done)

## Where things stand

| Area | Status |
| --- | --- |
| Processing: queue, retries, progress, upload checks, low memory use, also during uploads | ✅ Done |
| Leaving out repeated screenshots, and what was said in the PDF | ✅ Done |
| Pagination and search | ✅ Done |
| Request log cleanup, rate limits, storage quota, proxy handling | ✅ Done |
| Share links, and webhooks that survive a restart | ✅ Done |
| Read-only and expiring API keys | ✅ Done |
| Tests, type-check and lint | ✅ Done, but nothing runs them automatically yet |
| Editing a guide | 🟡 Partly: description, tags and related files, but not the screenshots or steps |
| Accounts and admin | 🟡 Partly: accounts can be created with a script, and storage used is shown when there's a quota; there are no invites, password resets or admin page |
| Other exports, image options | ⬜ Open |
| CI | ⬜ Open |

[`v2i_v2.md`](../v2i_v2.md) plans a separate, REST-only service for Copilot
Studio. Some of its parts now exist here and can be reused: leaving out repeated
screenshots (`src/lib/changes.ts`), speech grouped by uneven screenshot times, and
streaming the video to disk. Smaller images are in both plans too.

### If you only do five things

| # | What | Why |
| --- | --- | --- |
| 1 | [CI](#ci) | There are tests now, but they only help if they run on every push |
| 2 | [Edit a guide's steps](#edit-a-guides-steps) | A guide can't be corrected without recording again |
| 3 | [Image options on upload](#image-options-on-upload) | PNG screenshots make large PDFs and zips |
| 4 | [More export formats](#more-export-formats) | Markdown and HTML can go straight into a wiki |
| 5 | [Accounts and admin](#accounts-and-admin) | Users can't reset their own password |

---

## Existing features to enhance

### Send a webhook again

A delivery is given up after four attempts. A **Send again** button on the guide
page, and an API endpoint, would help when the receiver was down for longer.

### Tune which screenshots are dropped

`changes` mode uses fixed thresholds (`src/lib/changes.ts`), chosen by reasoning
about a 1080p screen and tested on generated videos. Try it on a range of real
recordings. Very small changes, such as a single checkbox, are likely to be
missed; a sensitivity setting could help. `MAX_FRAMES` also counts the
screenshots before repeats are dropped, so long recordings still need a larger
interval.

### Add captions to existing guides

PDFs made before captions were added have none, and there is no way to rebuild
them. Rebuilding the PDF, which editing a guide needs too, would solve both.

---

## New features

### Edit a guide's steps

**🟡 Partly done.** The owner of a completed guide can add a description, tags
and related files, in the UI and the API. Still to do:

- delete screenshots,
- add a title and a caption to each step,
- rename the guide (`PATCH /api/guides/{id}` takes only the description and
  tags),
- then rebuild the PDF.

Today the only way to change the screenshots or PDF is to upload the video
again.

### More export formats

Export a guide as Markdown or HTML: one heading per step, the screenshot, then
the transcript text. These paste well into wikis such as Confluence, Notion or
GitHub. Add them to the zip as well.

### Written step descriptions

Optionally, have a language model turn each step's transcript into a short
instruction ("Click **Settings**, then **Billing**"), with the screenshot as
context. Make it opt-in, and keep the original transcript next to it.

### Image options on upload

- Output format: JPEG or WebP instead of PNG, for much smaller PDFs and zips.
- A maximum width, to downscale 4K recordings.
- A crop region, for example to remove the browser chrome.
- Transcription language, per upload rather than only per server
  (`WHISPER_LANGUAGE`).

### Accounts and admin

- Invite links or sign-up, and password reset. PocketBase can already send
  these emails once SMTP is set up.
- An admin page with the request log and storage used per user. Users see their
  own storage when `STORAGE_QUOTA_MB` is set, but an overview still means
  reading the PocketBase dashboard.

---

## Developer experience

### Formatting

Biome only lints for now: turning on its formatter would touch most files. If you
want it, enable it in `biome.json` and commit the reformatting on its own.

### CI

Add a GitHub Actions workflow that runs `bun run check`, `bun run test:e2e` and
`docker build` on every push. Install `ffmpeg`, ImageMagick 7 and `qpdf` first, or
the tests that need them are skipped. The Docker build is slow (it compiles whisper.cpp), so cache its
layers with `docker/build-push-action` and the GitHub Actions cache.

### Check settings on startup

The numeric limits are read in one place (`envInt` in `src/lib/limits.ts`), but
the other settings use `process.env` in several files. Read them all in one
`src/config.ts` with a zod schema: required values, numbers parsed, and every
problem reported at once on startup. The README's configuration table could
then be checked against this file.

### Schema changes

`ensureCollections` adds missing fields but never changes or removes existing
ones. That's fine for now, but renaming a field or changing a limit has to be
done by hand. When that comes up, move to PocketBase's JS migrations
(`pb_migrations/`), which have a history and can be run again safely, or extend
`ensure` to update fields whose options changed.

### Logging

Replace `console.error` with structured logs, one JSON line per event, with the
guide id and step, and how long each step took. This makes performance problems
visible in production, rather than only by measuring locally.

### A typed API client

The API is defined with `@hono/zod-openapi`, so:

- `hc<typeof app>` from `hono/client` gives a typed client for scripts and
  tests at no extra cost.
- The OpenAPI document at `/api/openapi.json` can generate clients in other
  languages.

### Smaller things

- Startup warns when `qpdf` is missing, but not `ffmpeg`, `magick` or whisper.
  Print the whole `/health` result, so missing tools show up immediately rather
  than on the first upload.
- Add a `docker-compose.override.yml` example that mounts `src/` into the `app`
  container with `--hot`, for people who don't want to install ffmpeg,
  ImageMagick and whisper.cpp locally.
- Use descriptive commit messages. Recent history is all `.`, which makes
  `git log` and `git bisect` hard to use.

---

## Done

| What | How it works now |
| --- | --- |
| Processing queue | `src/lib/queue.ts` takes the oldest queued guide, `MAX_CONCURRENT_GUIDES` at a time (default 1). It assumes one app instance |
| Lower memory use while processing | Files are sent to PocketBase from disk, the PDF is built 20 screenshots at a time and joined with `qpdf`, and whisper and ImageMagick run one after the other |
| Uploads streamed to disk | `src/lib/upload.ts` writes files as they arrive, and `sendFiles` in `src/lib/pb.ts` streams them on. Two 512 MB uploads at once peak at about 170 MB |
| No repeated screenshots | `mode=changes` (preselected in the UI; the API's default is still `interval`) drops screenshots that look like the last one kept, and stores each one's time |
| Transcript in the PDF | Every page has the screenshot's number and time, and what was said, as searchable text |
| Retry failed and interrupted guides | A **Retry** button and `POST /api/guides/{id}/retry`; interrupted guides go back in the queue on startup |
| Progress | The current step and count, live on the guide page and at `GET /api/guides/{id}/events` (server-sent events) |
| Checks before processing | `ffprobe` reads the duration and size; recordings that would pass `MAX_FRAMES` are rejected with the smallest interval that works |
| Pagination and search | `?page`, `?perPage` and `?search` in the API, 25 per page in the UI; search covers the name, description and tags |
| Request log cleanup | Entries older than `REQUEST_LOG_DAYS` (default 90) are deleted daily |
| Fewer writes for API keys | `lastUsedAt` is updated at most once a minute per key |
| Stricter request handling | `TRUST_PROXY`, checked screenshot numbers, sign-in and upload rate limits, and an optional storage quota per user |
| Shared route logic | The API, web UI and share pages use the same helpers in `src/routes/shared.ts` |
| Share links | Public read-only pages at `/s/<token>`, which can expire and be revoked |
| Webhooks | A default URL per user or a `callbackUrl` per upload, signed, with three retries that survive a restart. They connect to the address that was checked |
| API key access and expiry | Read-only or full, with an optional expiry date |
| Tests and checks | `bun run check` (types, lint, unit and route tests) and `bun run test:e2e` |
| Creating users | `bun run user create <email>` |
| No lost updates | Updates of the same record run one after the other. PocketBase writes back whole records, so overlapping ones used to undo each other: a guide could lose its screenshots |
| Smaller fixes | A full disk no longer leaves a guide stuck; `APP_URL` may end in a slash; guides over 4 GB get a clear message instead of a broken zip; the PocketBase download is checked against a pinned checksum |
| Description, tags and related files | Added by the owner once a guide is completed; included in search (not the files), the zip (files only) and share pages |
| PocketBase sign-in recovery | The app signs in again and retries when PocketBase rejects its token, for example after a PocketBase restart |
