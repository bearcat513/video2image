import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PDFDocument } from 'pdf-lib'
import { addCaptions, wrapText } from '../../src/lib/captions'
import { ChangeDetector, looksDifferent } from '../../src/lib/changes'
import { extractFrames, framesToPdf } from '../../src/lib/media'

describe('changes', () => {
  const image = (changed: number, value = 255) => new Uint8Array(10_000).fill(value, 0, changed)

  test('looksDifferent ignores noise and tiny areas', () => {
    expect(looksDifferent(image(0), image(10_000, 20))).toBe(false)
    expect(looksDifferent(image(0), image(10))).toBe(false)
    expect(looksDifferent(image(0), image(11))).toBe(true)
  })

  test('ChangeDetector compares with the last one kept, whatever the chunks', () => {
    // Each step is too small to count on its own, but they add up
    const images = [image(0), image(0), image(8), image(16), image(16), image(0)]
    const bytes = new Uint8Array(images.flatMap((i) => [...i]))
    for (const chunk of [777, 10_000, 60_000]) {
      const detector = new ChangeDetector(10_000)
      for (let i = 0; i < bytes.length; i += chunk) detector.push(bytes.subarray(i, i + chunk))
      expect(detector.kept).toEqual([0, 3, 5])
      expect(detector.count).toBe(6)
    }
  })
})

test('wrapText fits lines, and splits words that are too long', () => {
  const measure = (s: string) => s.length
  expect(wrapText('the quick  brown fox', 9, measure)).toEqual(['the quick', 'brown fox'])
  expect(wrapText('a abcdefghij b', 4, measure)).toEqual(['a', 'abcd', 'efgh', 'ij b'])
  expect(wrapText('', 4, measure)).toEqual([])
  expect(wrapText('ab', 0, measure)).toEqual(['a', 'b'])
})

const tools = ['ffmpeg', 'magick'].every((t) => Bun.which(t))

describe.skipIf(!tools)('with ffmpeg and ImageMagick', () => {
  let dir: string
  let video: string

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'test-media-'))
    video = join(dir, 'demo.mp4')
    // Three still screens of 4 seconds: a box that moves
    const filter = [0, 200, 400].map((x, i) => `color=white:s=640x360:d=4:r=10,drawbox=x=${x}:y=50:w=150:h=80:c=blue:t=fill[v${i}]`)
    const proc = Bun.spawn(
      ['ffmpeg', '-v', 'error', '-filter_complex', `${filter.join(';')};[v0][v1][v2]concat=n=3`, '-pix_fmt', 'yuv420p', video],
      { stderr: 'inherit' }
    )
    expect(await proc.exited).toBe(0)
  })
  afterAll(() => rm(dir, { recursive: true, force: true }))

  const extract = async (name: string, options: Parameters<typeof extractFrames>[3]) => {
    const out = join(dir, name)
    await mkdir(out)
    return { out, ...(await extractFrames(video, out, 1, options)) }
  }

  test('keeps every screenshot in interval mode', async () => {
    const { frames, extracted } = await extract('all', {})
    expect(extracted).toBe(12)
    expect(frames.map((f) => f.seconds)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11])
  })

  test('drops repeats in changes mode, and their files', async () => {
    const { frames, extracted, out } = await extract('changes', { onlyChanges: true })
    expect(extracted).toBe(12)
    expect(frames).toHaveLength(3)
    expect(frames[0]!.seconds).toBe(0)
    expect((await readdir(out)).sort()).toEqual(frames.map((f) => f.name))
  })

  test('stops one past the limit', async () => {
    expect((await extract('limited', { maxFrames: 5 })).extracted).toBe(6)
    expect((await extract('limited-changes', { maxFrames: 5, onlyChanges: true })).extracted).toBe(6)
  })

  test('builds a PDF with a caption under every page, joined in order', async () => {
    const { frames, out } = await extract('pdf', {})
    // More than one part, to check the joining as well
    const names = [...frames, ...frames].map((f) => f.name)
    const captions = names.map((_, i) => ({ heading: `${i + 1} · 0:0${i % 10}`, text: i === 1 ? 'Zażółć “Настройки” 你 '.repeat(20) : '' }))
    const path = join(dir, 'guide.pdf')
    const progress: number[] = []
    await framesToPdf(out, names, path, dir, captions, (n) => progress.push(n))
    const pages = (await PDFDocument.load(await Bun.file(path).arrayBuffer())).getPages()
    expect(pages).toHaveLength(24)
    expect(progress.at(-1)).toBe(24)
    const heights = pages.map((p) => p.getHeight())
    expect(heights[0]).toBeGreaterThan(360)
    expect(heights[1]).toBeGreaterThan(heights[0]!)
    expect(heights[2]).toBe(heights[0]!)
  })

  test('a very long caption stays a usable page', async () => {
    const doc = await PDFDocument.create()
    doc.addPage([1920, 1080])
    const path = join(dir, 'long.pdf')
    await Bun.write(path, await doc.save())
    await addCaptions(path, [{ heading: '1', text: 'spoken words '.repeat(5000) }])
    // PDF readers support pages up to 14,400 points
    expect((await PDFDocument.load(await Bun.file(path).arrayBuffer())).getPage(0).getHeight()).toBeLessThan(14_400)
  })
})
