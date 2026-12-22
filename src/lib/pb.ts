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

const updating = new Map<string, Promise<unknown>>()

/**
 * Run updates of the same record one after the other. PocketBase reads a
 * record, changes it and writes all of it back, so when two updates overlap,
 * one undoes the other: screenshots can vanish, or a revoked key work again.
 * This relies on there being one app instance, like the queue does.
 */
export function oneAtATime<T>(recordPath: string, update: () => Promise<T>): Promise<T> {
  const before = updating.get(recordPath) ?? Promise.resolve()
  const result = before.then(update)
  const settled = result.then(
    () => {},
    () => {}
  )
  updating.set(recordPath, settled)
  void settled.then(() => {
    if (updating.get(recordPath) === settled) updating.delete(recordPath)
  })
  return result
}

// PocketBase can invalidate the token before it expires: its entrypoint sets the
// superuser password on every start, which ends existing sessions. So on a 401,
// sign in again and retry the request once.
const send = pb.send.bind(pb)
// biome-ignore lint/suspicious/noExplicitAny: the SDK's own signature
pb.send = <T = any>(path: string, options: SendOptions): Promise<T> =>
  options.method === 'PATCH' ? oneAtATime(path, () => sendSignedIn<T>(path, options)) : sendSignedIn<T>(path, options)

async function sendSignedIn<T>(path: string, options: SendOptions): Promise<T> {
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

export interface DiskFile {
  field: string
  path: string
  name: string
  type: string
}

/**
 * Create (POST) or update (PATCH) a record with files, streamed from disk. The
 * SDK can only send FormData, which reads the files into memory first.
 * Throws ClientResponseError, like the SDK.
 */
export function sendFiles<T>(method: 'POST' | 'PATCH', path: string, files: DiskFile[], fields: object = {}): Promise<T> {
  const send = () => sendMultipart<T>(method, path, files, fields)
  return method === 'PATCH' ? oneAtATime(path, send) : send()
}

async function sendMultipart<T>(method: string, path: string, files: DiskFile[], fields: object): Promise<T> {
  const url = `${PB_URL}${path}`
  for (let attempt = 1; ; attempt++) {
    if (!pb.authStore.isValid) await signInAgain()
    const token = pb.authStore.token
    const boundary = `v2i-${crypto.randomUUID()}`
    let res: Response
    let data: unknown
    try {
      res = await fetch(url, {
        method,
        headers: { Authorization: token, 'Content-Type': `multipart/form-data; boundary=${boundary}` },
        body: multipart(boundary, files, fields) as unknown as BodyInit,
        // Storing a large file (in S3, for example) can take PocketBase a while
        timeout: false,
      } as RequestInit)
      data = await res.json().catch(() => ({}))
    } catch (err) {
      throw new ClientResponseError({ url, status: 0, originalError: err })
    }
    if (res.ok) return data as T
    if (res.status !== 401 || attempt > 1) throw new ClientResponseError({ url, status: res.status, response: data })
    if (pb.authStore.token === token) await signInAgain()
  }
}

async function* multipart(boundary: string, files: DiskFile[], fields: object): AsyncGenerator<Uint8Array> {
  const text = new TextEncoder()
  // As browsers do it, so a name can't end the header early
  const quoted = (s: string) => s.replace(/"/g, '%22').replace(/\r/g, '%0D').replace(/\n/g, '%0A')
  yield text.encode(
    `--${boundary}\r\nContent-Disposition: form-data; name="@jsonPayload"\r\n\r\n${JSON.stringify(fields)}\r\n`
  )
  for (const f of files) {
    yield text.encode(
      `--${boundary}\r\nContent-Disposition: form-data; name="${quoted(f.field)}"; filename="${quoted(f.name)}"\r\n` +
        `Content-Type: ${f.type.replace(/[\r\n]/g, '') || 'application/octet-stream'}\r\n\r\n`
    )
    yield* Bun.file(f.path).stream() as unknown as AsyncIterable<Uint8Array>
    yield text.encode('\r\n')
  }
  yield text.encode(`--${boundary}--\r\n`)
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
