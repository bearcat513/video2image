import type { FC } from 'hono/jsx'
import type { ApiKey } from '../lib/apiKeys'
import { type Guide, isRunning } from '../lib/guides'
import { MAX_UPLOAD_BYTES, MAX_UPLOAD_MB, UPLOAD_TOO_LARGE } from '../lib/limits'
import { formatTimestamp, segmentsByFrame } from '../lib/transcribe'
import type { User } from '../lib/session'
import { formatDate, Layout, Notice, StatusBadge } from './layout'

// ------------------------------------------------------------------ sign in

export const LoginPage: FC<{ error?: string; email?: string; next?: string }> = ({ error, email, next }) => (
  <Layout title="Sign in">
    <div class="login">
      <h1>Sign in to video-2-image</h1>
      {error ? <Notice kind="error">{error}</Notice> : null}
      <div class="panel">
        <form method="post" action="/login">
          <input type="hidden" name="next" value={next ?? '/'} />
          <label>
            Email
            <input type="email" name="email" value={email ?? ''} required autofocus autocomplete="username" />
          </label>
          <label>
            Password
            <input type="password" name="password" required autocomplete="current-password" />
          </label>
          <button class="primary" type="submit">Sign in</button>
        </form>
      </div>
      <p class="muted">Accounts are created by an administrator in the PocketBase dashboard.</p>
    </div>
  </Layout>
)

// ------------------------------------------------------------------ guides

