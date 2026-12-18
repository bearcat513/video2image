# video-2-image v2: REST API for Copilot Studio

Plan for a new project that turns video-2-image into a REST-only service used from Copilot Studio agent workflows. A user supplies a screen recording of a process demo and gets back a step-by-step process guide. Copilot does the writing, so the service needs no AI provider of its own.

## Goal

1. A user, in a Copilot Studio agent (Teams / M365 Copilot), points at a process-demo video.
2. The service does the media work: probes the video, picks one screenshot per step, and transcribes the narration.
3. The agent's generative AI writes the step titles and instructions from that material.
4. The service builds the final document (Word .docx, with PDF optional), and a flow saves it to SharePoint/OneDrive.

Split of responsibilities:

| Concern | Owner |
|---|---|
| Video download, probing, screenshots, scene detection, transcription | **v2 API** (ffmpeg, whisper.cpp; no AI tokens) |
| Writing step titles and instructions | **Copilot Studio** (prompt / generative step) |
| Building the .docx/PDF with screenshots | **v2 API** |
| Storing the finished guide and sharing it | **SharePoint/OneDrive** via Power Automate |
| Auth, who can use it | Entra ID (API key to start) |

## Verify first (blocking assumptions)

These are Microsoft-side facts that shape the design. Check them against current docs and your tenant before building:

- [ ] **Cost model.** Copilot Studio generative features use **Copilot Credits** (message capacity) from a tenant license or pay-as-you-go, unless your users' M365 Copilot licenses cover agent use. So "Copilot as the AI provider" is still metered, just not per token on your own bill. Find out what one guide (a large prompt, possibly with images) costs in your licensing setup.
- [ ] **Prompt input limits.** The maximum input size for a Copilot Studio / AI Builder prompt, and whether it accepts images and how many. This sets how much transcript and how many screenshots one call can take, and whether you need to batch.
- [ ] **Connector limits.** Request/response size limits and the timeout for custom connector / REST API tool calls. Assume small payloads and short timeouts, which is why everything below is async and URL-based.
- [ ] **OpenAPI version.** Power Platform custom connectors have historically needed **OpenAPI 2.0 (Swagger)**. Check whether Copilot Studio's REST API tool accepts 3.x. Hono's zod-openapi generates 3.x.
- [ ] **File handoff.** How the agent/flow gets the video to the API: a SharePoint/OneDrive sharing or download link, or file content through Power Automate. Check how long links last and the size limits.

## Architecture

```
Copilot Studio agent ──(custom connector, OpenAPI)──> v2 API (Hono on Bun)
        │                                              │  ├─ job queue (one worker)
        │                                              │  ├─ ffmpeg / whisper.cpp / docx builder
        │                                              │  └─ PocketBase (SQLite) + local disk, short retention
        └─ Power Automate flow ── saves .docx ──> SharePoint / OneDrive
```

The flow is asynchronous end to end. Connector calls must return quickly, so long work runs as a job:

1. `POST /api/guides` with a `videoUrl` returns `202` and `{ id, status: "queued" }`.
2. The agent polls `GET /api/guides/{id}` (or a flow is triggered by the completion webhook).
3. When `status = "ready_for_text"`, the agent reads `GET /api/guides/{id}/steps`.
4. The agent writes instructions and sends them back with `POST /api/guides/{id}/document`.
5. The agent/flow downloads `GET /api/guides/{id}/document.docx` and saves it to SharePoint.

## API design (proposed)

| Method & path | Purpose |
|---|---|
| `POST /api/guides` | Start a job. Body: `{ videoUrl, interval?, mode?: "scenes" \| "interval", language?, callbackUrl? }`. Returns 202. |
| `GET /api/guides/{id}` | Status, progress, error, timestamps, expiry. |
| `GET /api/guides/{id}/steps` | Structured material for the AI (see below). |
| `GET /api/guides/{id}/frames/{n}` | One screenshot. Accepts a short-lived signed URL, so prompts/flows can fetch it without the API key. |
| `POST /api/guides/{id}/document` | The agent's written steps. Builds the .docx (and optional PDF). |
| `GET /api/guides/{id}/document.docx` | The finished document. Also `.pdf` if kept. |
| `GET /api/guides/{id}/transcript?format=txt\|srt\|vtt` | Keep, useful for agents. |
| `DELETE /api/guides/{id}` | Delete now instead of waiting for expiry. |
| `GET /api/openapi.json` (3.x) and `/api/swagger.json` (2.0) | Specs, with the 2.0 one for the connector if needed. |

