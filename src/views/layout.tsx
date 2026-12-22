import type { Context } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import type { Child, FC } from 'hono/jsx'
import type { GuideStatus } from '../lib/guides'
import type { User } from '../lib/session'

const css = `
:root {
  color-scheme: light dark;
  --bg: #f6f7f9; --panel: #fff; --text: #1c1f24; --muted: #646b76; --border: #dde1e6;
  --accent: #2f5bd3; --accent-text: #fff; --danger: #c23b3b; --ok: #237a45; --warn: #9a6a00;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #15171b; --panel: #1d2025; --text: #e6e8eb; --muted: #9aa1ab; --border: #2e333a;
    --accent: #6d8ff0; --accent-text: #0d1220; --danger: #ef7676; --ok: #5cc48a; --warn: #e0b04a;
  }
}
* { box-sizing: border-box; }
body { margin: 0; font: 15px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; background: var(--bg); color: var(--text); }
a { color: var(--accent); }
header { background: var(--panel); border-bottom: 1px solid var(--border); }
header .bar { max-width: 1040px; margin: 0 auto; padding: 0 20px; display: flex; align-items: center; gap: 20px; height: 56px; }
header .brand { font-weight: 650; color: var(--text); text-decoration: none; }
header nav { display: flex; gap: 16px; flex: 1; }
header nav a { color: var(--muted); text-decoration: none; }
header nav a[aria-current] { color: var(--text); font-weight: 600; }
header .who { color: var(--muted); font-size: 14px; display: flex; gap: 12px; align-items: center; }
main { max-width: 1040px; margin: 0 auto; padding: 28px 20px 60px; }
h1 { font-size: 22px; margin: 0 0 20px; }
h2 { font-size: 17px; margin: 0 0 14px; }
.panel { background: var(--panel); border: 1px solid var(--border); border-radius: 10px; padding: 20px; margin-bottom: 24px; }
.muted { color: var(--muted); }
.row { display: flex; gap: 12px; align-items: end; flex-wrap: wrap; }
label { display: grid; gap: 4px; font-size: 13px; color: var(--muted); }
input[type=text], input[type=email], input[type=password], input[type=number] {
  font: inherit; color: var(--text); background: var(--bg); border: 1px solid var(--border); border-radius: 6px; padding: 7px 10px; min-width: 220px;
}
input[type=number] { min-width: 0; width: 110px; }
input[type=file] { font: inherit; color: var(--text); }
button, .button {
  font: inherit; font-size: 14px; border: 1px solid var(--border); background: var(--panel); color: var(--text);
  padding: 7px 14px; border-radius: 6px; cursor: pointer; text-decoration: none; display: inline-block;
}
button.primary, .button.primary { background: var(--accent); border-color: var(--accent); color: var(--accent-text); font-weight: 600; }
button.danger { color: var(--danger); }
button.link { border: 0; background: none; padding: 0; color: var(--muted); }
form.inline { display: inline; }
table { width: 100%; border-collapse: collapse; }
th, td { text-align: left; padding: 9px 10px; border-bottom: 1px solid var(--border); vertical-align: middle; }
th { font-size: 12px; text-transform: uppercase; letter-spacing: .04em; color: var(--muted); font-weight: 600; }
tr:last-child td { border-bottom: 0; }
td.num { font-variant-numeric: tabular-nums; }
.actions { display: flex; gap: 8px; justify-content: flex-end; flex-wrap: wrap; }
.badge { display: inline-block; font-size: 12px; font-weight: 600; padding: 1px 8px; border-radius: 99px; border: 1px solid currentColor; }
.badge.completed { color: var(--ok); } .badge.failed, .badge.revoked, .badge.expired { color: var(--danger); }
.badge.queued, .badge.processing { color: var(--warn); } .badge.active { color: var(--ok); }
.notice { border-radius: 8px; padding: 12px 14px; margin-bottom: 20px; border: 1px solid var(--border); background: var(--panel); }
.notice.error { border-color: var(--danger); }
.notice.success { border-color: var(--ok); }
code, pre { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 13px; }
pre { background: var(--bg); border: 1px solid var(--border); border-radius: 6px; padding: 10px; overflow: auto; max-height: 300px; white-space: pre-wrap; }
.key { display: block; padding: 10px; background: var(--bg); border: 1px solid var(--border); border-radius: 6px; word-break: break-all; user-select: all; margin: 8px 0; }
.gallery { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 14px; }
.gallery figure { margin: 0; }
.gallery img { width: 100%; display: block; border-radius: 6px; border: 1px solid var(--border); background: var(--bg); }
.gallery figcaption { font-size: 12px; color: var(--muted); margin-top: 4px; }
.gallery .caption { font-size: 13px; margin: 4px 0 0; line-height: 1.4; }
details summary { cursor: pointer; color: var(--muted); font-size: 14px; margin-bottom: 8px; }
ol.transcript { list-style: none; margin: 0; padding: 0; display: grid; gap: 6px; max-height: 480px; overflow: auto; }
ol.transcript li { display: grid; grid-template-columns: 64px 1fr; gap: 10px; }
ol.transcript time { color: var(--muted); font-variant-numeric: tabular-nums; font-size: 13px; padding-top: 1px; }
.meta { display: flex; gap: 28px; flex-wrap: wrap; margin-bottom: 16px; }
.meta div span { display: block; font-size: 12px; color: var(--muted); }
.login { max-width: 380px; margin: 60px auto; }
.login form { display: grid; gap: 14px; }
.login input { width: 100%; }
select { font: inherit; color: var(--text); background: var(--bg); border: 1px solid var(--border); border-radius: 6px; padding: 7px 10px; }
input[type=url], input[type=search] {
  font: inherit; color: var(--text); background: var(--bg); border: 1px solid var(--border); border-radius: 6px; padding: 7px 10px; min-width: 320px;
}
.progress { display: grid; gap: 6px; margin: 4px 0 16px; }
.progress progress { width: 100%; height: 8px; accent-color: var(--accent); }
.pager { display: flex; gap: 12px; align-items: center; justify-content: flex-end; margin-top: 14px; font-size: 14px; }
.small { font-size: 13px; }
.shared-banner { color: var(--muted); font-size: 14px; margin-bottom: 16px; }
h3 { font-size: 15px; margin: 20px 0 8px; }
textarea {
  font: inherit; color: var(--text); background: var(--bg); border: 1px solid var(--border); border-radius: 6px; padding: 7px 10px; width: 100%; resize: vertical;
}
.details-form { display: grid; gap: 12px; }
.details-form input[type=text] { width: 100%; }
.description { white-space: pre-wrap; margin: 0 0 12px; }
ul.tags { list-style: none; margin: 4px 0 0; padding: 0; display: flex; flex-wrap: wrap; gap: 6px; }
ul.tags li { font-size: 12px; padding: 1px 8px; border-radius: 99px; background: var(--bg); border: 1px solid var(--border); color: var(--muted); }
ul.tags a { color: inherit; text-decoration: none; }
ul.files { margin: 0; padding-left: 20px; display: grid; gap: 4px; }
ul.files li form { margin-left: 10px; }
button.link.danger { color: var(--danger); font-size: 13px; }
.tablist { display: flex; gap: 4px; flex-wrap: wrap; border-bottom: 1px solid var(--border); margin-bottom: 20px; }
.tablist a {
  padding: 8px 14px; color: var(--muted); text-decoration: none; font-weight: 500;
  border-bottom: 2px solid transparent; margin-bottom: -1px; display: flex; gap: 6px; align-items: center;
}
.tablist a:hover { color: var(--text); }
.tablist a[aria-selected=true] { color: var(--text); border-bottom-color: var(--accent); font-weight: 600; }
.tablist a:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; border-radius: 4px; }
.tablist .count { font-size: 12px; padding: 0 7px; border-radius: 99px; background: var(--bg); border: 1px solid var(--border); font-weight: 500; }
[role=tabpanel][hidden] { display: none; }
/* The tab names the panel once tabs are working */
.tabs-ready [role=tabpanel] > h2:first-child { display: none; }
`

