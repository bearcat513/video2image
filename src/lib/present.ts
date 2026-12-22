// A guide as the API and webhooks show it.

import { type Guide, type GuideMode, type Progress, relatedFileLabel } from './guides'

/** The app's public URL, if set: used for links where there's no request to take it from (webhooks). */
export const APP_URL = process.env.APP_URL?.trim().replace(/\/+$/, '') || ''

export interface PresentedGuide {
  id: string
  status: Guide['status']
  videoName: string
  intervalSeconds: number
  mode: GuideMode
  durationSeconds: number | null
  width: number | null
  height: number | null
  frameCount: number
  sizeBytes: number
  queuePosition: number | null
  progress: Progress | null
  error: { message: string; details?: string } | null
  transcript: { status: 'completed' | 'no_audio' | 'failed' | null; error: string | null; text: string | null }
  webhook: { url: string | null; status: 'pending' | 'delivered' | 'failed' | null; error: string | null }
  description: string | null
  tags: string[]
  files: { id: string; name: string; url: string }[]
  createdAt: string
  updatedAt: string
  links: {
    self: string
    events: string
    frames: string
    video: string | null
    pdf: string | null
    zip: string | null
    transcript: string | null
  }
}

/**
 * `origin` makes the links absolute (webhooks); `queuePosition` is for queued
 * guides, from queue.ts.
 */
export function presentGuide(guide: Guide, opts: { origin?: string; queuePosition?: number | null } = {}): PresentedGuide {
  const base = `${opts.origin ?? ''}/api/guides/${guide.id}`
  const completed = guide.status === 'completed'
  return {
    id: guide.id,
    status: guide.status,
    videoName: guide.videoName,
    intervalSeconds: guide.interval,
    mode: guide.mode || 'interval',
    durationSeconds: guide.durationSeconds || null,
    width: guide.width || null,
    height: guide.height || null,
    frameCount: guide.frameCount,
    sizeBytes: guide.sizeBytes || 0,
    queuePosition: guide.status === 'queued' ? (opts.queuePosition ?? null) : null,
    progress: guide.status === 'processing' ? (guide.progress ?? null) : null,
    error: guide.errorMessage ? { message: guide.errorMessage, details: guide.errorDetails || undefined } : null,
    transcript: {
      status: guide.transcriptStatus || null,
      error: guide.transcriptError || null,
      text: guide.transcriptSegments?.map((s) => s.text).join(' ') ?? null,
    },
    webhook: {
      url: guide.callbackUrl || null,
      status: guide.webhookStatus || null,
      error: guide.webhookError || null,
    },
    description: guide.description || null,
    tags: guide.tags ?? [],
    files: (guide.relatedFiles ?? []).map((stored) => ({
      id: stored,
      name: relatedFileLabel(stored),
      url: `${base}/files/${encodeURIComponent(stored)}`,
    })),
    createdAt: guide.created,
    updatedAt: guide.updated,
    links: {
      self: base,
      events: `${base}/events`,
      frames: `${base}/frames`,
      video: guide.video ? `${base}/video` : null,
      pdf: completed && guide.pdf ? `${base}/pdf` : null,
      zip: completed ? `${base}/zip` : null,
      transcript: guide.transcriptStatus === 'completed' ? `${base}/transcript` : null,
    },
  }
}
