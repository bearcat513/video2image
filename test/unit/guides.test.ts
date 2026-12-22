import { describe, expect, test } from 'bun:test'
import { ClientResponseError } from 'pocketbase'
import { describeFailure, frameLimitProblem, frameTimes, normalizeTags, processGuide, relatedFileLabel, safeName } from '../../src/lib/guides'
import { CommandError, expectedFrames, explain } from '../../src/lib/media'
import { formatTimestamp, segmentsByFrame } from '../../src/lib/transcribe'
import { uploadFailure } from '../../src/routes/shared'
import { db, makeGuide, useFakePocketBase } from '../fakePocketBase'

const say = (start: number, text: string) => ({ start, end: start + 1, text })

describe('segmentsByFrame', () => {
  test('gives each screenshot the speech up to the next one', () => {
    const groups = segmentsByFrame([say(0, 'a'), say(1.9, 'b'), say(2, 'c'), say(99, 'd')], [0, 2, 4])
    expect(groups.map((g) => g.map((s) => s.text))).toEqual([['a', 'b'], ['c'], ['d']])
  })
  test('works with uneven times and unsorted speech', () => {
    const groups = segmentsByFrame([say(30, 'late'), say(3, 'early')], [0, 10, 28])
    expect(groups.map((g) => g.map((s) => s.text))).toEqual([['early'], [], ['late']])
  })
  test('has nothing to group without screenshots', () => {
    expect(segmentsByFrame([say(0, 'a')], [])).toEqual([])
  })
})

test('frameTimes uses the stored times, or the interval for older guides', () => {
  const frames = ['a', 'b', 'c', 'd']
  expect(frameTimes({ frames, interval: 0.1, frameTimes: null })).toEqual([0, 0.1, 0.2, 0.3])
  expect(frameTimes({ frames, interval: 2, frameTimes: [0, 8, 10, 40] })).toEqual([0, 8, 10, 40])
  expect(frameTimes({ frames, interval: 2, frameTimes: [0, 8] })).toEqual([0, 2, 4, 6])
})

test('formatTimestamp', () => {
  expect([0, 75.5, 3661].map(formatTimestamp)).toEqual(['0:00', '1:15', '1:01:01'])
})

test('safeName keeps names usable as file names', () => {
  expect(safeName('a/b:c?.mov')).toBe('a_b_c_.mov')
  expect(safeName('  ')).toBe('recording')
  expect(safeName('x'.repeat(300))).toHaveLength(200)
})

test('normalizeTags trims, and drops empty tags and duplicates', () => {
  expect(normalizeTags([' Billing ', 'billing', '', 'two   words'])).toEqual(['Billing', 'two words'])
})

test('relatedFileLabel removes what PocketBase adds', () => {
  expect(relatedFileLabel('meeting_notes_x8k2m4p9q1.pdf')).toBe('meeting_notes.pdf')
  expect(relatedFileLabel('readme_x8k2m4p9q1')).toBe('readme')
})

test('frameLimitProblem suggests an interval that works', () => {
  expect(frameLimitProblem(3600, 2)).toBeNull()
  expect(frameLimitProblem(null, 0.001)).toBeNull()
  const message = frameLimitProblem(3600, 0.1)
  const suggested = Number(message?.match(/at least ([\d.]+) seconds/)?.[1])
  expect(expectedFrames(3600, suggested)).toBeLessThanOrEqual(2000)
})

describe('error messages', () => {
  test('explain recognizes common failures', () => {
    expect(explain('Building the PDF', 'magick', 137, null, '')).toContain('ran out of memory')
    expect(explain('X', 'ffmpeg', 1, null, 'moov atom not found')).toContain("isn't a valid video")
    expect(explain('X', 'ffmpeg', 1, null, 'av: No space left on device')).toContain('disk space')
    expect(explain('X', 'qpdf', 2, null, 'one\nlast line\n')).toBe('X failed: qpdf exited with code 2: last line')
  })
  test('describeFailure', () => {
    expect(describeFailure('Step', new CommandError('msg', 'magick', 1, null, 'output'))).toEqual({ message: 'msg', details: 'output' })
    expect(describeFailure('Step', new ClientResponseError({ status: 0 })).message).toContain("couldn't reach its database")
    expect(describeFailure('Step', Object.assign(new Error('x'), { code: 'ENOSPC' })).message).toContain('disk space')
  })
  test('uploadFailure picks the status', () => {
    const status = (s: number, response = {}) => uploadFailure(new ClientResponseError({ status: s, response }), 'the video').status
    expect([status(0), status(413), status(400, { data: { video: { message: 'bad' } } }), status(400)]).toEqual([503, 413, 400, 502])
  })
})

test('a guide fails, rather than getting stuck, when its work folder cannot be made', async () => {
  useFakePocketBase()
  const guide = makeGuide({ status: 'processing' })
  db.guides!.push(guide)
  const before = process.env.TMPDIR
  process.env.TMPDIR = '/nonexistent/folder'
  try {
    expect((await processGuide({ ...guide })).status).toBe('failed')
  } finally {
    if (before === undefined) delete process.env.TMPDIR
    else process.env.TMPDIR = before
  }
  expect(db.guides![0]).toMatchObject({ status: 'failed', progress: null })
})
