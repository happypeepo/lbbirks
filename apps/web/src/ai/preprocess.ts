export const MODEL_INPUT_SIZE = 28
export const MODEL_PIXEL_COUNT = MODEL_INPUT_SIZE * MODEL_INPUT_SIZE

export type PreprocessMode = 'bbox' | 'full'

export type RasterSource = {
  readonly width: number
  readonly height: number
  readonly data: Uint8ClampedArray
}

export type PreprocessOptions = {
  mode?: PreprocessMode
  /** Minimum bounding-box side in source pixels so tiny dots do not explode to fill 28x28. */
  minBboxSize?: number
  /** Padding ratio applied on each side of the tight bounding box (0.15 => 15% per side). */
  paddingRatio?: number
}

export type PreprocessedCanvas = {
  pixels: Float32Array
  fingerprint: string
  mode: PreprocessMode
  inkPixels: number
  bbox: { minX: number; minY: number; maxX: number; maxY: number }
}

const INK_PIXEL_THRESHOLD = 0.05
const MIN_INK_SUM = 2.0
// Minimum alpha that can reach INK_PIXEL_THRESHOLD (13/255 = 0.051 > 0.05; 12/255 = 0.047 < 0.05).
const MIN_INK_ALPHA = 13
const SUB_GRID = MODEL_INPUT_SIZE * 2
// Module-internal scratch buffers reused across synchronous calls to avoid per-tick 56x56 allocations.
const subScratch = new Float32Array(SUB_GRID * SUB_GRID)
const dilatedScratch = new Float32Array(SUB_GRID * SUB_GRID)

/**
 * Computes normalized ink intensity in [0, 1] for an RGBA pixel.
 * Works uniformly for both transparent-background canvases (Surface.tsx, alpha=0 background)
 * and opaque white-background canvases (rgb(255,255,255) background), including colored strokes.
 */
export function pixelInk(r: number, g: number, b: number, a: number): number {
  if (a === 0) return 0
  const minChannel = r < g ? (r < b ? r : b) : (g < b ? g : b)
  if (minChannel === 255) return 0
  return ((255 - minChannel) * a) / 65025
}

