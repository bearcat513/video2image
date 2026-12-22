// Receives multipart forms with files. Files are streamed to a temporary
// folder as they arrive, so memory use doesn't depend on how big they are.
// (Hono's parseBody() and bodyLimit() can hold the whole request in memory.)

import { createWriteStream } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import busboy from 'busboy'
import type { Context } from 'hono'
import { HTTPException } from 'hono/http-exception'

/** An uploaded file, on disk until its form is disposed of. */
export interface ReceivedFile {
  path: string
  /** The name the client gave it; '' for a file input left empty. */
  name: string
  type: string
  size: number
}

export interface ReceivedForm {
  fields: Record<string, string>
  files: ReceivedFile[]
  /** Deletes the files. */
  dispose(): Promise<void>
}

export interface ReceiveOptions {
  /** The form field with the files; files in other fields are ignored. */
  field: string
  /** The most files to accept in it. */
  maxFiles: number
  /** The largest request, in bytes, and what to say about a larger one. */
  maxBytes: number
  tooLarge: string
}

/** Read a file's extension, safe to use in a path: ".mp4", or ''. */
export const safeExtension = (name: string) => extname(name).toLowerCase().replace(/[^.\w]/g, '')

/** Receive a form. Call dispose() on the result when done with its files. */
export async function receiveForm(c: Context, opts: ReceiveOptions): Promise<ReceivedForm> {
  const tooLarge = () => new HTTPException(413, { message: opts.tooLarge })
  // Refused before anything is received, when the client says how much it will send
  if (Number(c.req.header('Content-Length') ?? 0) > opts.maxBytes) throw tooLarge()

  const body = c.req.raw.body
  let parser: busboy.Busboy
  try {
    if (!body) throw new Error('no body')
    parser = busboy({
      headers: { 'content-type': c.req.header('Content-Type') ?? '' },
      defParamCharset: 'utf8',
      limits: { fieldSize: 1024 * 1024, fields: 50, files: opts.maxFiles + 1 },
    })
  } catch {
    throw new HTTPException(400, { message: 'Send the form as multipart/form-data' })
  }

  // Removed at startup too, if the server stops midway (see queue.ts)
  const dir = await mkdtemp(join(tmpdir(), 'v2i-upload-'))
  const dispose = () => rm(dir, { recursive: true, force: true })
  const fields: Record<string, string> = {}
  const files: ReceivedFile[] = []
  const writing: Promise<void>[] = []
  let writeError: unknown

  parser.on('field', (name, value) => {
    fields[name] = value
  })
  parser.on('file', (field, stream, info) => {
    if (field !== opts.field) {
      stream.resume()
      return
    }
    const file: ReceivedFile = {
      path: join(dir, `${files.length + 1}${safeExtension(info.filename ?? '')}`),
      name: info.filename ?? '',
      type: info.mimeType,
      size: 0,
    }
    files.push(file)
    const out = createWriteStream(file.path)
    // Only problems with writing, which name a system call. A form that is cut
    // off ends up here too, but that is the client's mistake
    out.on('error', (err: NodeJS.ErrnoException) => {
      if (err.syscall) writeError ??= err
    })
    writing.push(
      pipeline(stream, out).then(
        () => {
          file.size = out.bytesWritten
        },
        // Stop receiving: there is nowhere to put the rest (a full disk, usually)
        (err) => void parser.destroy(err as Error)
      )
    )
  })

  let received = 0
  async function* counted(source: AsyncIterable<Uint8Array>) {
    for await (const chunk of source) {
      received += chunk.length
      if (received > opts.maxBytes) throw tooLarge()
      yield chunk
    }
  }

  try {
    await pipeline(Readable.fromWeb(body as never), counted, parser)
    await Promise.all(writing)
    if (writeError) throw writeError
    if (files.length > opts.maxFiles) {
      throw new HTTPException(400, { message: `Send at most ${opts.maxFiles} ${opts.maxFiles === 1 ? 'file' : 'files'} at once` })
    }
    return { fields, files, dispose }
  } catch (err) {
    await Promise.all(writing)
    await dispose()
    if (err instanceof HTTPException) throw err
    const code = ((writeError ?? err) as { code?: string }).code
    if (code === 'ENOSPC' || code === 'EDQUOT') {
      throw new HTTPException(507, { message: 'The server has no disk space left to receive the upload. Try again later.' })
    }
    if (writeError) throw writeError
    throw new HTTPException(400, { message: 'The upload is incomplete or not a valid form. Try again.' })
  }
}
