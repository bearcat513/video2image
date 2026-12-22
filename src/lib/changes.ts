// Finds the screenshots where something changed, so a guide can leave out
// the repeats: screen recordings mostly show a still screen.
//
// ffmpeg sends a small grayscale copy of every screenshot. Each one is
// compared with the last one that was kept (not just the one before), so slow
// changes such as typing add up until they count.

export const THUMB_WIDTH = 320
export const THUMB_HEIGHT = 180

/** A pixel has changed when its brightness (0-255) differs by more than this; less is compression noise. */
const PIXEL_THRESHOLD = 24
/**
 * A screenshot has changed when more than this share of its pixels have.
 * On a 1080p screen that is an area of about 45 x 45 pixels: more than the
 * mouse pointer moving, less than a menu opening or a line being typed.
 */
const AREA_THRESHOLD = 0.001

/** Whether two grayscale images of the same size are visibly different. */
export function looksDifferent(a: Uint8Array, b: Uint8Array): boolean {
  const limit = a.length * AREA_THRESHOLD
  let changed = 0
  for (let i = 0; i < a.length; i++) {
    if (Math.abs(a[i]! - b[i]!) > PIXEL_THRESHOLD && ++changed > limit) return true
  }
  return false
}

/** Takes the grayscale images as a stream of bytes, and notes which ones to keep. */
export class ChangeDetector {
  /** The positions (from 0) of the images to keep. The first is always kept. */
  readonly kept: number[] = []
  /** How many whole images were received. */
  count = 0
  private last: Uint8Array | null = null
  private current: Uint8Array
  private filled = 0

  constructor(private readonly size = THUMB_WIDTH * THUMB_HEIGHT) {
    this.current = new Uint8Array(size)
  }

  push(chunk: Uint8Array): void {
    let offset = 0
    while (offset < chunk.length) {
      const n = Math.min(this.size - this.filled, chunk.length - offset)
      this.current.set(chunk.subarray(offset, offset + n), this.filled)
      this.filled += n
      offset += n
      if (this.filled === this.size) this.finishImage()
    }
  }

  private finishImage(): void {
    this.filled = 0
    const index = this.count++
    if (this.last && !looksDifferent(this.last, this.current)) return
    this.kept.push(index)
    const spare = this.last ?? new Uint8Array(this.size)
    this.last = this.current
    this.current = spare
  }
}
