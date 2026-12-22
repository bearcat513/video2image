// The API docs page: Swagger UI inside the web UI's layout. Public, but shows
// the usual header when the visitor is signed in.

import { SwaggerUI } from '@hono/swagger-ui'
import { Hono } from 'hono'
import { currentUser } from '../lib/session'
import type { AppEnv } from '../middleware'
import { DocsPage } from '../views/docs'

export const SPEC_PATH = '/api/openapi.json'

export const API_INFO = {
  title: 'video-2-image API',
  version: '1.0.0',
  description:
    'Turn a screen recording into a process guide: screenshots every N seconds combined into a PDF, with an optional transcript.',
}

// Pinned, because the styles in views/docs.tsx override this version's own
const swagger = SwaggerUI({ url: SPEC_PATH, version: '5.36.0' })

const app = new Hono<AppEnv>()

app.get('/docs', async (c) => {
  const user = (await currentUser(c)) ?? undefined
  return c.html(<DocsPage user={user} info={API_INFO} specPath={SPEC_PATH} swagger={String(swagger)} />)
})

export default app