`steps` response shape (keep it compact; it goes into a prompt):

```json
{
  "id": "abc123",
  "video": { "name": "Expense approval.mp4", "durationSeconds": 3420 },
  "steps": [
    {
      "index": 1,
      "start": 12.0,
      "end": 41.5,
      "screenshotUrl": "https://…/frames/1?sig=…&exp=…",
      "transcript": "First open the expenses app and click New report…"
    }
  ]
}
```

`document` request shape (what the agent sends back):

```json
{
  "title": "How to approve an expense report",
  "summary": "…",
  "steps": [
    { "index": 1, "title": "Open a new report", "instructions": "…", "keepScreenshot": true }
  ]
}
```

Write operation descriptions and parameter descriptions with care. Copilot Studio's orchestrator uses them to decide when and how to call each operation.

## Things to change from v1

### 1. Take a video URL, not an upload (highest priority)
- v1 accepts multipart uploads up to 512 MB and holds them in memory at about 3× their size. On a 2 GB Docker VM, the kernel kills the process for running out of memory partway through the upload, and the client sees `ERR_EMPTY_RESPONSE`.
- v2: `videoUrl` input. **Stream the download straight to disk** (`fetch` → `Bun.write(path, response)`), never buffering the whole file. Enforce a maximum size from `Content-Length` and while streaming.
- Protect against SSRF: allow only HTTPS, allowlist hosts (`*.sharepoint.com`, `*.blob.core.windows.net`, …), block private IP addresses, limit redirects. v1's `webhookUrlProblem` / `ALLOW_PRIVATE` logic is a starting point.
- If direct uploads are kept at all, stream the request body to disk too instead of reading the form into memory.