export function formatDate(value: string): string {
  if (!value) return '—'
  const d = new Date(value.replace(' ', 'T'))
  return Number.isNaN(d.getTime()) ? value : `${d.toISOString().slice(0, 16).replace('T', ' ')} UTC`
}

export const StatusBadge: FC<{ status: GuideStatus | 'active' | 'revoked' | 'expired' }> = ({ status }) => (
  <span class={`badge ${status}`}>{status}</span>
)

export const Notice: FC<{ kind?: 'error' | 'success'; children?: Child }> = ({ kind, children }) => (
  <div class={`notice ${kind ?? ''}`} role={kind === 'error' ? 'alert' : 'status'}>
    {children}
  </div>
)

type Section = 'guides' | 'keys' | 'webhooks'

export const Layout: FC<{
  title: string
  user?: User
  section?: Section
  /** Reload the page every N seconds (while a guide is processing). */
  refresh?: number
  /** Reload every N seconds only when JavaScript is off (pages that update themselves). */
  noscriptRefresh?: number
  /** Keep search engines out (share pages). */
  noindex?: boolean
  children?: Child
}> = ({ title, user, section, refresh, noscriptRefresh, noindex, children }) => (
  <html lang="en">
    <head>
      <meta charset="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      {refresh ? <meta http-equiv="refresh" content={String(refresh)} /> : null}
      {noscriptRefresh ? (
        <noscript>
          <meta http-equiv="refresh" content={String(noscriptRefresh)} />
        </noscript>
      ) : null}
      {noindex ? <meta name="robots" content="noindex, nofollow" /> : null}
      <title>{title} · video-2-image</title>
      <link rel="icon" href="/favicon.ico" sizes="32x32" />
      <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
      <style dangerouslySetInnerHTML={{ __html: css }} />
    </head>
    <body>
      {user ? (
        <header>
          <div class="bar">
            <a class="brand" href="/">video-2-image</a>
            <nav>
              <a href="/" aria-current={section === 'guides' ? 'page' : undefined}>Guides</a>
              <a href="/keys" aria-current={section === 'keys' ? 'page' : undefined}>API keys</a>
              <a href="/webhooks" aria-current={section === 'webhooks' ? 'page' : undefined}>Webhooks</a>
              <a href="/docs">API docs</a>
            </nav>
            <div class="who">
              <span>{user.email}</span>
              <form class="inline" method="post" action="/logout">
                <button class="link" type="submit">Sign out</button>
              </form>
            </div>
          </div>
        </header>
      ) : null}
      <main>{children}</main>
    </body>
  </html>
)

export const ErrorPage: FC<{ status: number; message: string; user?: User }> = ({ status, message, user }) => (
  <Layout title={`Error ${status}`} user={user}>
    <h1>{status === 404 ? 'Not found' : `Something went wrong (${status})`}</h1>
    <Notice kind="error">{message}</Notice>
    {user ? (
      <p>
        <a href="/">← Back to your guides</a>
      </p>
    ) : null}
  </Layout>
)

/** An HTML error response, for browser requests outside /api. */
export function htmlError(c: Context, status: number, message: string): Response | Promise<Response> {
  return c.html(<ErrorPage status={status} message={message} user={c.get('user')} />, status as ContentfulStatusCode)
}
