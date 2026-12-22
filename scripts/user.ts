// Create an account for the web UI, without opening the PocketBase dashboard.
// Needs the same POCKETBASE_URL / PB_SUPERUSER_* environment as the server.
//   bun run user create <email> [password]
//
// Without a password, one is generated and printed. That also keeps it out of
// your shell history.

import { ClientResponseError } from 'pocketbase'
import { connectPocketBase, pb } from '../src/lib/pb'

const [cmd, email, given, ...rest] = process.argv.slice(2)
if (cmd !== 'create' || !email || rest.length > 0) fail('Usage: bun run user create <email> [password]')

const password = given ?? Buffer.from(crypto.getRandomValues(new Uint8Array(15))).toString('base64url')

await connectPocketBase({ retries: 1 })
try {
  await pb.collection('users').create({ email, password, passwordConfirm: password, verified: true })
} catch (err) {
  if (!(err instanceof ClientResponseError)) throw err
  // Per-field errors, e.g. { email: { message: 'Value must be unique.' } }
  const fields = Object.entries((err.response?.data ?? {}) as Record<string, { message?: string }>)
  fail(`Could not create ${email}: ${fields.map(([f, e]) => `${f}: ${e.message}`).join(' ') || err.message}`)
}
console.log(`Created user ${email}`)
if (!given) {
  console.log(`\n  Password: ${password}\n`)
  console.log('Store it now: it cannot be shown again.')
}

function fail(msg: string): never {
  console.error(msg)
  process.exit(1)
}
