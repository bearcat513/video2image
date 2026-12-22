import type { Child, FC } from 'hono/jsx'
import { type ApiKey, KEY_EXPIRY_DAYS, keyStatus } from '../lib/apiKeys'
import {
  frameTimes,
  type Guide,
  type GuidePage as GuideList,
  isRunning,
  MAX_DESCRIPTION_LENGTH,
  MAX_TAG_LENGTH,
  MAX_TAGS,
  relatedFileLabel,
} from '../lib/guides'
import {
  formatBytes,
  MAX_RELATED_FILE_BYTES,
  MAX_RELATED_FILE_MB,
  MAX_RELATED_FILES,
  MAX_UPLOAD_BYTES,
  MAX_UPLOAD_MB,
  UPLOAD_TOO_LARGE,
} from '../lib/limits'
import { MAX_NAME_LENGTH, MIN_PASSWORD_LENGTH, type User } from '../lib/session'
import { isActive, SHARE_EXPIRY_DAYS, type ShareLink } from '../lib/shareLinks'
import { formatTimestamp, segmentsByFrame } from '../lib/transcribe'
import type { WebhookSettings } from '../lib/webhooks'
import { Brand, formatDate, Layout, Notice, StatusBadge } from './layout'

// ------------------------------------------------------------------ sign in

export const LoginPage: FC<{ error?: string; email?: string; next?: string }> = ({ error, email, next }) => (
  <Layout title="Sign in">
    <div class="login">
      <Brand />
      <h1>Sign in</h1>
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
      <p class="hint">Accounts are created by an administrator.</p>
    </div>
  </Layout>
)

// ------------------------------------------------------------------ guides

/** "Queued: 2 guides ahead", "Extracting screenshots: 40 of 120"... */
export function progressText(guide: Guide, queuePosition: number | null): string {
  if (guide.status === 'queued') {
    if (!queuePosition || queuePosition <= 1) return 'Queued: next to be processed'
    const ahead = queuePosition - 1
    return `Queued: ${ahead} ${ahead === 1 ? 'guide' : 'guides'} ahead`
  }
  const p = guide.progress
  if (!p) return 'Processing'
  return p.total > 0 ? `${p.step}: ${p.done} of ${p.total}` : p.step
}

function formatDuration(seconds: number): string {
  return seconds > 0 ? formatTimestamp(Math.round(seconds)) : '—'
}

