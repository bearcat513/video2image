// Adds a caption under each page of a guide's PDF: the screenshot's number and
// time, and what was said. It is real text, so it can be searched and copied.
//
//   PDF_FONT   a .ttf or .otf font for the captions. The default, DejaVu Sans,
//              covers Latin, Greek and Cyrillic; other scripts (Chinese,
//              Japanese, Korean...) need a font that has them.

import fontkit from '@pdf-lib/fontkit'
import { PDFDocument, type PDFFont, rgb } from 'pdf-lib'

export interface Caption {
  /** e.g. "3 · 1:15" */
  heading: string
  /** What was said; '' for nothing. */
  text: string
}

const FONT_PATH = process.env.PDF_FONT?.trim() || Bun.resolveSync('dejavu-fonts-ttf/ttf/DejaVuSans.ttf', import.meta.dir)

let fontBytes: Promise<ArrayBuffer> | null = null

function loadFont(): Promise<ArrayBuffer> {
  fontBytes ??= Bun.file(FONT_PATH).arrayBuffer()
  // Try again next time, instead of remembering a failure
  fontBytes.catch(() => {
    fontBytes = null
  })
  return fontBytes
}

/**
 * Break text into lines no wider than `width`. Words that are too long on
 * their own are split. `measure` is only given single words and characters,
 * once each, so this stays fast for an hour of speech.
 */
export function wrapText(text: string, width: number, measure: (s: string) => number): string[] {
  const space = measure(' ')
  const lines: string[] = []
  let line = ''
  let lineWidth = 0
  const add = (part: string, partWidth: number, gap: boolean) => {
    if (line && lineWidth + (gap ? space : 0) + partWidth > width) {
      lines.push(line)
      line = ''
    }
    lineWidth = line ? lineWidth + (gap ? space : 0) + partWidth : partWidth
    line += (line && gap ? ' ' : '') + part
  }
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const wordWidth = measure(word)
    if (wordWidth <= width) {
      add(word, wordWidth, true)
      continue
    }
    // Languages written without spaces arrive as one long word
    if (line) lines.push(line)
    line = ''
    for (const ch of word) add(ch, measure(ch), false)
  }
  if (line) lines.push(line)
  return lines
}

/** Drop characters the font can't draw. */
function drawable(text: string, characters: Set<number>): string {
  return [...text].filter((ch) => /\s/.test(ch) || characters.has(ch.codePointAt(0)!)).join('')
}

/** Lines and font size for a caption: smaller text when there is a lot of it, so the page stays a usable shape. */
function layOut(text: string, font: PDFFont, width: number, maxHeight: number, baseSize: number) {
  // Widths at size 1, which scale with the size
  const widths = new Map<string, number>()
  const measure = (s: string) => {
    let w = widths.get(s)
    if (w === undefined) {
      w = font.widthOfTextAtSize(s, 1)
      widths.set(s, w)
    }
    return w
  }
  let size = baseSize
  for (;;) {
    const lines = wrapText(text, width / size, measure)
    if (lines.length * size * LINE_HEIGHT <= maxHeight || size < baseSize / 4) return { lines, size }
    size *= 0.85
  }
}

const LINE_HEIGHT = 1.45

/** Extend each page of the PDF at `path` downwards, and write its caption there. */
export async function addCaptions(path: string, captions: Caption[]): Promise<void> {
  const pdf = await PDFDocument.load(await Bun.file(path).arrayBuffer(), { updateMetadata: false })
  pdf.registerFontkit(fontkit)
  const font = await pdf.embedFont(await loadFont(), { subset: true })
  const characters = new Set(font.getCharacterSet())

  pdf.getPages().forEach((page, i) => {
    const caption = captions[i]
    if (!caption) return
    const { width, height } = page.getSize()
    // Relative to the screenshot, so captions look the same size at any resolution
    const base = Math.max(width, height) / 70
    const margin = base * 1.5
    const text = drawable(caption.text, characters)
    const { lines, size } = layOut(text, font, width - margin * 2, height * 2, base)
    const extra = margin * 2 + base * LINE_HEIGHT + lines.length * size * LINE_HEIGHT

    page.setMediaBox(0, -extra, width, height + extra)
    page.setCropBox(0, -extra, width, height + extra)
    page.drawRectangle({ x: 0, y: -extra, width, height: extra, color: rgb(1, 1, 1) })
    let y = -margin - base * 0.8
    page.drawText(drawable(caption.heading, characters), { x: margin, y, size: base, font, color: rgb(0.4, 0.42, 0.46) })
    y -= base * 0.2
    for (const line of lines) {
      y -= size * LINE_HEIGHT
      page.drawText(line, { x: margin, y, size, font, color: rgb(0.11, 0.12, 0.14) })
    }
  })
  await Bun.write(path, await pdf.save())
}
