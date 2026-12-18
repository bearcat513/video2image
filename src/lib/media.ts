// Wrappers around the ffmpeg / ImageMagick steps from video-2-image.sh.

import { readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'

/** A command that failed. `message` is meant for users; `stderr` has the tool's own output. */
export class CommandError extends Error {
  constructor(
    message: string,
    readonly command: string,
    readonly exitCode: number | null,
    readonly signal: string | null,
    readonly stderr: string
  ) {
    super(message)
    this.name = 'CommandError'
  }
}

/**
 * ImageMagick sizes its memory limits from the machine's RAM, not from what's
 * actually free. In a container that leads it to hold every frame in memory
 * until the kernel kills it (exit code 137). These limits make it spill to a
 * disk cache instead: slower for big guides, but it finishes. Override them
 * with ImageMagick's own MAGICK_MEMORY_LIMIT / MAGICK_MAP_LIMIT variables.
 */
const MAGICK_MEMORY_LIMIT = process.env.MAGICK_MEMORY_LIMIT || '256MiB'
const MAGICK_MAP_LIMIT = process.env.MAGICK_MAP_LIMIT || '512MiB'

interface RunOptions {
  /** What this step does, for error messages, e.g. "Building the PDF". */
  step: string
  env?: Record<string, string>
}

export async function run(cmd: string[], { step, env }: RunOptions): Promise<void> {
  const tool = cmd[0]!
  let proc: ReturnType<typeof Bun.spawn>
  try {
    proc = Bun.spawn(cmd, {
      stdout: 'ignore',
      stderr: 'pipe',
      env: env ? { ...process.env, ...env } : undefined,
    })
  } catch (err) {
    const missing = (err as { code?: string }).code === 'ENOENT'
    throw new CommandError(
      missing
        ? `${step} failed: ${tool} is not installed on the server.`
        : `${step} failed: ${tool} could not be started (${err instanceof Error ? err.message : String(err)}).`,
      tool,
      null,
      null,
      ''
    )
  }
  const [exitCode, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stderr as ReadableStream).text(),
  ])
  if (exitCode !== 0) {
    const output = stderr.trim()
    const signal = proc.signalCode == null ? null : String(proc.signalCode)
    throw new CommandError(explain(step, tool, exitCode, signal, output), tool, exitCode, signal, output)
  }
}

/** Turn a failed command into a message that says what happened and what to try. */
function explain(step: string, tool: string, exitCode: number, signal: string | null, stderr: string): string {
  const text = stderr.toLowerCase()
  const has = (...needles: string[]) => needles.some((n) => text.includes(n))

  if (signal === 'SIGKILL' || exitCode === 137) {
    return (
      `${step} failed: ${tool} ran out of memory and was stopped by the system (exit code 137). ` +
      'Try a larger screenshot interval or a shorter recording, or give the server more memory.'
    )
  }
  if (signal) {
    return `${step} failed: ${tool} was stopped by the signal ${signal} (exit code ${exitCode}). The server may be shutting down; try again.`
  }
  if (has('no space left on device', 'disk quota exceeded')) {
    return `${step} failed: the server ran out of disk space. Delete old guides or free up space, then try again.`
  }
  if (has('cache resources exhausted', 'memory allocation failed', 'cannot allocate memory', 'out of memory')) {
    return (
      `${step} failed: ${tool} ran out of memory or disk cache. ` +
      'Try a larger screenshot interval or a shorter recording.'
    )
  }
  if (tool === 'whisper-cli') {
    if (has('failed to load model', 'failed to open', 'invalid model', 'bad magic')) {
      return `${step} failed: the speech recognition model couldn't be loaded. Check WHISPER_MODEL on the server.`
    }
    if (has('failed to read audio', 'failed to read wav', 'error: input file not found')) {
      return `${step} failed: the audio track couldn't be read.`
    }
  }
  if (tool === 'ffmpeg') {
    if (has('invalid data found when processing input', 'moov atom not found', 'end of file', 'could not find codec parameters')) {
      return `${step} failed: the upload isn't a valid video, or it is incomplete or corrupted. Re-export the recording and upload it again.`
    }
    if (has('does not contain any stream', 'matches no streams', 'no video stream')) {
      return `${step} failed: the file has no video in it (it may be audio only).`
    }
    if (has('decoder not found', 'unsupported codec', 'unknown codec')) {
      return `${step} failed: ffmpeg can't decode this video format. Convert it to MP4 (H.264) and upload it again.`
    }
  }
  const lastLine = stderr.split('\n').map((l) => l.trim()).filter(Boolean).at(-1)
  return `${step} failed: ${tool} exited with code ${exitCode}${lastLine ? `: ${lastLine.slice(0, 300)}` : '.'}`
}

/** Whether the video has at least one audio track (uses ffprobe, which ships with ffmpeg). */
export async function hasAudio(videoPath: string): Promise<boolean> {
  const proc = Bun.spawn(
    ['ffprobe', '-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=index', '-of', 'csv=p=0', videoPath],
    { stdout: 'pipe', stderr: 'ignore' }
  )
  const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited])
  if (code !== 0) throw new Error(`ffprobe exited with code ${code}`)
  return out.trim().length > 0
}

