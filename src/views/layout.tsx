import type { Context } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import type { Child, FC } from 'hono/jsx'
import type { GuideStatus } from '../lib/guides'
import type { User } from '../lib/session'
import { css } from './styles'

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

/** The logo and name, linking home. */
export const Brand: FC = () => (
  <a class="brand" href="/">
    <img src="/favicon.svg" alt="" width="28" height="28" />
    video-2-image
  </a>
)

type Section = 'guides' | 'keys' | 'webhooks' | 'docs' | 'profile'

/** The profile icon in the header, opening a menu with the account and sign out. */
const ProfileMenu: FC<{ user: User; current: boolean }> = ({ user, current }) => (
  <details class="profile-menu" id="profile-menu">
    <summary aria-label="Your account" title="Your account">
      <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
        <circle cx="12" cy="8" r="4" />
        <path d="M4.5 20.5c.8-3.8 3.7-6 7.5-6s6.7 2.2 7.5 6" />
      </svg>
    </summary>
    <div class="menu">
      <div class="account">
        {user.name ? <strong>{user.name}</strong> : null}
        <span>{user.email}</span>
      </div>
      <a href="/profile" aria-current={current ? 'page' : undefined}>Profile</a>
      <form method="post" action="/logout">
        <button type="submit">Sign out</button>
      </form>
    </div>
    <script dangerouslySetInnerHTML={{ __html: profileMenuScript }} />
  </details>
)

// The menu opens without JavaScript; this closes it on Escape or a click elsewhere
const profileMenuScript = `
(() => {
  const menu = document.getElementById('profile-menu');
  document.addEventListener('click', (e) => { if (!menu.contains(e.target)) menu.open = false; });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !menu.open) return;
    menu.open = false;
    menu.querySelector('summary').focus();
  });
})();
`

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
  /** Replaces the default stylesheet (the API docs page). */
  styles?: string
  children?: Child
}> = ({ title, user, section, refresh, noscriptRefresh, noindex, styles = css, children }) => (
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
      <style dangerouslySetInnerHTML={{ __html: styles }} />
    </head>
    <body>
      {user || section === 'docs' ? (
        <header>
          <div class="bar">
            <Brand />
            <nav aria-label="Main">
              <a href="/" aria-current={section === 'guides' ? 'page' : undefined}>Guides</a>
              <a href="/keys" aria-current={section === 'keys' ? 'page' : undefined}>API keys</a>
              <a href="/webhooks" aria-current={section === 'webhooks' ? 'page' : undefined}>Webhooks</a>
              <a href="/docs" aria-current={section === 'docs' ? 'page' : undefined}>API docs</a>
            </nav>
            {user ? (
              <ProfileMenu user={user} current={section === 'profile'} />
            ) : (
              <a class="button" href="/login?next=%2Fdocs">Sign in</a>
            )}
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
