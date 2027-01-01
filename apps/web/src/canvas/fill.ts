type Pixels = { width: number; height: number; data: Uint8ClampedArray }

// Below the 37 between the two closest palette colors, and the 62 between light gray and white.
const TOLERANCE = 24

/**
 * Pours `color` (#rrggbb) over the area of one color around (x, y), up to the lines around it.
 * Empty board counts as white. Returns false when there is nothing to change.
 */
export function floodFill({ width, height, data }: Pixels, x: number, y: number, color: string): boolean {
  const size = width * height
  const pixels = new Uint32Array(data.buffer, data.byteOffset, size)
  const start = y * width + x
  const [red, green, blue] = [1, 3, 5].map(at => parseInt(color.slice(at, at + 2), 16))

  /** One channel (0 red, 1 green, 2 blue) as it looks on white paper. */
  const shade = (i: number, channel: number) => {
    const alpha = data[i * 4 + 3]
    return alpha === 255 ? data[i * 4 + channel] : 255 + ((data[i * 4 + channel] - 255) * alpha) / 255
  }
  const oldRed = shade(start, 0)
  const oldGreen = shade(start, 1)
  const oldBlue = shade(start, 2)
  if (Math.round(oldRed) === red && Math.round(oldGreen) === green && Math.round(oldBlue) === blue) return false

  const startPixel = pixels[start]
  const alike = (i: number) =>
    pixels[i] === startPixel ||
    (Math.abs(shade(i, 0) - oldRed) <= TOLERANCE &&
      Math.abs(shade(i, 1) - oldGreen) <= TOLERANCE &&
      Math.abs(shade(i, 2) - oldBlue) <= TOLERANCE)

  // Row by row: take a run, then look for the runs that touch it above and below.
  // 1 is inside the area, 2 and 3 are the soft edge around it.
  const ring = new Uint8Array(size)
  const seeds = [start]
  let top = y
  let bottom = y
  while (seeds.length > 0) {
    const seed = seeds.pop()!
    if (ring[seed]) continue
    const row = Math.floor(seed / width)
    const rowStart = row * width
    const rowEnd = rowStart + width
    let left = seed
    let right = seed + 1
    while (left > rowStart && alike(left - 1)) left--
    while (right < rowEnd && alike(right)) right++
    ring.fill(1, left, right)
    top = Math.min(top, row)
    bottom = Math.max(bottom, row)
    for (let side = -width; side <= width; side += 2 * width) {
      if (left + side < 0 || left + side >= size) continue
      let wasOpen = false
      for (let i = left + side; i < right + side; i++) {
        const open = ring[i] === 0 && alike(i)
        if (open && !wasOpen) seeds.push(i)
        wasOpen = open
      }
    }
  }

  // The soft edge of a line is part line, part old color. Swap only the old part, or a pale halo stays.
  // The new colors wait in `edge`, because each one is worked out from its untouched neighbors.
  const edge: number[] = []
  for (let depth = 1; depth <= 2; depth++) {
    const firstRow = Math.max(0, top - depth)
    const lastRow = Math.min(height - 1, bottom + depth)
    for (let row = firstRow; row <= lastRow; row++) {
      for (let column = 0; column < width; column++) {
        const i = row * width + column
        if (ring[i] !== 0) continue
        const touches =
          (column > 0 && ring[i - 1] === depth) ||
          (column < width - 1 && ring[i + 1] === depth) ||
          (row > 0 && ring[i - width] === depth) ||
          (row < height - 1 && ring[i + width] === depth)
        if (!touches || alike(i)) continue
        ring[i] = depth + 1

        // How far this pixel is from the old color, and how far the line itself is:
        // the line's own color is whichever neighbor differs most from the old one.
        const r = shade(i, 0) - oldRed
        const g = shade(i, 1) - oldGreen
        const b = shade(i, 2) - oldBlue
        let most = 0
        let along = 0
        for (let ny = Math.max(0, row - 1); ny <= Math.min(height - 1, row + 1); ny++) {
          for (let nx = Math.max(0, column - 1); nx <= Math.min(width - 1, column + 1); nx++) {
            const n = ny * width + nx
            const nr = shade(n, 0) - oldRed
            const ng = shade(n, 1) - oldGreen
            const nb = shade(n, 2) - oldBlue
            const distance = nr * nr + ng * ng + nb * nb
            if (distance > most) {
              most = distance
              along = r * nr + g * ng + b * nb
            }
          }
        }
        const old = 1 - Math.min(1, along / most)
        edge.push(
          i * 4,
          oldRed + r + old * (red - oldRed),
          oldGreen + g + old * (green - oldGreen),
          oldBlue + b + old * (blue - oldBlue),
        )
      }
    }
  }

  for (let n = 0; n < edge.length; n += 4) {
    data[edge[n]] = edge[n + 1]
    data[edge[n] + 1] = edge[n + 2]
    data[edge[n] + 2] = edge[n + 3]
    data[edge[n] + 3] = 255
  }
  data.set([red, green, blue, 255], start * 4)
  const filled = pixels[start]
  for (let i = top * width; i < (bottom + 1) * width; i++) if (ring[i] === 1) pixels[i] = filled
  return true
}