export const GuidesPage: FC<{ user: User; guides: Guide[]; error?: string }> = ({ user, guides, error }) => (
  <Layout title="Guides" user={user} section="guides" refresh={guides.some(isRunning) ? 5 : undefined}>
    <h1>Guides</h1>
    {error ? <Notice kind="error">{error}</Notice> : null}

    <section class="panel">
      <h2>Upload a screen recording</h2>
      <form method="post" action="/guides" enctype="multipart/form-data" class="row">
        <label>
          Video
          <input
            type="file"
            name="video"
            accept="video/*"
            required
            // Say so before the upload starts; the server checks again
            onchange={`this.setCustomValidity(this.files[0]?.size > ${MAX_UPLOAD_BYTES} ? ${JSON.stringify(UPLOAD_TOO_LARGE)} : ''); this.reportValidity()`}
          />
        </label>
        <label>
          Seconds between screenshots
          <input type="number" name="interval" value="2" min="0.1" max="3600" step="0.1" required />
        </label>
        <button class="primary" type="submit">Upload</button>
      </form>
      <p class="muted" style="margin:12px 0 0">
        A screenshot is taken every few seconds and the screenshots are combined into one PDF.
        Videos can be up to {MAX_UPLOAD_MB} MB.
      </p>
    </section>

    <section class="panel">
      <h2>Your guides</h2>
      {guides.length === 0 ? (
        <p class="muted">No guides yet. Upload a recording to make one.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Name</th>
              <th>Status</th>
              <th>Screenshots</th>
              <th>Created</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {guides.map((g) => (
              <tr>
                <td>
                  <a href={`/guides/${g.id}`}>{g.videoName}</a>
                </td>
                <td>
                  <StatusBadge status={g.status} />
                </td>
                <td class="num">{g.status === 'completed' ? g.frameCount : '—'}</td>
                <td class="muted">{formatDate(g.created)}</td>
                <td>
                  <div class="actions">
                    {g.status === 'completed' ? (
                      <>
                        <a class="button" href={`/guides/${g.id}/zip`} title="PDF, screenshots and transcript">Download zip</a>
                        <a class="button" href={`/guides/${g.id}/pdf?download=true`}>PDF</a>
                      </>
                    ) : null}
                    <a class="button" href={`/guides/${g.id}`}>Open</a>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  </Layout>
)

export const GuidePage: FC<{ user: User; guide: Guide }> = ({ user, guide }) => {
  const running = isRunning(guide)
  const base = `/guides/${guide.id}`
  return (
    <Layout title={guide.videoName} user={user} section="guides" refresh={running ? 3 : undefined}>
      <p>
        <a href="/">← All guides</a>
      </p>
      <h1>{guide.videoName}</h1>

      <section class="panel">
        <div class="meta">
          <div>
            <span>Status</span>
            <StatusBadge status={guide.status} />
          </div>
          <div>
            <span>Screenshot every</span>
            {guide.interval} s
          </div>
          <div>
            <span>Screenshots</span>
            {guide.status === 'completed' ? guide.frameCount : '—'}
          </div>
          <div>
            <span>Transcript</span>
            {transcriptLabel(guide)}
          </div>
          <div>
            <span>Created</span>
            {formatDate(guide.created)}
          </div>
        </div>

        {running ? (
          <p class="muted">Taking screenshots, building the PDF and transcribing the audio… this page refreshes on its own.</p>
        ) : null}
        {guide.status === 'failed' ? (
          <Notice kind="error">
            <strong>{guide.errorMessage || 'Processing failed'}</strong>
            {guide.errorDetails ? <pre>{guide.errorDetails}</pre> : null}
          </Notice>
        ) : null}

        <div class="actions" style="justify-content:flex-start">
          {guide.status === 'completed' ? (
            <>
              <a class="button primary" href={`${base}/zip`} title="PDF, screenshots and transcript">
                Download all (.zip)
              </a>
              <a class="button" href={`${base}/pdf?download=true`}>Download PDF</a>
              <a class="button" href={`${base}/pdf`} target="_blank">View PDF</a>
            </>
          ) : null}
          {guide.video ? <a class="button" href={`${base}/video`}>Download video</a> : null}
          {running ? null : (
            <form
              class="inline"
              method="post"
              action={`${base}/delete`}
              onsubmit="return confirm('Delete this guide and all its files?')"
            >
              <button class="danger" type="submit">Delete</button>
            </form>
          )}
        </div>
      </section>

      {running ? null : <TranscriptPanel guide={guide} />}

      {guide.frames.length > 0 ? (
        <section class="panel">
          <h2>Screenshots</h2>
          <div class="gallery">
            {(() => {
              const speech = segmentsByFrame(guide.transcriptSegments ?? [], guide.frames.length, guide.interval)
              return guide.frames.map((_, i) => (
                <figure>
                  <a href={`${base}/frames/${i + 1}`} target="_blank">
                    <img src={`${base}/frames/${i + 1}?thumb=true`} loading="lazy" alt={`Screenshot ${i + 1}`} />
                  </a>
                  <figcaption>
                    #{i + 1} · {formatSeconds(i * guide.interval)}
                  </figcaption>
                  {speech[i]!.length > 0 ? <p class="caption">{speech[i]!.map((s) => s.text).join(' ')}</p> : null}
                </figure>
              ))
            })()}
          </div>
        </section>
      ) : null}
    </Layout>
  )
}

function transcriptLabel(guide: Guide): string {
  switch (guide.transcriptStatus) {
    case 'completed':
      return guide.transcriptSegments?.length ? 'Ready' : 'No speech'
    case 'no_audio':
      return 'No audio'
    case 'failed':
      return 'Failed'
    default:
      return isRunning(guide) ? 'In progress' : '—'
  }
}

const TranscriptPanel: FC<{ guide: Guide }> = ({ guide }) => {
  const base = `/guides/${guide.id}`
  const segments = guide.transcriptSegments ?? []
  let body
  switch (guide.transcriptStatus) {
    case 'completed':
      body =
        segments.length === 0 ? (
          <p class="muted">No speech was detected in the recording.</p>
        ) : (
          <>
            <div class="actions" style="justify-content:flex-start;margin-bottom:14px">
              <a class="button" href={`${base}/transcript/txt`}>Text (.txt)</a>
              <a class="button" href={`${base}/transcript/srt`}>Subtitles (.srt)</a>
              <a class="button" href={`${base}/transcript/vtt`}>WebVTT (.vtt)</a>
            </div>
            <details open={segments.length <= 40}>
              <summary>
                {segments.length} {segments.length === 1 ? 'passage' : 'passages'}
              </summary>
              <ol class="transcript">
                {segments.map((s) => (
                  <li>
                    <time>{formatTimestamp(s.start)}</time>
                    <span>{s.text}</span>
                  </li>
                ))}
              </ol>
            </details>
          </>
        )
      break
    case 'no_audio':
      body = <p class="muted">The recording has no audio track, so there is nothing to transcribe.</p>
      break
    case 'failed':
      body = (
        <Notice kind="error">
          <strong>{guide.transcriptError || 'Transcription failed'}</strong>
          {guide.transcriptDetails ? <pre>{guide.transcriptDetails}</pre> : null}
          The screenshots and the PDF are not affected.
        </Notice>
      )
      break
    default:
      body = <p class="muted">This guide was made before transcription was added, so it has no transcript.</p>
  }
  return (
    <section class="panel">
      <h2>Transcript</h2>
      {body}
    </section>
  )
}

function formatSeconds(total: number): string {
  const m = Math.floor(total / 60)
  const s = Math.round((total % 60) * 10) / 10
  return `${m}:${s < 10 ? '0' : ''}${s}`
}

// ------------------------------------------------------------------ API keys

export const KeysPage: FC<{
  user: User
  keys: ApiKey[]
  created?: { key: string; name: string }
  error?: string
}> = ({ user, keys, created, error }) => (
  <Layout title="API keys" user={user} section="keys">
    <h1>API keys</h1>
    {error ? <Notice kind="error">{error}</Notice> : null}
    {created ? (
      <Notice kind="success">
        <strong>Created “{created.name}”.</strong> Copy the key now: it can't be shown again.
        <code class="key">{created.key}</code>
        Send it as <code>Authorization: Bearer &lt;key&gt;</code> or <code>X-API-Key: &lt;key&gt;</code>.
      </Notice>
    ) : null}

    <section class="panel">
      <h2>Create a key</h2>
      <form method="post" action="/keys" class="row">
        <label>
          Name
          <input type="text" name="name" required maxlength={100} placeholder="e.g. my-laptop" />
        </label>
        <button class="primary" type="submit">Create key</button>
      </form>
      <p class="muted" style="margin:12px 0 0">
        A key gives access to your guides through the <a href="/api">REST API</a>. Give each client its own
        key so you can revoke one without affecting the others.
      </p>
    </section>

    <section class="panel">
      <h2>Your keys</h2>
      {keys.length === 0 ? (
        <p class="muted">No API keys yet.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Name</th>
              <th>Key</th>
              <th>Created</th>
              <th>Last used</th>
              <th>Status</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {keys.map((k) => (
              <tr>
                <td>{k.name}</td>
                <td>
                  <code>{k.prefix}…</code>
                </td>
                <td class="muted">{formatDate(k.created)}</td>
                <td class="muted">{k.lastUsedAt ? formatDate(k.lastUsedAt) : 'never'}</td>
                <td>
                  <StatusBadge status={k.revokedAt ? 'revoked' : 'active'} />
                </td>
                <td>
                  <div class="actions">
                    {k.revokedAt ? null : (
                      <form
                        class="inline"
                        method="post"
                        action={`/keys/${k.id}/revoke`}
                        onsubmit="return confirm('Revoke this key? Clients using it stop working immediately.')"
                      >
                        <button class="danger" type="submit">Revoke</button>
                      </form>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  </Layout>
)
