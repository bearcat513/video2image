import type { FC } from 'hono/jsx'
import type { User } from '../lib/session'
import { Layout } from './layout'
import { rules, theme } from './styles'

// Swagger UI brings its own stylesheet. The app's element styles (button,
// input, table...) stop at its container, so the two don't mix; docsCss then
// gives Swagger UI the app's colors, using the same variables.
const pageCss = `${theme}@scope (:root) to (#swagger-ui) {${rules}}`

const docsCss = `
html.dark-mode { background: var(--bg); }
.docs-intro { max-width: 76ch; margin: -12px 0 28px; color: var(--muted); }
.docs-head { display: flex; gap: 12px 20px; align-items: flex-start; justify-content: space-between; flex-wrap: wrap; }

#swagger-ui, #swagger-ui .swagger-ui { background: none; color: var(--text); font: inherit; }
#swagger-ui .wrapper { max-width: none; padding: 0; }
/* The page has its own title, description and download button */
#swagger-ui .information-container { display: none; }
#swagger-ui :is(h2, h3, h4, h5, p, li, label, small, table, th, td, button, input, select, .btn, .opblock-summary-description, .opblock-summary-method, .opblock-title, .tab li, .parameter__name, .response-col_status, .response-col_links, .renderedMarkdown, .opblock-description-wrapper) { font-family: inherit; }
#swagger-ui :is(h2, h3, h4, h5, p, li, label, table, th, td, .opblock-tag, .opblock-summary-path, .opblock-summary-description, .opblock-title, .tab li, .parameter__name, .response-col_status, .model, .model-title, .renderedMarkdown, .json-schema-2020-12__title, .json-schema-2020-12-property, .json-schema-2020-12-keyword__name) { color: var(--text); }
#swagger-ui :is(.parameter__type, .parameter__in, .parameter__extension, .response-control-media-type__accept-message, .response-col_links, .opblock-tag small, .prop-format, .json-schema-2020-12-keyword__value, .json-schema-2020-12__attribute) { color: var(--muted); }
#swagger-ui :is(code, pre, .microlight, .opblock-summary-path, .model, .json-schema-2020-12, textarea) { font-family: var(--mono); }
#swagger-ui :is(.markdown, .renderedMarkdown) code { background: var(--subtle); color: var(--text); border-radius: 5px; padding: 2px 5px; }
#swagger-ui a:not(.nostyle) { color: var(--accent); }
#swagger-ui :focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
#swagger-ui svg { color: var(--muted); }

/* Authorize */
#swagger-ui .scheme-container { background: var(--panel); border: 1px solid var(--border); border-radius: var(--radius); box-shadow: var(--shadow); margin: 0 0 24px; padding: 16px 24px; }
#swagger-ui .schemes { align-items: center; }
#swagger-ui .schemes-server-container > label { margin: 0; }

/* Buttons and fields */
#swagger-ui .btn { display: inline-flex; align-items: center; justify-content: center; gap: 8px; min-height: 36px; padding: 0 16px; font-size: 14px; font-weight: 550; color: var(--text); background: var(--panel); border: 1px solid var(--border-strong); border-radius: var(--radius-sm); box-shadow: none; }
#swagger-ui .btn:hover { background: var(--subtle); box-shadow: none; }
#swagger-ui .btn.authorize { color: var(--accent); border-color: var(--accent); }
#swagger-ui .btn.authorize span { float: none; padding: 0; }
#swagger-ui .btn.authorize svg { color: var(--accent); }
#swagger-ui .btn.cancel { color: var(--danger); border-color: var(--danger); }
#swagger-ui .btn.execute { color: var(--accent-text); background: var(--accent); border-color: var(--accent); }
#swagger-ui .btn.execute:hover { background: var(--accent-hover); border-color: var(--accent-hover); }
#swagger-ui :is(input:not([type=checkbox], [type=radio]), select, textarea) { background-color: var(--field); color: var(--text); border: 1px solid var(--border-strong); border-radius: var(--radius-sm); box-shadow: none; }
#swagger-ui :is(input, select, textarea):focus { border-color: var(--accent) !important; outline: none; box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 22%, transparent); }

/* Operations, in the app's status colors */
#swagger-ui .opblock-tag { border-bottom-color: var(--border); font-size: 20px; font-weight: 640; letter-spacing: -.01em; }
#swagger-ui .opblock-tag:hover { background: var(--subtle); }
#swagger-ui .opblock { --method: var(--muted); background: var(--panel); border: 1px solid var(--border); border-radius: 10px; box-shadow: none; overflow: hidden; }
#swagger-ui .opblock-get { --method: var(--accent); }
#swagger-ui .opblock-post { --method: var(--ok); }
#swagger-ui :is(.opblock-put, .opblock-patch) { --method: var(--warn); }
#swagger-ui .opblock-delete { --method: var(--danger); }
#swagger-ui .opblock:hover, #swagger-ui .opblock.is-open { border-color: color-mix(in srgb, var(--method) 50%, var(--border)); }
#swagger-ui .opblock .opblock-summary { padding: 8px 12px 8px 8px; border-color: var(--border); }
#swagger-ui .opblock .opblock-summary-method { color: var(--method); background: color-mix(in srgb, var(--method) 12%, transparent); border-radius: 6px; font-size: 13px; text-shadow: none; }
#swagger-ui .opblock .opblock-summary-path { font-size: 14px; }
#swagger-ui .opblock .opblock-section-header { background: var(--subtle); border: solid var(--border); border-width: 1px 0; box-shadow: none; }
#swagger-ui .opblock .tab-header .tab-item.active h4 span::after { background: var(--method); }
#swagger-ui .opblock .opblock-body > :is(.opblock-description-wrapper, .opblock-title_normal) { border-top: 0; }
#swagger-ui table thead tr :is(td, th) { color: var(--muted); border-bottom-color: var(--border); }
#swagger-ui .parameter__name.required::after, #swagger-ui .parameter__name.required span { color: var(--danger); }
#swagger-ui .opblock-body pre.microlight { border: 1px solid var(--border); border-radius: var(--radius-sm); }

/* Schemas */
#swagger-ui section.models { background: var(--panel); border-color: var(--border); border-radius: var(--radius); }
#swagger-ui section.models.is-open h4 { border-bottom-color: var(--border); }
#swagger-ui section.models h4:hover { background: none; }
#swagger-ui :is(.model-container, .model-box, .json-schema-2020-12) { background: var(--subtle); }

/* The Authorize dialog */
#swagger-ui .dialog-ux .backdrop-ux { background: rgb(0 0 0 / .5); }
#swagger-ui .dialog-ux .modal-ux { background: var(--panel); border: 1px solid var(--border-strong); border-radius: var(--radius); max-width: min(650px, calc(100vw - 32px)); }
#swagger-ui .dialog-ux .modal-ux-header, #swagger-ui .auth-container { border-color: var(--border); }
`

// Swagger UI's dark theme is a class on <html>; follow the system like the rest of the app
const themeScript = `
(() => {
  const dark = matchMedia('(prefers-color-scheme: dark)');
  const apply = () => document.documentElement.classList.toggle('dark-mode', dark.matches);
  apply();
  dark.addEventListener('change', apply);
})();
`

export const DocsPage: FC<{
  user?: User
  info: { title: string; version: string; description: string }
  specPath: string
  /** Swagger UI's markup, from @hono/swagger-ui. */
  swagger: string
}> = ({ user, info, specPath, swagger }) => (
  <Layout title="API docs" user={user} section="docs" styles={pageCss + docsCss}>
    <script dangerouslySetInnerHTML={{ __html: themeScript }} />
    <div class="docs-head">
      <h1>{info.title}</h1>
      <a class="button" href={specPath} download="openapi.json">Download openapi.json</a>
    </div>
    <p class="docs-intro">
      {info.description} Version {info.version}.
    </p>
    <div dangerouslySetInnerHTML={{ __html: swagger }} />
  </Layout>
)