/** Extract the first audio track as 16 kHz mono WAV, the format whisper.cpp expects. */
export async function extractAudio(videoPath: string, wavPath: string): Promise<void> {
  await run(
    ['ffmpeg', '-hide_banner', '-loglevel', 'warning', '-y', '-i', videoPath, '-map', '0:a:0', '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', wavPath],
    { step: 'Extracting the audio' }
  )
}

/** Equivalent of the script's check_deps(). Returns the missing tools. */
export function missingDependencies(): string[] {
  const missing: string[] = []
  if (!Bun.which('ffmpeg')) missing.push('ffmpeg')
  if (!Bun.which('magick')) missing.push('magick (ImageMagick 7)')
  return missing
}

/**
 * Step 2: extract one PNG every `intervalSeconds` seconds into `framesDir`.
 * With `maxFrames`, ffmpeg stops after one more than that, so the caller can
 * tell the limit was passed without extracting the whole video.
 * Returns the sorted frame file names.
 */
export async function extractFrames(
  videoPath: string,
  framesDir: string,
  intervalSeconds: number,
  maxFrames = 0
): Promise<string[]> {
  await run(
    [
      'ffmpeg',
      '-hide_banner',
      '-loglevel',
      'warning',
      '-y',
      '-i',
      videoPath,
      '-vf',
      `fps=1/${intervalSeconds}`,
      '-fps_mode',
      'vfr',
      ...(maxFrames > 0 ? ['-frames:v', String(maxFrames + 1)] : []),
      join(framesDir, 'frame_%04d.png'),
    ],
    { step: 'Extracting screenshots' }
  )
  return listFrames(framesDir)
}

/** How many screenshots go into each part of the PDF. About 24 MB of memory each for 1080p. */
const PDF_CHUNK = 20

/** Whether qpdf is installed, to join the parts of a PDF. Without it, the PDF is built in one go. */
export const hasQpdf = () => Bun.which('qpdf') !== null

/**
 * Step 3: combine the PNG frames into a single PDF. ImageMagick's disk cache
 * goes in `tempDir`, so it is removed with the guide's work folder.
 *
 * ImageMagick holds every image of one call in memory, so the frames are
 * turned into PDFs of PDF_CHUNK pages each, which qpdf then joins without
 * re-rendering them. `onProgress` gets the number of frames done so far.
 */
export async function framesToPdf(
  framesDir: string,
  frames: string[],
  pdfPath: string,
  tempDir: string,
  onProgress?: (done: number) => void
): Promise<void> {
  const env = { MAGICK_MEMORY_LIMIT, MAGICK_MAP_LIMIT, MAGICK_TEMPORARY_PATH: tempDir }
  const magick = (images: string[], out: string) =>
    run(['magick', ...images.map((f) => join(framesDir, f)), `pdf:${out}`], { step: 'Building the PDF', env })

  if (frames.length <= PDF_CHUNK || !hasQpdf()) {
    await magick(frames, pdfPath)
    onProgress?.(frames.length)
    return
  }

  const parts: string[] = []
  for (let i = 0; i < frames.length; i += PDF_CHUNK) {
    const part = join(tempDir, `part_${String(parts.length + 1).padStart(4, '0')}.pdf`)
    await magick(frames.slice(i, i + PDF_CHUNK), part)
    parts.push(part)
    onProgress?.(Math.min(i + PDF_CHUNK, frames.length))
  }
  await run(['qpdf', '--empty', '--pages', ...parts, '--', pdfPath], { step: 'Joining the PDF' })
  await Promise.all(parts.map((p) => rm(p, { force: true })))
}

export interface VideoInfo {
  /** null when the file doesn't say (common for WebM from browser recorders). */
  durationSeconds: number | null
  width: number
  height: number
}

/**
 * Read a video's duration and size with ffprobe. Throws a CommandError with a
 * message for users if the file isn't a video ffmpeg can read.
 */
export async function probeVideo(videoPath: string): Promise<VideoInfo> {
  const proc = Bun.spawn(
    [
      'ffprobe', '-v', 'error',
      '-show_entries', 'format=duration:stream=codec_type,width,height,duration',
      '-of', 'json', videoPath,
    ],
    { stdout: 'pipe', stderr: 'pipe' }
  )
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  if (code !== 0) {
    throw new CommandError(
      "The upload isn't a video ffmpeg can read. It may be incomplete or corrupted: re-export the recording and upload it again.",
      'ffprobe',
      code,
      null,
      err.trim()
    )
  }
  const info = JSON.parse(out) as {
    format?: { duration?: string }
    streams?: { codec_type?: string; width?: number; height?: number; duration?: string }[]
  }
  const video = info.streams?.find((s) => s.codec_type === 'video' && s.width)
  if (!video) {
    throw new CommandError('The file has no video in it (it may be audio only).', 'ffprobe', 0, null, out)
  }
  const duration = Number(info.format?.duration ?? video.duration)
  return {
    durationSeconds: Number.isFinite(duration) && duration > 0 ? duration : null,
    width: video.width ?? 0,
    height: video.height ?? 0,
  }
}

/** About how many screenshots a video of this length makes (ffmpeg's fps filter rounds to the nearest frame). */
export function expectedFrames(durationSeconds: number, intervalSeconds: number): number {
  return Math.max(1, Math.round(durationSeconds / intervalSeconds))
}

export async function listFrames(framesDir: string): Promise<string[]> {
  try {
    const entries = await readdir(framesDir)
    return entries.filter((f) => /^frame_\d{4,}\.png$/.test(f)).sort()
  } catch {
    return []
  }
}
