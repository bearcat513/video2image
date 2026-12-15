// Wrappers around the ffmpeg / ImageMagick steps from video-2-image.sh.

import { readdir } from 'node:fs/promises'
import { join } from 'node:path'

export class CommandError extends Error {
  constructor(
    message: string,
    readonly command: string,
    readonly exitCode: number,
    readonly stderr: string
  ) {
    super(message)
    this.name = 'CommandError'
  }
}

async function run(cmd: string[]): Promise<void> {
  const proc = Bun.spawn(cmd, { stdout: 'ignore', stderr: 'pipe' })
  const [exitCode, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stderr).text(),
  ])
  if (exitCode !== 0) {
    throw new CommandError(
      `${cmd[0]} exited with code ${exitCode}`,
      cmd[0],
      exitCode,
      stderr.trim()
    )
  }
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
 * Returns the sorted frame file names.
 */
export async function extractFrames(
  videoPath: string,
  framesDir: string,
  intervalSeconds: number
): Promise<string[]> {
  await run([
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
    join(framesDir, 'frame_%04d.png'),
  ])
  return listFrames(framesDir)
}

/** Step 3: combine the PNG frames into a single PDF. */
export async function framesToPdf(
  framesDir: string,
  frames: string[],
  pdfPath: string
): Promise<void> {
  await run(['magick', ...frames.map((f) => join(framesDir, f)), `pdf:${pdfPath}`])
}

export async function listFrames(framesDir: string): Promise<string[]> {
  try {
    const entries = await readdir(framesDir)
    return entries.filter((f) => /^frame_\d{4,}\.png$/.test(f)).sort()
  } catch {
    return []
  }
}
