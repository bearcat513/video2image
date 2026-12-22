// Builds a guide's zip on the fly: files are streamed from PocketBase into the
// zip as the client downloads it, so nothing is held in memory or on disk.
// Entries are stored, not compressed: PNG and PDF are compressed already.

import { Zip, ZipPassThrough } from 'fflate'
import { HTTPException } from 'hono/http-exception'
import { openGuideFile } from './files'
import { type Guide, relatedFileLabel, transcriptFile } from './guides'
import { formatBytes, MAX_ZIP_BYTES, MAX_ZIP_ENTRIES } from './limits'

interface Entry {
  name: string
  open: () => Promise<ReadableStream<Uint8Array>>
}

/** What goes in a guide's zip: the PDF, every screenshot, the transcript and the related files (not the video). */
export function guideZipEntries(guide: Guide): Entry[] {
  const folder = zipSafe(guide.videoName)
  const file = (name: string, stored: string): Entry => ({
    name: `${folder}/${name}`,
    open: () => openGuideFile(guide, stored),
  })
  const entries: Entry[] = []
  if (guide.pdf) entries.push(file(`${folder}.pdf`, guide.pdf))
  const width = Math.max(3, String(guide.frames.length).length)
  guide.frames.forEach((stored, i) => {
    entries.push(file(`screenshots/screenshot-${String(i + 1).padStart(width, '0')}.png`, stored))
  })
  for (const ext of ['txt', 'srt', 'vtt'] as const) {
    const stored = transcriptFile(guide, ext)
    if (stored) entries.push(file(`transcript.${ext}`, stored))
  }
  // Two files can have the same name: "notes.pdf", "notes (2).pdf"
  const used = new Set<string>()
  for (const stored of guide.relatedFiles ?? []) {
    const label = zipSafe(relatedFileLabel(stored))
    const dot = label.lastIndexOf('.')
    const [stem, ext] = dot > 0 ? [label.slice(0, dot), label.slice(dot)] : [label, '']
    let name = label
    for (let n = 2; used.has(name.toLowerCase()); n++) name = `${stem} (${n})${ext}`
    used.add(name.toLowerCase())
    entries.push(file(`files/${name}`, stored))
  }
  return entries
}

export function zipSafe(name: string): string {
  return name.replace(/[\\/:*?"<>|\x00-\x1f]+/g, '_').trim() || 'guide'
}

/** Stream a zip of `entries`. Each file is fetched only when the client is ready for it. */
export function zipStream(entries: Entry[], mtime = new Date()): ReadableStream<Uint8Array> {
  const zip = new Zip()
  let index = 0
  let current: { entry: ZipPassThrough; reader: ReadableStreamDefaultReader<Uint8Array> } | null = null
  let produced = false
  let finished = false

  return new ReadableStream<Uint8Array>({
    start(controller) {
      zip.ondata = (err, chunk, final) => {
        if (err) return controller.error(err)
        if (chunk.length) controller.enqueue(chunk)
        produced = true
        if (final) {
          finished = true
          controller.close()
        }
      }
    },
    // Advance until something was written: the stream only calls pull() again once a chunk is read
    async pull() {
      produced = false
      while (!produced && !finished) {
        if (!current) {
          const next = entries[index++]
          if (!next) {
            zip.end()
            continue
          }
          const entry = new ZipPassThrough(next.name)
          entry.mtime = mtime
          zip.add(entry)
          current = { entry, reader: (await next.open()).getReader() }
        }
        const { done, value } = await current.reader.read()
        if (done) {
          current.entry.push(new Uint8Array(0), true)
          current = null
        } else {
          current.entry.push(value)
        }
      }
    },
    async cancel() {
      await current?.reader.cancel()
      zip.terminate()
    },
  })
}

/** Why a guide can't be downloaded as a zip, or null. Guides from before storage was tracked have no size to check. */
export function zipProblem(guide: Guide, entries: number): string | null {
  // Everything but the video. Each entry also needs its name twice and about 100 bytes of headers
  const bytes = (guide.sizeBytes || 0) - (guide.videoBytes || 0) + entries * 1000
  if (bytes <= MAX_ZIP_BYTES && entries <= MAX_ZIP_ENTRIES) return null
  return (
    `This guide is too large for a zip: it has ${entries.toLocaleString('en')} files, ${formatBytes(bytes)} in all, ` +
    `and a zip can hold ${formatBytes(MAX_ZIP_BYTES)}. Download the PDF, screenshots and transcript separately.`
  )
}

/** The zip download response for a completed guide. */
export function guideZipResponse(guide: Guide): Response {
  const entries = guideZipEntries(guide)
  const problem = zipProblem(guide, entries.length)
  if (problem) throw new HTTPException(413, { message: problem })
  const name = `${zipSafe(guide.videoName)}.zip`
  const asciiName = name.replace(/[^\x20-\x7e]|["\\]/g, '_')
  return new Response(zipStream(entries, new Date(guide.updated.replace(' ', 'T'))), {
    headers: {
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(name)}`,
      'Cache-Control': 'private, no-store',
    },
  })
}
