/** The colors and sizes everything else uses, for light and dark. */
export const theme = `
:root {
  color-scheme: light dark;
  --bg: #f4f6f9; --panel: #fff; --field: #fff; --subtle: #f4f6fa; --text: #161a22; --muted: #5d6675;
  --border: #e1e5ec; --border-strong: #c9d0db;
  --accent: #2f5bd3; --accent-hover: #254bb3; --accent-text: #fff;
  --danger: #b93232; --ok: #1d7340; --warn: #8a5c00;
  --shadow: 0 1px 2px rgb(22 32 56 / .05), 0 6px 20px -10px rgb(22 32 56 / .12);
  --radius: 14px; --radius-sm: 8px;
  --mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #101319; --panel: #181c24; --field: #12161d; --subtle: #1f242e; --text: #e7eaf0; --muted: #9ba5b5;
    --border: #282e3a; --border-strong: #3b4454;
    --accent: #86a4f7; --accent-hover: #a0b8fa; --accent-text: #0d1428;
    --danger: #f28585; --ok: #63cb91; --warn: #e4b551;
    --shadow: none;
  }
}
`

/** The web UI's rules, without the theme they need. */
export const rules = `
/* Base */
* { box-sizing: border-box; }
body {
  margin: 0; font: 15px/1.55 system-ui, -apple-system, "Segoe UI", sans-serif;
  background: var(--bg); color: var(--text); -webkit-font-smoothing: antialiased;
}
main { max-width: 1120px; margin: 0 auto; padding: 36px 24px 72px; }
a { color: var(--accent); text-underline-offset: 3px; }
a:hover { color: var(--accent-hover); }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
h1 { font-size: 28px; line-height: 1.2; font-weight: 680; letter-spacing: -.022em; margin: 0 0 24px; overflow-wrap: anywhere; text-wrap: balance; }
h2 { font-size: 17px; line-height: 1.3; font-weight: 640; letter-spacing: -.01em; margin: 0 0 16px; }
h3 { font-size: 15px; font-weight: 640; margin: 0 0 10px; }
.muted { color: var(--muted); }
.small { font-size: 13px; }
.hint { color: var(--muted); font-size: 14px; max-width: 76ch; margin: 16px 0 0; }
.back { display: inline-block; margin-bottom: 12px; font-size: 14px; color: var(--muted); text-decoration: none; }
.back:hover { color: var(--text); }

/* Header */
header { position: sticky; top: 0; z-index: 10; background: var(--panel); border-bottom: 1px solid var(--border); }
header .bar { max-width: 1120px; margin: 0 auto; padding: 0 24px; display: flex; align-items: center; gap: 28px; height: 60px; }
.brand { display: flex; align-items: center; gap: 10px; font-weight: 680; letter-spacing: -.01em; color: var(--text); text-decoration: none; white-space: nowrap; }
.brand:hover { color: var(--text); }
.brand img { width: 28px; height: 28px; display: block; }
header nav { display: flex; gap: 4px; flex: 1; }
header nav a { padding: 6px 12px; border-radius: var(--radius-sm); color: var(--muted); font-size: 14px; font-weight: 500; text-decoration: none; white-space: nowrap; transition: background .15s, color .15s; }
header nav a:hover { color: var(--text); background: var(--subtle); }
header nav a[aria-current] { color: var(--accent); background: color-mix(in srgb, var(--accent) 11%, transparent); font-weight: 600; }
.profile-menu { position: relative; flex: none; }
.profile-menu summary {
  display: grid; place-items: center; width: 36px; height: 36px; margin: 0; border-radius: 50%; list-style: none;
  color: var(--muted); background: var(--subtle); border: 1px solid var(--border-strong); transition: border-color .15s, color .15s;
}
.profile-menu summary::-webkit-details-marker { display: none; }
.profile-menu summary:hover, .profile-menu[open] summary { color: var(--accent); border-color: var(--accent); }
.profile-menu .menu {
  position: absolute; right: 0; top: calc(100% + 8px); z-index: 20; min-width: 220px; max-width: min(320px, calc(100vw - 32px)); padding: 6px;
  background: var(--panel); border: 1px solid var(--border-strong); border-radius: 10px; box-shadow: 0 12px 32px -8px rgb(0 0 0 / .3);
}
.profile-menu .account { display: grid; padding: 8px 10px 12px; margin-bottom: 6px; font-size: 13px; color: var(--muted); border-bottom: 1px solid var(--border); overflow-wrap: anywhere; }
.profile-menu .account strong { font-size: 14px; color: var(--text); }
.profile-menu .menu > a, .profile-menu .menu button {
  display: flex; justify-content: flex-start; align-items: center; width: 100%; height: 36px; padding: 0 10px; border: 0; border-radius: var(--radius-sm);
  background: none; color: var(--text); font-size: 14px; font-weight: 500; line-height: 1; text-decoration: none;
}
.profile-menu .menu > a:hover, .profile-menu .menu button:hover { background: var(--subtle); }
.profile-menu .menu > a[aria-current] { color: var(--accent); }

/* Panels */
.panel { background: var(--panel); border: 1px solid var(--border); border-radius: var(--radius); box-shadow: var(--shadow); padding: 24px; margin-bottom: 24px; }
.panel-head { display: flex; gap: 12px 20px; align-items: center; justify-content: space-between; flex-wrap: wrap; margin-bottom: 18px; }
.panel-head h2 { margin: 0; }
.subsection { margin-top: 28px; padding-top: 24px; border-top: 1px solid var(--border); }
.empty { padding: 40px 20px; margin: 0; text-align: center; color: var(--muted); background: var(--subtle); border-radius: 10px; }

/* Forms */
.row { display: flex; gap: 14px; align-items: end; flex-wrap: wrap; }
.row + .row { margin-top: 12px; }
.grow { flex: 1 1 260px; }
label { display: grid; gap: 6px; font-size: 13px; font-weight: 550; color: var(--text); }
input, select, textarea { font: inherit; font-size: 15px; font-weight: 400; color: var(--text); }
input:not([type=file]), select, textarea {
  background: var(--field); border: 1px solid var(--border-strong); border-radius: var(--radius-sm);
  padding: 0 12px; height: 40px; min-width: 0; width: 100%; transition: border-color .15s, box-shadow .15s;
}
textarea { height: auto; padding: 10px 12px; line-height: 1.5; resize: vertical; display: block; }
input:not([type=file]):focus, select:focus, textarea:focus {
  outline: none; border-color: var(--accent); box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 22%, transparent);
}
::placeholder { color: var(--muted); opacity: .85; }
input[type=file] {
  width: 100%; padding: 12px; font-size: 14px; color: var(--muted); cursor: pointer;
  background: var(--subtle); border: 1.5px dashed var(--border-strong); border-radius: 10px; transition: border-color .15s, background .15s;
}
input[type=file].drop { padding: 30px 24px; }
input[type=file]:hover, input[type=file].over { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 7%, var(--panel)); }
input[type=file]::file-selector-button {
  font: inherit; font-weight: 550; margin-right: 14px; padding: 7px 14px; cursor: pointer;
  color: var(--text); background: var(--panel); border: 1px solid var(--border-strong); border-radius: var(--radius-sm);
}
form.inline { display: inline; }
.upload { display: grid; gap: 18px; }
.details-form { display: grid; gap: 16px; }
.profile-form { display: grid; gap: 16px; max-width: 420px; }
.profile-form button { justify-self: start; }
.search { display: flex; gap: 8px; align-items: center; flex: 0 1 440px; }

/* Buttons */
button, .button {
  font: inherit; font-size: 14px; font-weight: 550; line-height: 1; white-space: nowrap;
  display: inline-flex; align-items: center; justify-content: center; height: 40px; padding: 0 16px;
  color: var(--text); background: var(--panel); border: 1px solid var(--border-strong); border-radius: var(--radius-sm);
  cursor: pointer; text-decoration: none; transition: background .15s, border-color .15s, color .15s;
}
button:hover, .button:hover { color: var(--text); background: var(--subtle); }
button.primary, .button.primary { background: var(--accent); border-color: var(--accent); color: var(--accent-text); font-weight: 600; }
button.primary:hover, .button.primary:hover { background: var(--accent-hover); border-color: var(--accent-hover); color: var(--accent-text); }
button.danger, button.danger:hover { color: var(--danger); }
button.danger:hover { background: color-mix(in srgb, var(--danger) 9%, var(--panel)); border-color: var(--danger); }
button:disabled { opacity: .5; cursor: not-allowed; }
button.link { height: auto; border: 0; background: none; padding: 0; color: var(--muted); font-size: 13px; }
button.link:hover { color: var(--text); text-decoration: underline; }
button.link.danger { color: var(--danger); }
.actions { display: flex; gap: 8px; justify-content: flex-end; flex-wrap: wrap; }
.actions.start { justify-content: flex-start; }
.actions .end { margin-left: auto; }
td .button, td button { height: 32px; padding: 0 12px; font-size: 13px; }

/* Tables */
.table-wrap { overflow-x: auto; margin: 0 -24px -24px; }
.hint + .table-wrap { margin-top: 20px; }
table { width: 100%; border-collapse: collapse; font-size: 14px; }
th, td { text-align: left; padding: 13px 12px; border-top: 1px solid var(--border); vertical-align: middle; }
th { padding: 9px 12px; font-size: 13px; font-weight: 550; color: var(--muted); background: var(--subtle); white-space: nowrap; }
th:first-child, td:first-child { padding-left: 24px; }
th:last-child, td:last-child { padding-right: 24px; }
tbody tr { transition: background .15s; }
tbody tr:hover { background: color-mix(in srgb, var(--subtle) 60%, transparent); }
td .actions { flex-wrap: nowrap; }
td.num { font-variant-numeric: tabular-nums; }
td.date { white-space: nowrap; color: var(--muted); font-size: 13px; font-variant-numeric: tabular-nums; }
td .name { font-size: 15px; font-weight: 600; color: var(--text); text-decoration: none; overflow-wrap: anywhere; }
td .name:hover { color: var(--accent); text-decoration: underline; }
.pager { display: flex; gap: 16px; align-items: center; justify-content: flex-end; margin: 24px -24px -24px; padding: 14px 24px; border-top: 1px solid var(--border); font-size: 14px; }

/* Status */
.badge { display: inline-flex; align-items: center; gap: 6px; font-size: 13px; font-weight: 600; line-height: 1; padding: 5px 10px; border-radius: 99px; white-space: nowrap; text-transform: capitalize; color: var(--muted); background: color-mix(in srgb, currentColor 12%, transparent); }
.badge::before { content: ""; width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
.badge.completed, .badge.active { color: var(--ok); }
.badge.failed, .badge.revoked, .badge.expired { color: var(--danger); }
.badge.queued, .badge.processing { color: var(--warn); }
.badge.processing::before { animation: pulse 1.4s ease-in-out infinite; }
@keyframes pulse { 50% { opacity: .25; } }
.notice { border-radius: 10px; padding: 14px 16px; margin-bottom: 20px; border: 1px solid var(--border); background: var(--panel); overflow-wrap: anywhere; }
.notice.error { border-color: color-mix(in srgb, var(--danger) 40%, transparent); background: color-mix(in srgb, var(--danger) 8%, var(--panel)); }
.notice.success { border-color: color-mix(in srgb, var(--ok) 40%, transparent); background: color-mix(in srgb, var(--ok) 8%, var(--panel)); }
.progress { display: grid; gap: 10px; margin: 0 0 20px; font-weight: 550; font-variant-numeric: tabular-nums; }
.progress progress { width: 100%; height: 8px; accent-color: var(--accent); }
/* Without a value the browser's own moving bar is kept */
.progress progress[value] { appearance: none; border: 0; border-radius: 99px; overflow: hidden; background: var(--border); }
.progress progress[value]::-webkit-progress-bar { background: var(--border); }
.progress progress[value]::-webkit-progress-value { background: var(--accent); border-radius: 99px; transition: width .3s; }
.progress progress[value]::-moz-progress-bar { background: var(--accent); border-radius: 99px; }

/* Code */
code, pre { font-family: var(--mono); font-size: 13px; }
p code, .notice code { padding: 2px 5px; border-radius: 5px; background: var(--subtle); overflow-wrap: anywhere; }
pre { background: var(--subtle); border: 1px solid var(--border); border-radius: 10px; padding: 16px; margin: 12px 0; overflow: auto; max-height: 340px; line-height: 1.6; white-space: pre-wrap; }
code.key, .notice code.key { display: block; padding: 12px 14px; background: var(--field); border: 1px solid var(--border-strong); border-radius: var(--radius-sm); word-break: break-all; user-select: all; margin: 10px 0; }
td code.url { user-select: all; word-break: break-all; }

/* Guide page */
.meta { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 18px 28px; margin-bottom: 24px; padding-bottom: 24px; border-bottom: 1px solid var(--border); }
.meta div { font-weight: 550; font-variant-numeric: tabular-nums; }
.meta div > span:first-child { display: block; font-size: 13px; font-weight: 400; color: var(--muted); margin-bottom: 4px; }
.shared-banner { color: var(--muted); font-size: 14px; margin: 0 0 10px; }
.tablist { display: flex; gap: 4px; overflow-x: auto; border-bottom: 1px solid var(--border); margin-bottom: 20px; }
.tablist a { padding: 10px 14px; color: var(--muted); text-decoration: none; font-weight: 550; white-space: nowrap; border-bottom: 2px solid transparent; display: flex; gap: 8px; align-items: center; }
.tablist a:hover { color: var(--text); }
.tablist a[aria-selected=true] { color: var(--accent); border-bottom-color: var(--accent); }
.tablist a:focus-visible { outline-offset: -2px; border-radius: var(--radius-sm); }
.tablist .count { font-size: 12px; line-height: 1; padding: 4px 8px; border-radius: 99px; color: var(--muted); background: color-mix(in srgb, var(--muted) 15%, transparent); font-variant-numeric: tabular-nums; }
/* Keep the tab bar in view, below the sticky header, when a link opens a panel */
.tabs > section { scroll-margin-top: 136px; }
[role=tabpanel][hidden] { display: none; }
/* The tab names the panel once tabs are working */
.tabs-ready [role=tabpanel] > h2:first-child { display: none; }
.gallery { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 250px), 1fr)); gap: 24px 20px; }
.gallery figure { margin: 0; min-width: 0; }
.gallery figure > a { display: block; border-radius: 10px; overflow: hidden; border: 1px solid var(--border); background: var(--subtle); transition: border-color .15s, box-shadow .15s; }
.gallery figure > a:hover { border-color: var(--accent); box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 20%, transparent); }
.gallery img { width: 100%; min-height: 90px; display: block; }
.gallery figcaption { display: flex; justify-content: space-between; font-size: 13px; font-weight: 600; margin-top: 8px; font-variant-numeric: tabular-nums; }
.gallery figcaption time { font-weight: 400; color: var(--muted); }
.gallery .caption { font-size: 14px; margin: 4px 0 0; line-height: 1.5; color: var(--muted); }
details summary { cursor: pointer; color: var(--muted); font-size: 14px; margin-bottom: 10px; }
ol.transcript { list-style: none; margin: 0; padding: 0; max-height: 560px; overflow: auto; }
ol.transcript li { display: grid; grid-template-columns: 64px minmax(0, 72ch); gap: 12px; padding: 7px 10px; border-radius: var(--radius-sm); }
ol.transcript li:hover { background: var(--subtle); }
ol.transcript time { color: var(--accent); font-variant-numeric: tabular-nums; font-size: 13px; padding-top: 2px; }
.description { white-space: pre-wrap; max-width: 72ch; margin: 0 0 14px; }
ul.tags { list-style: none; margin: 6px 0 0; padding: 0; display: flex; flex-wrap: wrap; gap: 6px; }
ul.tags li { font-size: 12px; line-height: 1; padding: 5px 9px; border-radius: 6px; background: color-mix(in srgb, var(--muted) 13%, transparent); color: var(--muted); }
ul.tags a { color: inherit; text-decoration: none; }
ul.tags a:hover { color: var(--text); text-decoration: underline; }
ul.files { list-style: none; margin: 0 0 16px; padding: 0; border: 1px solid var(--border); border-radius: 10px; }
ul.files li { display: flex; justify-content: space-between; gap: 16px; align-items: center; padding: 10px 14px; overflow-wrap: anywhere; }
ul.files li + li { border-top: 1px solid var(--border); }

/* Sign in */
.login { max-width: 400px; margin: 9vh auto 0; }
.login .brand { margin-bottom: 28px; }
.login form { display: grid; gap: 18px; }
.login .hint { text-align: center; }

@media (max-width: 760px) {
  main { padding: 24px 16px 56px; }
  h1 { font-size: 24px; }
  header { position: static; }
  header .bar { height: auto; flex-wrap: wrap; gap: 8px 16px; padding: 12px 16px 8px; justify-content: space-between; }
  header nav { order: 1; flex: 1 0 100%; overflow-x: auto; margin: 0 -8px; }
  .panel { padding: 18px; }
  .table-wrap { margin: 0 -18px -18px; }
  .pager { margin: 18px -18px -18px; padding: 14px 18px; }
  th:first-child, td:first-child { padding-left: 18px; }
  th:last-child, td:last-child { padding-right: 18px; }
  .meta { justify-content: flex-start; }
  .hide-sm { display: none; }
  .search { flex: 1 1 100%; }
  .row > label { flex: 1 1 100%; }
  input, select, textarea { font-size: 16px; } /* smaller text makes iOS zoom in on focus */
}
@media (prefers-reduced-motion: reduce) { *, ::before { transition: none !important; animation: none !important; } }
`

/** The web UI's stylesheet, inlined into every page by Layout. */
export const css = theme + rules
