// Speech-to-text with whisper.cpp (`whisper-cli`).
//
//   WHISPER_MODEL     path to a ggml model (default models/ggml-base.en.bin,
//                     which the Docker image includes; locally: bun run whisper-model)
//   WHISPER_LANGUAGE  spoken language, or "auto" (default en; .en models are English only)
//   WHISPER_THREADS   CPU threads (default: all available, at most 8)
//
// Transcription never fails a guide: problems are reported on the transcript.

import { availableParallelism } from 'node:os'
import { join, resolve } from 'node:path'
import { CommandError, extractAudio, hasAudio, run } from './media'

export const WHISPER_MODEL = resolve(process.env.WHISPER_MODEL || 'models/ggml-base.en.bin')
const WHISPER_LANGUAGE = process.env.WHISPER_LANGUAGE || 'en'
const WHISPER_THREADS = Number(process.env.WHISPER_THREADS) || Math.min(availableParallelism(), 8)

export type TranscriptStatus = 'completed' | 'no_audio' | 'failed'

/** A stretch of speech; times in seconds from the start of the video. */
export interface Segment {
  start: number
  end: number
  text: string
}

export interface TranscriptFile {
  ext: 'txt' | 'srt' | 'vtt'
  path: string
}

export type Transcript =
  | { status: 'completed'; segments: Segment[]; files: TranscriptFile[] }
  | { status: 'no_audio' | 'failed'; error: string; details: string }

/** Why transcription can't run on this server, or null if it can. */
export async function transcriptionUnavailable(): Promise<string | null> {
  if (!Bun.which('whisper-cli')) return 'whisper-cli (whisper.cpp) is not installed'
  if (!(await Bun.file(WHISPER_MODEL).exists())) return `the speech model is missing (${WHISPER_MODEL})`
  return null
}

/** Markers whisper emits for silence or noise rather than speech. */
const NOT_SPEECH = /^\s*[[(](blank_audio|silence|no speech|inaudible)[\])]\s*$/i

/** Transcribe a video's first audio track. Files are written to `workDir`. Never throws. */
export async function transcribe(videoPath: string, workDir: string): Promise<Transcript> {
  const unavailable = await transcriptionUnavailable()
  if (unavailable) {
    return { status: 'failed', error: `Transcription is not available on this server: ${unavailable}.`, details: '' }
  }
  try {
    if (!(await hasAudio(videoPath))) {
      return { status: 'no_audio', error: 'The video has no audio track.', details: '' }
    }
    const wav = join(workDir, 'audio.wav')
    await extractAudio(videoPath, wav)

    const out = join(workDir, 'transcript')
    await run(
      [
        'whisper-cli',
        '--model', WHISPER_MODEL,
        '--language', WHISPER_LANGUAGE,
        '--threads', String(WHISPER_THREADS),
        '--file', wav,
        '--output-file', out,
        '--output-txt', '--output-srt', '--output-vtt', '--output-json',
        '--no-prints',
      ],
      { step: 'Transcribing the audio' }
    )

    const json = (await Bun.file(`${out}.json`).json()) as {
      transcription?: { offsets: { from: number; to: number }; text: string }[]
    }
    const segments = (json.transcription ?? [])
      .map((s) => ({ start: s.offsets.from / 1000, end: s.offsets.to / 1000, text: s.text.trim() }))
      .filter((s) => s.text && !NOT_SPEECH.test(s.text))
    const files = (['txt', 'srt', 'vtt'] as const).map((ext) => ({ ext, path: `${out}.${ext}` }))
    return { status: 'completed', segments, files }
  } catch (err) {
    return {
      status: 'failed',
      error: err instanceof Error ? err.message : String(err),
      details: err instanceof CommandError ? err.stderr : '',
    }
  }
}

/**
 * Group segments by screenshot, given each screenshot's time: each one gets the
 * speech that starts between it and the next one (the last one gets the rest).
 */
export function segmentsByFrame(segments: Segment[], times: number[]): Segment[][] {
  const byFrame: Segment[][] = times.map(() => [])
  if (times.length === 0) return byFrame
  let i = 0
  for (const s of [...segments].sort((a, b) => a.start - b.start)) {
    while (i + 1 < times.length && times[i + 1]! <= s.start) i++
    byFrame[i]!.push(s)
  }
  return byFrame
}

/** 75.5 → "1:15" */
export function formatTimestamp(seconds: number): string {
  const total = Math.floor(seconds)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = String(total % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`
}
