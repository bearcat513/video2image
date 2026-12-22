// PocketBase client used by the server. It is signed in as a superuser, so it
// can read and write every collection; ownership checks happen in this app.
//
//   POCKETBASE_URL          where PocketBase listens (default http://127.0.0.1:8090)
//   PB_SUPERUSER_EMAIL      a PocketBase superuser account for this app
//   PB_SUPERUSER_PASSWORD

import PocketBase, { ClientResponseError, type SendOptions } from 'pocketbase'

export const PB_URL = (process.env.POCKETBASE_URL ?? 'http://127.0.0.1:8090').replace(/\/+$/, '')

/** A new client. Auto-cancellation is off: on a server, requests overlap. */
export function newClient(): PocketBase {
  const client = new PocketBase(PB_URL)
  client.autoCancellation(false)
  return client
}

/** The superuser client. Call connectPocketBase() once before using it. */
export const pb = newClient()

// PocketBase can invalidate the token before it expires: its entrypoint sets the
// superuser password on every start, which ends existing sessions. So on a 401,
// sign in again and retry the request once.
const send = pb.send.bind(pb)
pb.send = async <T = any>(path: string, options: SendOptions): Promise<T> => {
  // The sign-in and token refresh requests themselves
  if (path.includes('/auth-')) return send<T>(path, options)
  // Never send a request as a guest: that can return an empty list, not an error
  if (!pb.authStore.isValid) await signInAgain()
  const token = pb.authStore.token
  try {
    return await send<T>(path, options)
  } catch (err) {
    const rejected = err instanceof ClientResponseError && err.status === 401
    if (!rejected) throw err
    // Another request may have signed in again already
    if (pb.authStore.token === token || !pb.authStore.isValid) await signInAgain()
    return send<T>(path, options)
  }
}

let signingIn: Promise<void> | null = null

/** Sign in, once for all the requests that are waiting for it. */
function signInAgain(): Promise<void> {
  signingIn ??= signInSuperuser().finally(() => {
    signingIn = null
  })
  return signingIn
}

async function signInSuperuser(): Promise<void> {
  const email = process.env.PB_SUPERUSER_EMAIL
  const password = process.env.PB_SUPERUSER_PASSWORD
  if (!email || !password) {
    throw new Error('Set PB_SUPERUSER_EMAIL and PB_SUPERUSER_PASSWORD to a PocketBase superuser account')
  }
  // Refresh the token automatically when it is within 30 minutes of expiring
  await pb.collection('_superusers').authWithPassword(email, password, {
    autoRefreshThreshold: 30 * 60,
    // These options are reused to sign in again once the token has expired.
    // Without this the SDK would send the expired token along, which
    // PocketBase 0.42+ rejects with a 401, even on the sign-in endpoint.
    headers: { Authorization: '' },
  })
}

export async function connectPocketBase({ retries = 15 } = {}): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await signInSuperuser()
      return
    } catch (err) {
      // Wrong credentials won't fix themselves; a PocketBase that isn't up yet might
      const unreachable = err instanceof ClientResponseError && err.status === 0
      if (!unreachable || attempt >= retries) {
        throw new Error(`Could not sign in to PocketBase at ${PB_URL}: ${describe(err)}`)
      }
      console.warn(`PocketBase at ${PB_URL} is not reachable yet, retrying (${attempt}/${retries})`)
      await Bun.sleep(2000)
    }
  }
}

export function isNotFound(err: unknown): boolean {
  return err instanceof ClientResponseError && err.status === 404
}

function describe(err: unknown): string {
  if (err instanceof ClientResponseError) return `${err.status} ${err.message}`
  return err instanceof Error ? err.message : String(err)
}
