// The site icon. Public: browsers request it without credentials.

import { Hono } from 'hono'

const asset = (name: string) => Bun.file(new URL(`../assets/${name}`, import.meta.url)).arrayBuffer()
const [svg, ico] = await Promise.all([asset('favicon.svg'), asset('favicon.ico')])

const headers = (type: string) => ({ 'Content-Type': type, 'Cache-Control': 'public, max-age=86400' })

const app = new Hono()

app.get('/favicon.svg', (c) => c.body(svg, 200, headers('image/svg+xml')))
// Browsers ask for this path on pages without an icon link, such as /docs
app.get('/favicon.ico', (c) => c.body(ico, 200, headers('image/x-icon')))

export default app