### 2. Pick screenshots by scene change, not only a fixed interval
- A 57-minute video at 20 s gives 171 screenshots: too many for one prompt, and mostly duplicates in a screen recording.
- Use ffmpeg scene detection (`select='gt(scene,0.3)'`, tuned) and/or a perceptual-hash dedupe of interval frames, with a minimum gap between steps and a maximum count.
- Group transcript segments by step (v1's `segmentsByFrame` in `src/lib/transcribe.ts` already does this for fixed intervals; generalize it to variable step boundaries).

### 3. The service produces structured data; Copilot writes the text
- v1's main output is a PDF of screenshots. v2's main output is the `steps` JSON above.
- Keep prompts mostly text: send transcript text per step, and send images only if the prompt supports them and it's worth the cost.
- For long videos, let the agent work in batches (`?from=&to=` on `/steps`) if prompt limits require it.

### 4. Build the document in the service: Word first
- M365 users expect .docx. Build it in the service from the agent's text plus the screenshots (e.g. the `docx` npm package).
- PDF is optional. v1's ImageMagick/qpdf PDF path (`framesToPdf`) can be reused or dropped.
- Downscale/compress screenshots for the document (JPEG/WebP, max width ~1600 px) to keep files small enough for flows.

### 5. Short retention instead of long-term storage
- The finished document lives in SharePoint, so the service only keeps files until the agent picks them up.
- Delete each guide's files automatically after a set time (env var, e.g. `GUIDE_TTL_HOURS=72`), and right after a successful `document` download if configured.
- This removes the need for S3, Hetzner Object Storage, Azure Blob or s3proxy. A VM with a modest disk is enough.
- Add a disk-space guard: refuse new jobs (503 with a clear message) when free space in the work directory is below a threshold.

### 6. Auth
- Start: API keys (reuse v1 `src/lib/apiKeys.ts`: hashed keys, bearer auth). Copilot Studio connectors support API key auth.
- Later: Entra ID OAuth on the connector. Validate the JWTs in the API (audience, issuer, tenant) so jobs belong to real users and access can be audited.

### 7. Status and notifications
- Polling `GET /api/guides/{id}` is the main path. Include `retryAfterSeconds` and a progress percent.
- Keep the signed completion webhook (v1 `src/lib/webhooks.ts`) for Power Automate "When an HTTP request is received" triggers.
- Drop SSE (`/events`). Connectors can't use it.

### 8. Remove the web UI
- Drop `src/routes/web.tsx`, `src/views/`, sessions, share links and favicons.
- Keep `/docs` (Swagger UI) for developers, and `/health`.
- Keep a minimal admin path (PocketBase dashboard, or a CLI script) for creating and revoking API keys.

### 9. OpenAPI for the connector
- Generate a 2.0 spec if required (convert from 3.x at build time, or maintain a small hand-written one for the operations the agent uses).
- Give every operation an `operationId`, a summary, and descriptions written for the orchestrator.
- Keep response schemas flat and small. Avoid `oneOf`/`anyOf` that connector import may not handle.

## Reuse from v1

| v1 module | Use in v2 |
|---|---|
| `src/lib/media.ts`: `probeVideo`, `extractFrames`, `extractAudio`, `hasAudio`, `run`/`CommandError`, `missingDependencies` | Reuse. Add scene detection. |
| `src/lib/transcribe.ts`: `transcribe`, `segmentsByFrame`, `formatTimestamp` | Reuse. Generalize segment grouping. |
| `src/lib/queue.ts`: single-worker queue, `startQueue`, `kickQueue`, `queuePositions` | Reuse. Add recovery of jobs interrupted by a crash or restart. |
| `src/lib/webhooks.ts`: HMAC signing, URL checks | Reuse. |
| `src/lib/apiKeys.ts` | Reuse. |
| `src/lib/limits.ts`: `envInt`, rate limits, `MAX_FRAMES` | Reuse. Replace upload limits with download limits. |
| `src/lib/requestLog.ts` | Keep. Useful for auditing connector calls. |
| `src/lib/schema.ts` (PocketBase collections) | Simplify: `guides` (status, steps JSON, expiry), `api_keys`, `request_log`. |
| `src/lib/zip.ts`, share links, views, sessions | Drop. |

## Hosting (Azure)

- **Use a VM, not Container Apps.** PocketBase uses SQLite and needs a local disk (Container Apps only offers Azure Files, a network share, which is unsafe for SQLite). The job queue runs in one process. And whisper/ffmpeg need predictable memory and CPU.
- Size: at least **8 GB of memory**, e.g. B2ms. Use 4 vCPUs (B4ms / D4s_v5) if transcription time matters; whisper.cpp uses all cores.
- Premium SSD data disk for PocketBase data and work folders. Retention keeps it small.
- Caddy in front for HTTPS. Set `TRUST_PROXY=true`. Open only 80/443 publicly. Keep PocketBase's port (8090) private and restrict SSH to your IP.
- The API must be reachable over public HTTPS from Microsoft's cloud (or through an on-premises data gateway).
- Backups: Azure Backup or disk snapshots. The data is short-lived, so this mostly protects the config and API keys.

## Lessons from v1 to carry over

- **Out-of-memory crashes look like network errors.** When the process is killed, the client sees an empty response, not an error. Keep the peak memory per job well below the host's limit, set container memory limits, and log `dmesg`/OOM events.
- **Docker Desktop's default 2 GB VM is too small** for local testing with large videos. Use 4–6 GB.
- **Surface the real storage error.** v1's "file storage rejected it" message hid a misconfigured bucket/endpoint (the bucket name was set to a hostname, and the region didn't match the endpoint). Log the underlying error and expose a storage self-test on `/health`.
- **Test fixtures:** v1 `testing-content/` has 50/100/250/512 MB `.mp4`/`.mov` files (1080p30 synthetic test pattern with noise + a test tone). Regenerate them with ffmpeg rather than committing them.

## Suggested order of work

1. **Core pipeline:** `POST /api/guides` with `videoUrl` (streamed download, SSRF checks, size limits) → probe → scene-based screenshots → transcription → `GET /steps`. Retention cleanup and a disk-space guard.
2. **Document builder:** `POST /document` → .docx with screenshots → `GET /document.docx`.
3. **Connector:** OpenAPI 2.0 spec, custom connector in Copilot Studio with API key auth, an end-to-end test with polling.
4. **Agent:** prompt design for turning `steps` into instructions (consistent style, numbered actions, UI element names in bold), batching for long videos, and a flow that saves the result to SharePoint.
5. **Hardening:** Entra ID auth, per-user rate limits, recovery of interrupted jobs, metrics/logging, container memory limits.

## Open questions

- Who are the users (one team or the whole organization), and how many videos a day? This decides whether one VM is enough.
- Must video and guide data stay in a particular region or tenant boundary (compliance)?
- Should the final document always go to the requesting user's OneDrive, or to a shared SharePoint library?
- Languages other than English? This affects the whisper model choice (`ggml-base.en` is English-only).
- Is narration always present? If not, the agent must write steps from screenshots alone, which needs prompts that accept images.