/** Fast FNV-1a 32-bit fingerprint over the quantized 28x28 model input buffer. */
export function fingerprintPixels(pixels: Float32Array): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < pixels.length; i++) {
    hash ^= Math.round(pixels[i] * 255)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

/**
 * Preprocesses an ImageData snapshot into a [28*28] float32 buffer in [0, 1]
 * (0 = empty background, 1 = full ink) matching DoodleNet's Quick, Draw! training input.
 * Returns null if the canvas is blank or contains negligible noise.
 * Never accepts or uses any target word.
 */
export function preprocessImageData(
  source: RasterSource,
  options: PreprocessOptions = {},
): PreprocessedCanvas | null {
  const { width, height, data } = source
  if (width <= 0 || height <= 0 || data.length < width * height * 4) {
    return null
  }

  const pixelCount = width * height
  const pixels32 =
    (data.byteOffset & 3) === 0
      ? new Uint32Array(data.buffer, data.byteOffset, pixelCount)
      : null

  let minX = width
  let minY = height
  let maxX = -1
  let maxY = -1
  let inkPixels = 0
  let inkSum = 0

  for (let y = 0; y < height; y++) {
    const rowPixel = y * width
    const rowOffset = rowPixel * 4
    let rowHasInk = false
    for (let x = 0; x < width; x++) {
      if (pixels32 !== null) {
        const px = pixels32[rowPixel + x]
        // Fast-skip transparent (0,0,0,0) and opaque white (255,255,255,255) in one 32-bit check.
        if (px === 0 || px === 0xffffffff) continue
      }
      const idx = rowOffset + x * 4
      const a = data[idx + 3]
      if (a < MIN_INK_ALPHA) continue
      const ink = pixelInk(data[idx], data[idx + 1], data[idx + 2], a)
      if (ink >= INK_PIXEL_THRESHOLD) {
        inkPixels++
        inkSum += ink
        if (x < minX) minX = x
        if (x > maxX) maxX = x
        rowHasInk = true
      }
    }
    if (rowHasInk) {
      if (y < minY) minY = y
      if (y > maxY) maxY = y
    }
  }

  if (inkPixels === 0 || inkSum < MIN_INK_SUM) {
    return null
  }

  const mode: PreprocessMode = options.mode ?? 'bbox'
  let cropX: number
  let cropY: number
  let cropW: number
  let cropH: number

  if (mode === 'full') {
    cropX = 0
    cropY = 0
    cropW = width
    cropH = height
  } else {
    const bw = maxX - minX + 1
    const bh = maxY - minY + 1
    const floor = Math.min(options.minBboxSize ?? 28, Math.min(width, height))
    // Quick, Draw! numpy_bitmap uses total_padding=48 on 256 (~10% per side around pixel ink bbox).
    const paddingRatio = options.paddingRatio ?? 0.1
    const baseSide = Math.max(bw, bh, floor)
    const side = baseSide * (1 + 2 * paddingRatio)
    const cx = (minX + maxX + 1) / 2
    const cy = (minY + maxY + 1) / 2
    cropX = cx - side / 2
    cropY = cy - side / 2
    cropW = side
    cropH = side
  }

  const pixels = new Float32Array(MODEL_PIXEL_COUNT)

  if (mode === 'bbox') {
    // 2x supersampled (56x56) area-average -> adaptive 4-neighbor cross dilation -> 28x28 box average.
    // Restores Quick, Draw!'s ~1.47px stroke width on large drawings without blurring small drawings.
    const grid = SUB_GRID
    const subStepX = cropW / grid
    const subStepY = cropH / grid
    const subArea = subStepX * subStepY
    const sub = subScratch
    sub.fill(0)
    let subMax = 0

    for (let gy = 0; gy < grid; gy++) {
      const sy0 = cropY + gy * subStepY
      const sy1 = sy0 + subStepY
      const yStart = Math.max(0, Math.floor(sy0))
      const yEnd = Math.min(height, Math.ceil(sy1))
      if (yStart >= yEnd) continue

      for (let gx = 0; gx < grid; gx++) {
        const sx0 = cropX + gx * subStepX
        const sx1 = sx0 + subStepX
        const xStart = Math.max(0, Math.floor(sx0))
        const xEnd = Math.min(width, Math.ceil(sx1))
        if (xStart >= xEnd) continue

        let weightedInk = 0
        for (let sy = yStart; sy < yEnd; sy++) {
          const wy = Math.min(sy + 1, sy1) - Math.max(sy, sy0)
          const rowPixel = sy * width
          const rowOffset = rowPixel * 4
          for (let sx = xStart; sx < xEnd; sx++) {
            if (pixels32 !== null) {
              const px = pixels32[rowPixel + sx]
              if (px === 0 || px === 0xffffffff) continue
            }
            const idx = rowOffset + sx * 4
            const a = data[idx + 3]
            if (a === 0) continue
            const ink = pixelInk(data[idx], data[idx + 1], data[idx + 2], a)
            if (ink === 0) continue
            const wx = Math.min(sx + 1, sx1) - Math.max(sx, sx0)
            weightedInk += ink * wx * wy
          }
        }
        const avg = weightedInk / subArea
        sub[gy * grid + gx] = avg
        if (avg > subMax) subMax = avg
      }
    }

    const avgStep28 = (cropW + cropH) / (2 * MODEL_INPUT_SIZE)
    const dilate = Math.max(0, Math.min(1, (avgStep28 - 8) / 6))
    let work = sub

    if (dilate > 0) {
      const dilated = dilatedScratch
      const boost = 1 + 0.2 * dilate
      for (let y = 0; y < grid; y++) {
        const row = y * grid
        for (let x = 0; x < grid; x++) {
          let best = sub[row + x]
          if (x > 0) best = Math.max(best, sub[row + x - 1] * dilate)
          if (x + 1 < grid) best = Math.max(best, sub[row + x + 1] * dilate)
          if (y > 0) best = Math.max(best, sub[row - grid + x] * dilate)
          if (y + 1 < grid) best = Math.max(best, sub[row + grid + x] * dilate)
          const v = best * boost
          dilated[row + x] = v > 1 ? 1 : v
        }
      }
      work = dilated
    } else if (subMax > 0 && subMax < 0.999) {
      const peakGain = Math.min(1 / subMax, 3)
      for (let i = 0; i < sub.length; i++) {
        const v = sub[i] * peakGain
        sub[i] = v > 1 ? 1 : v
      }
    }

    for (let oy = 0; oy < MODEL_INPUT_SIZE; oy++) {
      const r0 = oy * 2 * grid
      const r1 = r0 + grid
      for (let ox = 0; ox < MODEL_INPUT_SIZE; ox++) {
        const x0 = ox * 2
        pixels[oy * MODEL_INPUT_SIZE + ox] =
          (work[r0 + x0] + work[r0 + x0 + 1] + work[r1 + x0] + work[r1 + x0 + 1]) * 0.25
      }
    }
  } else {
    const stepX = cropW / MODEL_INPUT_SIZE
    const stepY = cropH / MODEL_INPUT_SIZE
    const cellArea = stepX * stepY
    let maxVal = 0

    for (let oy = 0; oy < MODEL_INPUT_SIZE; oy++) {
      const sy0 = cropY + oy * stepY
      const sy1 = sy0 + stepY
      const yStart = Math.max(0, Math.floor(sy0))
      const yEnd = Math.min(height, Math.ceil(sy1))
      if (yStart >= yEnd) continue

      for (let ox = 0; ox < MODEL_INPUT_SIZE; ox++) {
        const sx0 = cropX + ox * stepX
        const sx1 = sx0 + stepX
        const xStart = Math.max(0, Math.floor(sx0))
        const xEnd = Math.min(width, Math.ceil(sx1))
        if (xStart >= xEnd) continue

        let weightedInk = 0
        for (let sy = yStart; sy < yEnd; sy++) {
          const wy = Math.min(sy + 1, sy1) - Math.max(sy, sy0)
          const rowPixel = sy * width
          const rowOffset = rowPixel * 4
          for (let sx = xStart; sx < xEnd; sx++) {
            if (pixels32 !== null) {
              const px = pixels32[rowPixel + sx]
              if (px === 0 || px === 0xffffffff) continue
            }
            const idx = rowOffset + sx * 4
            const a = data[idx + 3]
            if (a === 0) continue
            const ink = pixelInk(data[idx], data[idx + 1], data[idx + 2], a)
            if (ink === 0) continue
            const wx = Math.min(sx + 1, sx1) - Math.max(sx, sx0)
            weightedInk += ink * wx * wy
          }
        }
        const avg = weightedInk / cellArea
        pixels[oy * MODEL_INPUT_SIZE + ox] = avg
        if (avg > maxVal) maxVal = avg
      }
    }

    if (maxVal > 0 && maxVal < 0.999) {
      const peakGain = Math.min(1 / maxVal, 3)
      for (let i = 0; i < pixels.length; i++) {
        const v = pixels[i] * peakGain
        pixels[i] = v > 1 ? 1 : v
      }
    }
  }

  return {
    pixels,
    fingerprint: fingerprintPixels(pixels),
    mode,
    inkPixels,
    bbox: { minX, minY, maxX, maxY },
  }
}
