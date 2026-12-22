// Manage API keys from the command line (the web UI at /keys does the same).
// Needs the same POCKETBASE_URL / PB_SUPERUSER_* environment as the server.
//   bun run api-key create <user-email> <name> [--read-only] [--expires-days <n>]
//   bun run api-key list [user-email]
//   bun run api-key revoke <id>

import { parseArgs } from 'node:util'
import { createApiKey, keyStatus, listApiKeys, revokeApiKey } from '../src/lib/apiKeys'
import { connectPocketBase, isNotFound, pb } from '../src/lib/pb'
import { ensureCollections } from '../src/lib/schema'

const CREATE_USAGE = 'Usage: bun run api-key create <user-email> <name> [--read-only] [--expires-days <n>]'

const { positionals, values: options } = parse()
const [cmd, ...args] = positionals
const expiresInDays = Number(options['expires-days'] ?? 0)
if (!Number.isInteger(expiresInDays) || expiresInDays < 0) fail('--expires-days must be a whole number of days')

function parse() {
  try {
    return parseArgs({
      args: process.argv.slice(2),
      allowPositionals: true,
      options: { 'read-only': { type: 'boolean' }, 'expires-days': { type: 'string' } },
    })
  } catch (err) {
    fail((err as Error).message)
  }
}

await connectPocketBase({ retries: 1 })
await ensureCollections()

async function userIdFor(email: string): Promise<string> {
  try {
    return (await pb.collection('users').getFirstListItem(pb.filter('email = {:email}', { email }))).id
  } catch (err) {
    if (isNotFound(err)) fail(`No user with email ${email}. Create one first: bun run user create <email>`)
    throw err
  }
}

switch (cmd) {
  case 'create': {
    const [email, name] = args
    if (!email || !name) fail(CREATE_USAGE)
    const { key, apiKey } = await createApiKey(await userIdFor(email), name, {
      scope: options['read-only'] ? 'read' : 'full',
      expiresInDays,
    })
    console.log(`Created API key ${apiKey.id} (${apiKey.name}) for ${email}`)
    console.log(`\n  ${key}\n`)
    console.log('Store it now: it cannot be shown again.')
    break
  }
  case 'list': {
    const keys = await listApiKeys(args[0] ? await userIdFor(args[0]) : undefined)
    if (keys.length === 0) console.log('No API keys. Create one at /keys or with: bun run api-key create <user-email> <name>')
    else
      console.table(
        keys.map((k) => ({
          id: k.id,
          user: (k.expand?.user as { email?: string } | undefined)?.email ?? args[0],
          name: k.name,
          prefix: `${k.prefix}…`,
          access: k.scope === 'read' ? 'read-only' : 'full',
          created: k.created,
          expires: k.expiresAt || 'never',
          lastUsed: k.lastUsedAt || '-',
          status: k.revokedAt ? `revoked ${k.revokedAt}` : keyStatus(k),
        }))
      )
    break
  }
  case 'revoke': {
    const [id] = args
    if (!id) fail('Usage: bun run api-key revoke <id>')
    if (!(await revokeApiKey(id))) fail(`No active API key with id ${id}`)
    console.log(`Revoked API key ${id}`)
    break
  }
  default:
    fail('Usage: bun run api-key <create <user-email> <name> [--read-only] [--expires-days <n>] | list [user-email] | revoke <id>>')
}

function fail(msg: string): never {
  console.error(msg)
  process.exit(1)
}
