// Manage API keys.
//   bun run api-key create <name>
//   bun run api-key list
//   bun run api-key revoke <id>

import { createApiKey, listApiKeys, revokeApiKey } from '../src/lib/db'

const [cmd, arg] = process.argv.slice(2)

switch (cmd) {
  case 'create': {
    if (!arg) fail('Usage: bun run api-key create <name>')
    const { key, apiKey } = createApiKey(arg)
    console.log(`Created API key #${apiKey.id} (${apiKey.name})`)
    console.log(`\n  ${key}\n`)
    console.log('Store it now: it cannot be shown again.')
    break
  }
  case 'list': {
    const keys = listApiKeys()
    if (keys.length === 0) console.log('No API keys. Create one with: bun run api-key create <name>')
    else
      console.table(
        keys.map((k) => ({
          id: k.id,
          name: k.name,
          prefix: `${k.key_prefix}…`,
          created: k.created_at,
          lastUsed: k.last_used_at ?? '-',
          status: k.revoked_at ? `revoked ${k.revoked_at}` : 'active',
        }))
      )
    break
  }
  case 'revoke': {
    const id = Number(arg)
    if (!Number.isInteger(id)) fail('Usage: bun run api-key revoke <id>')
    if (!revokeApiKey(id)) fail(`No active API key with id ${id}`)
    console.log(`Revoked API key #${id}`)
    break
  }
  default:
    fail('Usage: bun run api-key <create <name> | list | revoke <id>>')
}

function fail(msg: string): never {
  console.error(msg)
  process.exit(1)
}