export const GuidesPage: FC<{
  user: User
  guides: GuideList
  search: string
  queuePositions: Map<string, number>
  storage?: { used: number; quota: number }
  error?: string
}> = ({ user, guides, search, queuePositions, storage, error }) => {
  const pageLink = (page: number) => {
    const params = new URLSearchParams()
    if (search) params.set('q', search)
    if (page > 1) params.set('page', String(page))
    const query = params.toString()
    return query ? `/?${query}` : '/'
  }
  return (
    <Layout title="Guides" user={user} section="guides" refresh={guides.items.some(isRunning) ? 5 : undefined}>
      <h1>Guides</h1>
      {error ? <Notice kind="error">{error}</Notice> : null}

      <section class="panel">
        <h2>Upload a screen recording</h2>
        <form method="post" action="/guides" enctype="multipart/form-data" class="upload">
          <label>
            Choose a video, or drop one here
            <input
              class="drop"
              type="file"
              name="video"
              accept="video/*"
              required
              // The input is the drop area, so dropping a file works without a script
              ondragenter="this.classList.add('over')"
              ondragleave="this.classList.remove('over')"
              ondrop="this.classList.remove('over')"
              // Say so before the upload starts; the server checks again
              onchange={`this.setCustomValidity(this.files[0]?.size > ${MAX_UPLOAD_BYTES} ? ${JSON.stringify(UPLOAD_TOO_LARGE)} : ''); this.reportValidity()`}
            />
          </label>
          <div class="row">
            <label>
              Seconds between screenshots
              <input type="number" name="interval" value="2" min="0.1" max="3600" step="0.1" required />
            </label>
            <label>
              Screenshots to keep
              <select name="mode">
                <option value="changes" selected>Only screenshots where something changed</option>
                <option value="interval">Every screenshot</option>
              </select>
            </label>
            <button class="primary" type="submit">Upload</button>
          </div>
        </form>
        <p class="hint">
          A screenshot is taken every few seconds, and the screenshots are combined into one PDF with what was said under each.
          Videos can be up to {MAX_UPLOAD_MB} MB.
          {storage ? ` You are using ${formatBytes(storage.used)} of your ${formatBytes(storage.quota)} of storage.` : ''}
        </p>
      </section>

      <section class="panel">
        <div class="panel-head">
          <h2>Your guides</h2>
          <form method="get" action="/" class="search" role="search">
            <input
              type="search"
              name="q"
              value={search}
              placeholder="Search by name, description or tag"
              aria-label="Search by name, description or tag"
            />
            <button type="submit">Search</button>
            {search ? <a href="/" class="small">Clear</a> : null}
          </form>
        </div>
        {guides.items.length === 0 ? (
          <p class="empty">{search ? `No guides match “${search}”.` : 'No guides yet. Upload a recording to make one.'}</p>
        ) : (
          <>
            <div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Status</th>
                    <th class="hide-sm">Length</th>
                    <th class="hide-sm">Screenshots</th>
                    <th class="hide-sm">Created</th>
                    <th class="hide-sm"></th>
                  </tr>
                </thead>
                <tbody>
                  {guides.items.map((g) => (
                    <tr>
                      <td>
                        <a class="name" href={`/guides/${g.id}`}>{g.videoName}</a>
                        <Tags tags={g.tags} link />
                      </td>
                      <td>
                        <StatusBadge status={g.status} />
                        {isRunning(g) ? (
                          <div class="muted small">{progressText(g, queuePositions.get(g.id) ?? null)}</div>
                        ) : null}
                      </td>
                      <td class="num hide-sm">{formatDuration(g.durationSeconds)}</td>
                      <td class="num hide-sm">{g.status === 'completed' ? g.frameCount : '—'}</td>
                      <td class="date hide-sm">{formatDate(g.created)}</td>
                      <td class="hide-sm">
                        <div class="actions">
                          {g.status === 'completed' ? (
                            <>
                              <a class="button" href={`/guides/${g.id}/zip`} title="PDF, screenshots and transcript">Zip</a>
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
            </div>
            {guides.totalPages > 1 ? (
              <nav class="pager" aria-label="Pages">
                {guides.page > 1 ? <a href={pageLink(guides.page - 1)}>← Newer</a> : null}
                <span class="muted">
                  Page {guides.page} of {guides.totalPages} · {guides.totalItems} guides
                </span>
                {guides.page < guides.totalPages ? <a href={pageLink(guides.page + 1)}>Older →</a> : null}
              </nav>
            ) : null}
          </>
        )}
      </section>
    </Layout>
  )
}

/** Updates the progress text and bar from the guide's event stream, and reloads the page when it finishes. */
const liveProgressScript = `
(() => {
  const text = document.getElementById('progress-text');
  const bar = document.getElementById('progress-bar');
  const events = new EventSource(location.pathname.replace(/\\/$/, '') + '/events');
  events.addEventListener('update', (e) => {
    const g = JSON.parse(e.data);
    if (g.status === 'completed' || g.status === 'failed') {
      events.close();
      location.reload();
      return;
    }
    if (g.status === 'queued') {
      const ahead = (g.queuePosition || 1) - 1;
      text.textContent = ahead > 0 ? 'Queued: ' + ahead + (ahead === 1 ? ' guide' : ' guides') + ' ahead' : 'Queued: next to be processed';
      bar.removeAttribute('value');
      return;
    }
    const p = g.progress;
    text.textContent = !p ? 'Processing' : p.total > 0 ? p.step + ': ' + p.done + ' of ' + p.total : p.step;
    if (p && p.total > 0) { bar.max = p.total; bar.value = p.done; } else { bar.removeAttribute('value'); }
  });
})();
`

/**
 * One guide. Owners get the actions (delete, retry, share, video); visitors
 * with a share link (`shared`) get a read-only page whose files are under
 * `base` (/s/<token>).
 */
export const GuidePage: FC<{
  user?: User
  guide: Guide
  /** Where the guide's files are: /guides/<id>, or /s/<token> on a share page. */
  base: string
  shared?: boolean
  queuePosition?: number | null
  shareLinks?: { link: ShareLink; url: string }[]
  /** A share link just created, to show at the top. */
  newShareUrl?: string
  error?: string
}> = ({ user, guide, base, shared, queuePosition = null, shareLinks = [], newShareUrl, error }) => {
  const running = isRunning(guide)
  const p = guide.progress
  return (
    <Layout
      title={guide.videoName}
      user={shared ? undefined : user}
      section="guides"
      noscriptRefresh={running ? 5 : undefined}
      noindex={shared}
    >
      {shared ? (
        <p class="shared-banner">A process guide shared with you · video-2-image</p>
      ) : (
        <a class="back" href="/">← All guides</a>
      )}
      <h1>{guide.videoName}</h1>
      {error ? <Notice kind="error">{error}</Notice> : null}
      {newShareUrl ? (
        <Notice kind="success">
          <strong>Share link created.</strong> Anyone with this link can view the guide and download the PDF and zip:
          <code class="key">{newShareUrl}</code>
        </Notice>
      ) : null}

      <section class="panel">
        <div class="meta">
          {shared ? null : (
            <div>
              <span>Status</span>
              <StatusBadge status={guide.status} />
            </div>
          )}
          <div>
            <span>Length</span>
            {formatDuration(guide.durationSeconds)}
          </div>
          <div>
            <span>Screenshot every</span>
            {guide.interval} s{guide.mode === 'changes' ? ', if it changed' : ''}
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
          {!shared && guide.sizeBytes ? (
            <div>
              <span>Storage</span>
              {formatBytes(guide.sizeBytes)}
            </div>
          ) : null}
        </div>

        {running ? (
          <div class="progress" aria-live="polite">
            <span id="progress-text">{progressText(guide, queuePosition)}</span>
            {p && p.total > 0 && guide.status === 'processing' ? (
              <progress id="progress-bar" max={p.total} value={p.done} />
            ) : (
              <progress id="progress-bar" />
            )}
            <script dangerouslySetInnerHTML={{ __html: liveProgressScript }} />
          </div>
        ) : null}
        {guide.status === 'failed' ? (
          <Notice kind="error">
            <strong>{guide.errorMessage || 'Processing failed'}</strong>
            {guide.errorDetails ? <pre>{guide.errorDetails}</pre> : null}
            {guide.video ? 'The video is still stored, so you can try again without uploading it.' : null}
          </Notice>
        ) : null}
        {!shared && guide.webhookStatus === 'failed' ? (
          <Notice kind="error">
            The webhook could not be delivered{guide.callbackUrl ? ` to ${guide.callbackUrl}` : ''}: {guide.webhookError}
          </Notice>
        ) : null}

        <div class="actions start">
          {guide.status === 'completed' ? (
            <>
              <a class="button primary" href={`${base}/zip`} title="PDF, screenshots and transcript">
                Download all (.zip)
              </a>
              <a class="button" href={`${base}/pdf?download=true`}>Download PDF</a>
              <a class="button" href={`${base}/pdf`} target="_blank" rel="noopener">View PDF</a>
            </>
          ) : null}
          {!shared && guide.video ? <a class="button" href={`${base}/video`}>Download video</a> : null}
          {!shared && guide.status === 'failed' && guide.video ? (
            <form class="inline" method="post" action={`${base}/retry`}>
              <button class="primary" type="submit">Retry</button>
            </form>
          ) : null}
          {shared || running ? null : (
            <form
              class="inline end"
              method="post"
              action={`${base}/delete`}
              onsubmit="return confirm('Delete this guide, all its files and its share links?')"
            >
              <button class="danger" type="submit">Delete</button>
            </form>
          )}
        </div>
      </section>

      <Tabs
        // A share link was just made: open the Share tab, where it's listed
        initial={newShareUrl ? 'share' : undefined}
        tabs={[
          guide.status === 'completed' ? { id: 'details', label: 'Details', content: DetailsPanel({ guide, base, shared }) } : null,
          guide.frames.length > 0
            ? { id: 'screenshots', label: 'Screenshots', count: guide.frames.length, content: <ScreenshotsPanel guide={guide} base={base} /> }
            : null,
          running ? null : { id: 'transcript', label: 'Transcript', content: TranscriptPanel({ guide, base }) },
          !shared && guide.status === 'completed'
            ? {
                id: 'share',
                label: 'Share',
                count: shareLinks.filter(({ link }) => isActive(link)).length || undefined,
                content: <SharePanel guide={guide} links={shareLinks} />,
              }
            : null,
        ]}
      />
    </Layout>
  )
}

interface Tab {
  /** The id of the panel's <section>, also the URL hash that opens it. */
  id: string
  label: string
  count?: number
  content: unknown
}

/**
 * Switches between the panels with a script; without JavaScript every panel
 * is shown, one after another, and the tab bar links to each of them. The
 * URL hash (#details, #share...) says which tab is open, so links and
 * redirects can open one; otherwise `initial`, else the first.
 */
const Tabs: FC<{ tabs: (Tab | null)[]; initial?: string }> = ({ tabs, initial }) => {
  const shown = tabs.filter((t): t is Tab => t !== null && t.content != null)
  if (shown.length === 0) return null
  return (
    <div class="tabs" data-initial={initial}>
      <nav class="tablist" role="tablist" aria-label="Guide sections">
        {shown.map((t) => (
          <a role="tab" id={`tab-${t.id}`} href={`#${t.id}`} aria-controls={t.id}>
            {t.label}
            {t.count !== undefined ? <span class="count">{t.count}</span> : null}
          </a>
        ))}
      </nav>
      {shown.map((t) => t.content)}
      <script dangerouslySetInnerHTML={{ __html: tabsScript }} />
    </div>
  )
}

const tabsScript = `
(() => {
  const root = document.currentScript.parentElement;
  const tabs = [...root.querySelectorAll('[role=tab]')];
  const ids = tabs.map((t) => t.getAttribute('aria-controls'));
  const panels = ids.map((id) => document.getElementById(id));
  panels.forEach((p, i) => { p.setAttribute('role', 'tabpanel'); p.setAttribute('aria-labelledby', tabs[i].id); });
  const show = (id, focus) => {
    if (!ids.includes(id)) id = ids[0];
    tabs.forEach((t, i) => {
      const on = ids[i] === id;
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
      panels[i].hidden = !on;
      if (on && focus) t.focus();
    });
  };
  const open = (id, focus) => { history.replaceState(null, '', '#' + id); show(id, focus); };
  tabs.forEach((t, i) => {
    t.addEventListener('click', (e) => { e.preventDefault(); open(ids[i]); });
    t.addEventListener('keydown', (e) => {
      const next = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[e.key];
      if (next === undefined) return;
      e.preventDefault();
      open(ids[(next + tabs.length) % tabs.length], true);
    });
  });
  addEventListener('hashchange', () => show(location.hash.slice(1)));
  root.classList.add('tabs-ready');
  show(location.hash.slice(1) || root.dataset.initial);
})();
`

const ScreenshotsPanel: FC<{ guide: Guide; base: string }> = ({ guide, base }) => {
  const times = frameTimes(guide)
  const speech = segmentsByFrame(guide.transcriptSegments ?? [], times)
  return (
    <section class="panel" id="screenshots">
      <h2>Screenshots</h2>
      <div class="gallery">
        {guide.frames.map((_, i) => (
          <figure>
            <a href={`${base}/frames/${i + 1}`} target="_blank" rel="noopener">
              <img src={`${base}/frames/${i + 1}?thumb=true`} loading="lazy" alt={`Screenshot ${i + 1}`} />
            </a>
            <figcaption>
              #{i + 1} <time>{formatSeconds(times[i]!)}</time>
            </figcaption>
            {speech[i]!.length > 0 ? <p class="caption">{speech[i]!.map((s) => s.text).join(' ')}</p> : null}
          </figure>
        ))}
      </div>
    </section>
  )
}

/** Tags as small labels; `link` makes each one search the guides list. */
const Tags: FC<{ tags: string[] | null; link?: boolean }> = ({ tags, link }) =>
  tags?.length ? (
    <ul class="tags">
      {tags.map((t) => (
        <li>{link ? <a href={`/?q=${encodeURIComponent(t)}`}>{t}</a> : t}</li>
      ))}
    </ul>
  ) : null

/**
 * The description, tags and related files the owner adds to a completed
 * guide: editable for the owner, read-only (and only if there are any) on
 * share pages.
 */
const DetailsPanel: FC<{ guide: Guide; base: string; shared?: boolean }> = ({ guide, base, shared }) => {
  const files = guide.relatedFiles ?? []
  const tags = guide.tags ?? []
  if (shared && !guide.description && tags.length === 0 && files.length === 0) return null
  const fileList =
    files.length > 0 ? (
      <ul class="files">
        {files.map((stored) => (
          <li>
            <a href={`${base}/files/${encodeURIComponent(stored)}`}>{relatedFileLabel(stored)}</a>
            {shared ? null : (
              <form
                class="inline"
                method="post"
                action={`${base}/files/${encodeURIComponent(stored)}/delete`}
                onsubmit="return confirm('Remove this file from the guide?')"
              >
                <button class="link danger" type="submit">Remove</button>
              </form>
            )}
          </li>
        ))}
      </ul>
    ) : null

  if (shared) {
    return (
      <section class="panel" id="details">
        <h2>Details</h2>
        {guide.description ? <p class="description">{guide.description}</p> : null}
        <Tags tags={tags} />
        {files.length > 0 ? (
          <>
            <h3 class="subsection">Related files</h3>
            {fileList}
          </>
        ) : null}
      </section>
    )
  }

  const room = MAX_RELATED_FILES - files.length
  return (
    <section class="panel" id="details">
      <h2>Details</h2>
      <form method="post" action={`${base}/details`} class="details-form">
        <label>
          Description
          <textarea name="description" rows={4} maxlength={MAX_DESCRIPTION_LENGTH} placeholder="What this guide shows, who it's for…">
            {guide.description ?? ''}
          </textarea>
        </label>
        <label>
          Tags, separated by commas
          <input
            type="text"
            name="tags"
            value={tags.join(', ')}
            placeholder="e.g. onboarding, billing"
            maxlength={MAX_TAGS * (MAX_TAG_LENGTH + 2)}
          />
        </label>
        <div>
          <button class="primary" type="submit">Save details</button>
        </div>
      </form>

      <h3 class="subsection">Related files</h3>
      {fileList ?? <p class="muted">No related files yet.</p>}
      {room > 0 ? (
        <form method="post" action={`${base}/files`} enctype="multipart/form-data" class="row">
          <label class="grow">
            Add files
            <input
              type="file"
              name="files"
              multiple
              required
              onchange={`const big = [...this.files].find((f) => f.size > ${MAX_RELATED_FILE_BYTES}); this.setCustomValidity(this.files.length > ${room} ? 'This guide has room for ${room} more ${room === 1 ? 'file' : 'files'}.' : big ? big.name + ' is larger than ${MAX_RELATED_FILE_MB} MB.' : ''); this.reportValidity()`}
            />
          </label>
          <button type="submit">Upload</button>
        </form>
      ) : null}
      <p class="hint">
        Attach notes, documents or anything else that goes with this guide: up to {MAX_RELATED_FILES} files of{' '}
        {MAX_RELATED_FILE_MB} MB each. They are included in the zip, and people with a share link can see the
        description, tags and files.
      </p>
    </section>
  )
}

function expiryLabel(days: number): string {
  if (days === 0) return 'Never'
  return days === 1 ? '1 day' : `${days} days`
}

const SharePanel: FC<{ guide: Guide; links: { link: ShareLink; url: string }[] }> = ({ guide, links }) => {
  const active = links.filter(({ link }) => isActive(link))
  return (
    <section class="panel" id="share">
      <h2>Share</h2>
      <form method="post" action={`/guides/${guide.id}/share`} class="row">
        <label>
          Link expires after
          <select name="expiresInDays">
            {SHARE_EXPIRY_DAYS.map((d) => (
              <option value={String(d)} selected={d === 7}>
                {expiryLabel(d)}
              </option>
            ))}
          </select>
        </label>
        <button type="submit">Create share link</button>
      </form>
      <p class="hint">
        Anyone with a link can view the screenshots and transcript and download the PDF and zip, without signing in.
        They can't see the original video.
      </p>
      {active.length > 0 ? (
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Link</th>
                <th>Expires</th>
                <th>Last viewed</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {active.map(({ link, url }) => (
                <tr>
                  <td>
                    <code class="url">{url}</code>
                  </td>
                  <td class="date">{link.expiresAt ? formatDate(link.expiresAt) : 'never'}</td>
                  <td class="date">{link.lastViewedAt ? formatDate(link.lastViewedAt) : 'never'}</td>
                  <td>
                    <div class="actions">
                      <form
                        class="inline"
                        method="post"
                        action={`/guides/${guide.id}/share/${link.id}/revoke`}
                        onsubmit="return confirm('Revoke this link? It stops working immediately.')"
                      >
                        <button class="danger" type="submit">Revoke</button>
                      </form>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </section>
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

const TranscriptPanel: FC<{ guide: Guide; base: string }> = ({ guide, base }) => {
  const segments = guide.transcriptSegments ?? []
  let body: Child
  switch (guide.transcriptStatus) {
    case 'completed':
      body =
        segments.length === 0 ? (
          <p class="muted">No speech was detected in the recording.</p>
        ) : (
          <>
            <div class="actions start" style="margin-bottom:18px">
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
      if (guide.status === 'failed') return null
      body = <p class="muted">This guide was made before transcription was added, so it has no transcript.</p>
  }
  return (
    <section class="panel" id="transcript">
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
        <label class="grow">
          Name
          <input type="text" name="name" required maxlength={100} placeholder="e.g. my-laptop" />
        </label>
        <label>
          Access
          <select name="scope">
            <option value="full" selected>Full</option>
            <option value="read">Read-only</option>
          </select>
        </label>
        <label>
          Expires after
          <select name="expiresInDays">
            {KEY_EXPIRY_DAYS.map((d) => (
              <option value={String(d)}>{expiryLabel(d)}</option>
            ))}
          </select>
        </label>
        <button class="primary" type="submit">Create key</button>
      </form>
      <p class="hint">
        A key gives access to your guides through the <a href="/api">REST API</a>. Give each client its own
        key so you can revoke one without affecting the others. A read-only key can list and download guides, but not
        upload, change or delete them.
      </p>
    </section>

    <section class="panel">
      <h2>Your keys</h2>
      {keys.length === 0 ? (
        <p class="empty">No API keys yet.</p>
      ) : (
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Key</th>
                <th>Access</th>
                <th>Created</th>
                <th>Expires</th>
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
                  <td>{k.scope === 'read' ? 'Read-only' : 'Full'}</td>
                  <td class="date">{formatDate(k.created)}</td>
                  <td class="date">{k.expiresAt ? formatDate(k.expiresAt) : 'never'}</td>
                  <td class="date">{k.lastUsedAt ? formatDate(k.lastUsedAt) : 'never'}</td>
                  <td>
                    <StatusBadge status={keyStatus(k)} />
                  </td>
                  <td>
                    <div class="actions">
                      {keyStatus(k) !== 'active' ? null : (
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
        </div>
      )}
    </section>
  </Layout>
)

// ------------------------------------------------------------------ webhooks

const verifyExample = `import { createHmac, timingSafeEqual } from 'node:crypto'

// rawBody: the request body exactly as received, before parsing the JSON
function verify(rawBody, headers, secret) {
  const timestamp = headers['x-webhook-timestamp']
  const expected = 'sha256=' + createHmac('sha256', secret).update(\`\${timestamp}.\${rawBody}\`).digest('hex')
  const given = headers['x-webhook-signature'] ?? ''
  const fresh = Math.abs(Date.now() / 1000 - Number(timestamp)) < 300 // reject replays older than 5 minutes
  return fresh && given.length === expected.length && timingSafeEqual(Buffer.from(given), Buffer.from(expected))
}`

export const WebhooksPage: FC<{
  user: User
  settings: WebhookSettings | null
  allowPrivate: boolean
  notice?: { kind: 'error' | 'success'; text: string }
}> = ({ user, settings, allowPrivate, notice }) => (
  <Layout title="Webhooks" user={user} section="webhooks">
    <h1>Webhooks</h1>
    {notice ? <Notice kind={notice.kind}>{notice.text}</Notice> : null}

    <section class="panel">
      <h2>Default webhook</h2>
      <form method="post" action="/webhooks" class="row">
        <label class="grow">
          URL
          <input type="url" name="url" value={settings?.url ?? ''} placeholder="https://example.com/hooks/video-2-image" maxlength={2000} />
        </label>
        <button class="primary" type="submit">Save</button>
      </form>
      <form method="post" action="/webhooks/test" class="row">
        <button type="submit" disabled={!settings?.url}>Send a test event</button>
      </form>
      <p class="hint">
        When one of your guides is completed or fails, the server sends it as JSON in a POST request to this URL.
        An API upload can send its own <code>callbackUrl</code> instead. Failed deliveries are retried after 10 seconds,
        1 minute and 5 minutes. Leave the URL empty to turn the default webhook off.
        {allowPrivate ? null : ' Only public addresses are allowed: not localhost or private networks.'}
      </p>
    </section>

    <section class="panel">
      <h2>Signing secret</h2>
      {settings ? (
        <>
          <code class="key">{settings.secret}</code>
          <form
            class="inline"
            method="post"
            action="/webhooks/secret"
            onsubmit="return confirm('Make a new secret? Receivers checking the old one will reject webhooks until they are updated.')"
          >
            <button type="submit">Make a new secret</button>
          </form>
        </>
      ) : (
        <p class="muted">A secret is made when you save a URL, or when an API upload first uses <code>callbackUrl</code>.</p>
      )}
      <p class="hint">
        Every request has these headers: <code>X-Webhook-Event</code> (<code>guide.completed</code>,{' '}
        <code>guide.failed</code> or <code>ping</code>), <code>X-Webhook-Id</code> (the same on every retry),{' '}
        <code>X-Webhook-Timestamp</code> and <code>X-Webhook-Signature</code>. To check that a request came from this
        server, compute the signature yourself and compare:
      </p>
      <pre>{verifyExample}</pre>
    </section>
  </Layout>
)

// ------------------------------------------------------------------ profile

export const ProfilePage: FC<{ user: User; notice?: { kind: 'error' | 'success'; text: string } }> = ({ user, notice }) => (
  <Layout title="Profile" user={user} section="profile">
    <h1>Profile</h1>
    {notice ? <Notice kind={notice.kind}>{notice.text}</Notice> : null}

    <section class="panel">
      <h2>Your account</h2>
      <div class="meta">
        <div><span>Email</span><span>{user.email}</span></div>
        <div><span>User ID</span><code>{user.id}</code></div>
        <div><span>Email verified</span><span>{user.verified ? 'Yes' : 'No'}</span></div>
        <div><span>Created</span><span>{formatDate(user.created)}</span></div>
        <div><span>Last updated</span><span>{formatDate(user.updated)}</span></div>
      </div>
      <form method="post" action="/profile" class="profile-form">
        <label>
          Name
          <input type="text" name="name" value={user.name ?? ''} maxlength={MAX_NAME_LENGTH} autocomplete="name" />
        </label>
        <button class="primary" type="submit">Save name</button>
      </form>
    </section>

    <section class="panel">
      <h2>Change password</h2>
      <form method="post" action="/profile/password" class="profile-form">
        {/* Tells password managers which account this is */}
        <input type="email" value={user.email} autocomplete="username" readonly hidden />
        <label>
          Current password
          <input type="password" name="currentPassword" required autocomplete="current-password" />
        </label>
        <label>
          New password
          <input type="password" name="password" required minlength={MIN_PASSWORD_LENGTH} autocomplete="new-password" />
        </label>
        <label>
          Confirm new password
          <input type="password" name="passwordConfirm" required minlength={MIN_PASSWORD_LENGTH} autocomplete="new-password" />
        </label>
        <button class="primary" type="submit">Change password</button>
      </form>
      <p class="hint">This signs you out everywhere else. API keys keep working.</p>
    </section>
  </Layout>
)
