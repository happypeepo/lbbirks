import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import * as tf from '@tensorflow/tfjs-core'
import { categories } from '../packages/shared/game.ts'
import {
  MODEL_PIXEL_COUNT,
  preprocessImageData,
  type RasterSource,
} from '../apps/web/src/ai/preprocess.ts'
import {
  DoodleNetRuntime,
  type ClassificationResult,
} from '../apps/web/src/ai/model.ts'
import {
  InferenceScheduler,
  MAX_AI_CHAT_ENTRIES,
  appendAiChatEntry,
  formatAiGuessEntry,
  type AiGuessChatEntry,
  type DisplayedGuess,
  type SchedulerClock,
} from '../apps/web/src/ai/scheduler.ts'

const ROOT = resolve(import.meta.dirname, '..')
const MODEL_DIR = join(ROOT, 'apps', 'web', 'public', 'models', 'doodlenet')

function createRaster(
  width: number,
  height: number,
  bg: readonly [number, number, number, number] = [0, 0, 0, 0],
): RasterSource {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let i = 0; i < data.length; i += 4) {
    data[i] = bg[0]
    data[i + 1] = bg[1]
    data[i + 2] = bg[2]
    data[i + 3] = bg[3]
  }
  return { width, height, data }
}

function drawDisc(
  raster: RasterSource,
  cx: number,
  cy: number,
  radius: number,
  rgba: readonly [number, number, number, number] = [0, 0, 0, 255],
): void {
  const r2 = radius * radius
  const x0 = Math.max(0, Math.floor(cx - radius))
  const x1 = Math.min(raster.width - 1, Math.ceil(cx + radius))
  const y0 = Math.max(0, Math.floor(cy - radius))
  const y1 = Math.min(raster.height - 1, Math.ceil(cy + radius))
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const dx = x - cx
      const dy = y - cy
      if (dx * dx + dy * dy <= r2) {
        const idx = (y * raster.width + x) * 4
        raster.data[idx] = rgba[0]
        raster.data[idx + 1] = rgba[1]
        raster.data[idx + 2] = rgba[2]
        raster.data[idx + 3] = rgba[3]
      }
    }
  }
}

function drawSegment(
  raster: RasterSource,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  radius: number,
  rgba: readonly [number, number, number, number] = [0, 0, 0, 255],
): void {
  const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0)))
  for (let i = 0; i <= steps; i++) {
    const t = i / steps
    drawDisc(raster, x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, radius, rgba)
  }
}

function drawSun(
  raster: RasterSource,
  cx: number,
  cy: number,
  radius: number,
  strokeRadius: number,
  rgba: readonly [number, number, number, number] = [0, 0, 0, 255],
): void {
  const circleSteps = 72
  for (let i = 0; i < circleSteps; i++) {
    const a0 = (i / circleSteps) * Math.PI * 2
    const a1 = ((i + 1) / circleSteps) * Math.PI * 2
    drawSegment(
      raster,
      cx + Math.cos(a0) * radius,
      cy + Math.sin(a0) * radius,
      cx + Math.cos(a1) * radius,
      cy + Math.sin(a1) * radius,
      strokeRadius,
      rgba,
    )
  }
  const rays = 8
  for (let i = 0; i < rays; i++) {
    const a = (i / rays) * Math.PI * 2
    drawSegment(
      raster,
      cx + Math.cos(a) * (radius * 1.35),
      cy + Math.sin(a) * (radius * 1.35),
      cx + Math.cos(a) * (radius * 2.1),
      cy + Math.sin(a) * (radius * 2.1),
      strokeRadius,
      rgba,
    )
  }
}

function createDiskModelIOHandler(dir: string): tf.io.IOHandler {
  return {
    load: async () => {
      const json = JSON.parse(readFileSync(join(dir, 'model.json'), 'utf8'))
      const manifest = json.weightsManifest[0]
      const buffers = manifest.paths.map((p: string) => readFileSync(join(dir, p)))
      const combined = Buffer.concat(buffers)
      const weightData = combined.buffer.slice(
        combined.byteOffset,
        combined.byteOffset + combined.byteLength,
      )
      return {
        modelTopology: json.modelTopology,
        format: json.format,
        generatedBy: json.generatedBy,
        convertedBy: json.convertedBy,
        weightSpecs: manifest.weights,
        weightData,
      }
    },
  }
}

test('bundled DoodleNet artifacts match verified SHA-256 digests and 345-class vocabulary', () => {
  const expected: Record<string, string> = {
    'model.json': 'b652eae4c567f2fff69c37b2f365f8622ad2712d88d32c7ac9187700266c0e46',
    'group1-shard1of1.bin': '91111f7bb89a7c41983e75d53f33c26b997d77d08a5c2801cbf51f07c443df83',
    'class_names.txt': '1bd82a29940199b411bf0ea54f3a1ee894c9f97bcffc674a369f037a770cbf5c',
  }
  for (const [file, digest] of Object.entries(expected)) {
    const actual = createHash('sha256').update(readFileSync(join(MODEL_DIR, file))).digest('hex')
    assert.equal(actual, digest, `SHA-256 mismatch for ${file}`)
  }

  const modelLabels = readFileSync(join(MODEL_DIR, 'class_names.txt'), 'utf8')
    .trimEnd()
    .split('\n')
    .map(label => label.replaceAll('_', ' '))

  assert.equal(modelLabels.length, 345)
  assert.deepEqual(modelLabels, [...categories])
})

test('fallback TF.js backends stay lazily unloaded until requested and fall back cleanly', async () => {
  // Default import of model.ts must register only wasm, keeping webgl and cpu off the initial path.
  assert.ok(tf.findBackendFactory('wasm'), 'wasm backend should be eagerly available')
  assert.equal(tf.findBackendFactory('webgl'), null, 'webgl backend must not be eagerly imported')
  assert.equal(tf.findBackendFactory('cpu'), null, 'cpu backend must not be eagerly imported')

  const cpuOnly = new DoodleNetRuntime({
    modelSource: createDiskModelIOHandler(MODEL_DIR),
    preferredBackends: ['cpu'],
    cacheKey: null,
  })
  try {
    const snap = await cpuOnly.load()
    assert.equal(snap.status, 'ready')
    assert.equal(snap.backend, 'cpu')
    assert.ok(tf.findBackendFactory('cpu'), 'cpu backend should load on demand')
    assert.equal(tf.findBackendFactory('webgl'), null, 'webgl must still remain unloaded when cpu is used')
  } finally {
    cpuOnly.dispose()
  }

  // Requesting webgl before cpu in Node (no WebGL context) lazily attempts webgl and falls back cleanly to cpu.
  const baseline = tf.memory().numTensors
  const fallback = new DoodleNetRuntime({
    modelSource: createDiskModelIOHandler(MODEL_DIR),
    preferredBackends: ['webgl', 'cpu'],
    cacheKey: null,
  })
  try {
    const snap = await fallback.load()
    assert.equal(snap.status, 'ready')
    assert.equal(snap.backend, 'cpu')

    // Explicit webgl-only request fails cleanly without leaking tensors, and retry(['cpu']) recovers.
    const webglOnly = await fallback.retry(['webgl'])
    assert.equal(webglOnly.status, 'error')
    assert.equal(tf.memory().numTensors, baseline)

    const retried = await fallback.retry(['cpu'])
    assert.equal(retried.status, 'ready')
    assert.equal(retried.backend, 'cpu')
  } finally {
    fallback.dispose()
  }
  assert.equal(tf.memory().numTensors, baseline)
})

test('preprocessImageData handles blank, transparent, opaque white, colored ink, and bbox vs full', () => {
  // Blank transparent & blank opaque white canvases return null
  assert.equal(preprocessImageData(createRaster(128, 128, [0, 0, 0, 0])), null)
  assert.equal(preprocessImageData(createRaster(128, 128, [255, 255, 255, 255])), null)

  // Single stray pixel is ignored as noise
  const speck = createRaster(128, 128, [0, 0, 0, 0])
  speck.data[0] = 0
  speck.data[3] = 255
  assert.equal(preprocessImageData(speck), null)

  // Transparent canvas (Surface.tsx style) with black stroke
  const transparent = createRaster(256, 256, [0, 0, 0, 0])
  drawSegment(transparent, 40, 128, 216, 128, 6, [0, 0, 0, 255])
  const tOut = preprocessImageData(transparent)
  assert.ok(tOut)
  assert.equal(tOut.pixels.length, MODEL_PIXEL_COUNT)
  for (const v of tOut.pixels) {
    assert.ok(Number.isFinite(v) && v >= 0 && v <= 1)
  }
  assert.ok(tOut.pixels.some(v => v > 0.7))

  // Opaque white canvas with black stroke produces identical output to transparent canvas
  const opaque = createRaster(256, 256, [255, 255, 255, 255])
  drawSegment(opaque, 40, 128, 216, 128, 6, [0, 0, 0, 255])
  const oOut = preprocessImageData(opaque)
  assert.ok(oOut)
  assert.equal(oOut.fingerprint, tOut.fingerprint)

  // Colored strokes (red on white, blue on transparent) produce strong ink intensity
  const coloredWhite = createRaster(256, 256, [255, 255, 255, 255])
  drawSegment(coloredWhite, 40, 128, 216, 128, 6, [255, 0, 0, 255])
  const cwOut = preprocessImageData(coloredWhite)
  assert.ok(cwOut)
  assert.equal(cwOut.fingerprint, tOut.fingerprint)

  const coloredTrans = createRaster(256, 256, [0, 0, 0, 0])
  drawSegment(coloredTrans, 40, 128, 216, 128, 6, [20, 90, 255, 255])
  const ctOut = preprocessImageData(coloredTrans)
  assert.ok(ctOut)
  assert.ok(ctOut.pixels.some(v => v > 0.7))

  // Small drawing in top-left corner: bbox centers it while full keeps it squashed in corner
  const corner = createRaster(512, 512, [0, 0, 0, 0])
  drawSun(corner, 64, 64, 24, 4, [0, 0, 0, 255])
  const bboxOut = preprocessImageData(corner, { mode: 'bbox' })
  const fullOut = preprocessImageData(corner, { mode: 'full' })
  assert.ok(bboxOut && fullOut)

  const bboxNonZero = bboxOut.pixels.filter(v => v > 0.05).length
  const fullNonZero = fullOut.pixels.filter(v => v > 0.05).length
  assert.ok(
    bboxNonZero > fullNonZero * 2,
    `Expected bbox (${bboxNonZero}) to have >2x active pixels vs full (${fullNonZero})`,
  )
  // Center of 28x28 should have ink around it in bbox mode, whereas bottom-right is empty in full mode
  let fullRightHalfSum = 0
  let bboxRightHalfSum = 0
  for (let y = 0; y < 28; y++) {
    for (let x = 14; x < 28; x++) {
      fullRightHalfSum += fullOut.pixels[y * 28 + x]
      bboxRightHalfSum += bboxOut.pixels[y * 28 + x]
    }
  }
  assert.equal(fullRightHalfSum, 0)
  assert.ok(bboxRightHalfSum > 5)

  // Reusable 56x56 scratch buffers must neither alias returned pixels nor leak stale values across calls
  const dense = createRaster(256, 256, [0, 0, 0, 255])
  const denseOut = preprocessImageData(dense, { mode: 'bbox' })
  assert.ok(denseOut)
  const edge = createRaster(256, 256, [0, 0, 0, 0])
  drawSegment(edge, 0, 0, 40, 40, 4, [0, 0, 0, 255])
  const edgeFirst = preprocessImageData(edge, { mode: 'bbox' })
  const edgeSecond = preprocessImageData(edge, { mode: 'bbox' })
  assert.ok(edgeFirst && edgeSecond)
  assert.notEqual(edgeFirst.pixels, edgeSecond.pixels, 'returned Float32Array must be freshly allocated')
  assert.deepEqual(edgeFirst.pixels, edgeSecond.pixels)
  // Top-left padded cell (outside [0,256) source bounds) must be strictly zero, never stale ink from dense
  assert.equal(edgeFirst.pixels[0], 0)

  // Unaligned byteOffset Uint8ClampedArray produces identical output to aligned buffer
  const unalignedBuf = new ArrayBuffer(edge.data.byteLength + 1)
  const unalignedData = new Uint8ClampedArray(unalignedBuf, 1, edge.data.byteLength)
  unalignedData.set(edge.data)
  const unalignedOut = preprocessImageData({ width: edge.width, height: edge.height, data: unalignedData })
  assert.ok(unalignedOut)
  assert.equal(unalignedOut.fingerprint, edgeFirst.fingerprint)
  assert.deepEqual(unalignedOut.pixels, edgeFirst.pixels)
})

test('real DoodleNet TF.js model classifies drawings with valid softmax and zero tensor leaks over 120 runs', async () => {
  const runtime = new DoodleNetRuntime({
    modelSource: createDiskModelIOHandler(MODEL_DIR),
    preferredBackends: ['cpu'],
    cacheKey: null,
  })

  try {
    const snap = await runtime.load()
    assert.equal(snap.status, 'ready')
    assert.equal(snap.backend, 'cpu')
    assert.ok(snap.loadMs !== null && snap.loadMs >= 0)
    assert.ok(snap.warmupMs !== null && snap.warmupMs >= 0)

    // Draw a small sun in the corner of a 512x512 Surface-like transparent canvas
    const sunCanvas = createRaster(512, 512, [0, 0, 0, 0])
    drawSun(sunCanvas, 110, 110, 40, 5, [0, 0, 0, 255])
    const preBbox = preprocessImageData(sunCanvas, { mode: 'bbox' })
    assert.ok(preBbox)

    const baselineTensors = tf.memory().numTensors
    const first = await runtime.classify(preBbox.pixels)

    assert.equal(first.scores.length, 345)
    let sum = 0
    for (const p of first.scores) {
      assert.ok(Number.isFinite(p) && p >= 0 && p <= 1)
      sum += p
    }
    assert.ok(Math.abs(sum - 1) < 1e-3, `Expected softmax sum ~1.0, got ${sum}`)
    assert.equal(first.top5.length, 5)
    assert.equal(
      first.top5[0].label,
      'sun',
      `Expected "sun" as top-1 for bbox-cropped corner sun, got: ${first.top5.map(p => `${p.label}(${p.confidence.toFixed(2)})`).join(', ')}`,
    )
    assert.ok(first.top5[0].confidence >= 0.7, `Expected >=70% confidence for sun, got ${first.top5[0].confidence}`)

    // Also verify a large Surface.tsx-scale (512x512, lineWidth=10) sun recognizes at >=70%
    const largeSun = createRaster(512, 512, [0, 0, 0, 0])
    drawSun(largeSun, 256, 256, 80, 5, [0, 0, 0, 255])
    const preLarge = preprocessImageData(largeSun, { mode: 'bbox' })
    assert.ok(preLarge)
    const largeRes = await runtime.classify(preLarge.pixels)
    assert.equal(largeRes.top5[0].label, 'sun')
    assert.ok(largeRes.top5[0].confidence >= 0.7, `Expected >=70% for large sun, got ${largeRes.top5[0].confidence}`)

    // Run 120 inferences (a full 60-second round) and verify zero tensor leaks
    for (let i = 0; i < 120; i++) {
      const res = await runtime.classify(preBbox.pixels)
      assert.equal(res.tensorCount, baselineTensors)
    }
    assert.equal(tf.memory().numTensors, baselineTensors)
  } finally {
    runtime.dispose()
  }
})

function createManualClock(): {
  clock: SchedulerClock
  tickCount: () => number
  hasActiveTimer: () => boolean
} {
  let cb: (() => void) | null = null
  let ticks = 0
  return {
    clock: {
      setInterval: fn => {
        cb = fn
        return 1
      },
      clearInterval: () => {
        cb = null
      },
      yieldToMain: undefined,
    },
    tickCount: () => {
      if (cb) {
        ticks++
        cb()
      }
      return ticks
    },
    hasActiveTimer: () => cb !== null,
  }
}

function makeScores(id: number, confidence: number): ClassificationResult {
  const scores = new Float32Array(345)
  scores[id] = confidence
  return {
    scores,
    latencyMs: 3.5,
    tensorCount: 16,
    top5: [{ id, label: categories[id], confidence }],
  }
}

test('InferenceScheduler handles threshold drop, unchanged skip, blank reset, duplicate suppression, stale discard, and in-flight guard', async () => {
  let activeRaster = createRaster(64, 64, [0, 0, 0, 0])
  let classifyCalls = 0
  let activeInFlight = 0
  let maxConcurrent = 0
  let nextResult: () => Promise<ClassificationResult> = async () => makeScores(6, 0.42)
  const emitted: DisplayedGuess[] = []
  const manual = createManualClock()

  const scheduler = new InferenceScheduler({
    getSnapshot: () => activeRaster,
    classify: async () => {
      classifyCalls++
      activeInFlight++
      maxConcurrent = Math.max(maxConcurrent, activeInFlight)
      try {
        return await nextResult()
      } finally {
        activeInFlight--
      }
    },
    onGuess: g => emitted.push(g),
    clock: manual.clock,
  })

  // 1. Blank canvas does not invoke classify
  await scheduler.step()
  assert.equal(classifyCalls, 0)
  assert.equal(scheduler.getState().isBlank, true)

  // 2. Draw ink: 0.69 does NOT qualify before tick 60, 0.70 DOES qualify
  drawSegment(activeRaster, 10, 32, 54, 32, 4)
  nextResult = async () => makeScores(6, 0.69) // sun @ 69%
  await scheduler.step() // tick 2
  assert.equal(classifyCalls, 1)
  assert.equal(scheduler.getState().qualifyingGuess, null)
  assert.equal(emitted.length, 0)

  // 3. Unchanged canvas skips redundant classify call
  await scheduler.step() // tick 3
  assert.equal(classifyCalls, 1)
  assert.equal(scheduler.getState().skippedCount, 1)

  // 4. Advance to tick 59 with unchanged canvas (still below 70% threshold, still 1 classify call!)
  for (let t = 4; t <= 59; t++) {
    await scheduler.step()
  }
  assert.equal(scheduler.getState().tick, 59)
  assert.equal(classifyCalls, 1)
  assert.equal(scheduler.getState().qualifyingGuess, null)

  // 5. Tick 60 drops threshold to 35% -> cached 0.69 score immediately qualifies WITHOUT re-running model!
  await scheduler.step() // tick 60
  assert.equal(classifyCalls, 1)
  assert.equal(scheduler.getState().currentThreshold, 0.35)
  assert.equal(scheduler.getState().displayedGuess?.id, 6)
  assert.equal(emitted.length, 1)

  // 6. Tick 61 with unchanged canvas suppresses consecutive duplicate display
  await scheduler.step() // tick 61
  assert.equal(scheduler.getState().suppressedDuplicate, true)
  assert.equal(emitted.length, 1)

  // 7. Boundary check at tick >= 60: 0.34 fails, 0.35 passes
  drawSegment(activeRaster, 10, 14, 54, 14, 4) // change canvas
  nextResult = async () => makeScores(12, 0.34) // apple @ 34%
  await scheduler.step() // tick 62
  assert.equal(classifyCalls, 2)
  assert.equal(scheduler.getState().qualifyingGuess, null)
  assert.equal(emitted.length, 1)

  drawSegment(activeRaster, 10, 50, 54, 50, 4) // change canvas again
  nextResult = async () => makeScores(12, 0.35) // apple @ 35%
  await scheduler.step() // tick 63
  assert.equal(classifyCalls, 3)
  assert.equal(scheduler.getState().displayedGuess?.id, 12)
  assert.equal(emitted.length, 2)

  // 8. Blank canvas clears cached guess
  activeRaster = createRaster(64, 64, [0, 0, 0, 0])
  await scheduler.step() // tick 64
  assert.equal(scheduler.getState().isBlank, true)
  assert.equal(scheduler.getState().displayedGuess, null)

  // 9. Reset to tick 1 and verify exact 0.70 boundary before tick 60
  scheduler.reset()
  drawSegment(activeRaster, 12, 12, 52, 52, 4)
  nextResult = async () => makeScores(140, 0.70) // circle @ 70%
  await scheduler.step() // tick 1
  assert.equal(scheduler.getState().displayedGuess?.id, 140)
  assert.equal(emitted.length, 3)

  // 10. Max 1 in-flight inference + stale result discarded after clear()
  let resolveSlow!: (v: ClassificationResult) => void
  nextResult = () =>
    new Promise<ClassificationResult>(resolve => {
      resolveSlow = resolve
    })
  drawSegment(activeRaster, 52, 12, 12, 52, 4) // change canvas

  const pendingStep = scheduler.step() // starts slow classify
  assert.equal(scheduler.getState().inFlight, true)
  const callsBeforeOverlap = classifyCalls

  // Firing another step while in-flight must NOT start a second concurrent classify
  drawSegment(activeRaster, 20, 10, 20, 54, 4)
  await scheduler.step()
  assert.equal(classifyCalls, callsBeforeOverlap)
  assert.equal(maxConcurrent, 1)

  // Clear mid-flight -> resolving slow promise must be discarded as stale!
  scheduler.clear()
  resolveSlow(makeScores(211, 0.99)) // star @ 99% (stale)
  await pendingStep

  assert.equal(scheduler.getState().discardedCount, 1)
  assert.equal(scheduler.getState().displayedGuess, null)
  assert.equal(emitted.length, 3)
})

test('DoodleNetRuntime dispose() during in-flight load and warmup error leak zero tensors', async () => {
  await import('@tensorflow/tfjs-backend-cpu')
  await tf.setBackend('cpu')
  await tf.ready()
  const baseline = tf.memory().numTensors

  // 1. Delayed IOHandler disposed before load completes -> zero leaked model weight tensors
  let releaseLoad!: () => void
  const baseHandler = createDiskModelIOHandler(MODEL_DIR)
  const delayedHandler: tf.io.IOHandler = {
    load: async () => {
      await new Promise<void>(resolve => {
        releaseLoad = resolve
      })
      return baseHandler.load!()
    },
  }

  const runtime = new DoodleNetRuntime({
    modelSource: delayedHandler,
    preferredBackends: ['cpu'],
    cacheKey: null,
  })
  const loadPromise = runtime.load()
  // Allow selectBackend() to finish and enter delayedHandler.load()
  await new Promise(resolve => setTimeout(resolve, 10))
  runtime.dispose()
  releaseLoad()
  const snap = await loadPromise
  assert.equal(snap.status, 'idle')
  assert.equal(tf.memory().numTensors, baseline)

  // 2. Warmup failure (valid model loads weights cleanly, then warmup predict throws on [1,28,28,1]) -> zero leaked tensors
  const mismatchedInputHandler: tf.io.IOHandler = {
    load: async () => ({
      format: 'layers-model',
      modelTopology: {
        keras_version: '2.2.4-tf',
        backend: 'tensorflow',
        model_config: {
          class_name: 'Sequential',
          config: {
            name: 'warmup_fail_test',
            layers: [
              {
                class_name: 'Dense',
                config: {
                  name: 'dense',
                  trainable: true,
                  dtype: 'float32',
                  batch_input_shape: [null, 4],
                  units: 2,
                  activation: 'linear',
                  use_bias: true,
                },
              },
            ],
          },
        },
      },
      weightSpecs: [
        { name: 'dense/kernel', shape: [4, 2], dtype: 'float32' },
        { name: 'dense/bias', shape: [2], dtype: 'float32' },
      ],
      weightData: new Float32Array(10).buffer,
    }),
  }

  const failingRuntime = new DoodleNetRuntime({
    modelSource: mismatchedInputHandler,
    preferredBackends: ['cpu'],
    cacheKey: null,
  })
  const failSnap = await failingRuntime.load()
  assert.equal(failSnap.status, 'error')
  assert.ok(failSnap.error)
  assert.equal(tf.memory().numTensors, baseline)
  failingRuntime.dispose()
})

test('InferenceScheduler discards in-flight results on stop() or blank canvas and catches classify errors', async () => {
  let activeRaster = createRaster(64, 64, [0, 0, 0, 0])
  drawSegment(activeRaster, 10, 32, 54, 32, 4)

  const emitted: DisplayedGuess[] = []
  const errors: unknown[] = []
  let resolveClassify!: (v: ClassificationResult) => void
  let rejectClassify!: (err: Error) => void

  const scheduler = new InferenceScheduler({
    getSnapshot: () => activeRaster,
    classify: () =>
      new Promise<ClassificationResult>((resolve, reject) => {
        resolveClassify = resolve
        rejectClassify = reject
      }),
    onGuess: g => emitted.push(g),
    onError: err => errors.push(err),
    clock: createManualClock().clock,
  })

  // 1. Canvas becomes blank mid-flight -> late prediction must be discarded and never overwrite blank state
  const step1 = scheduler.step()
  assert.equal(scheduler.getState().inFlight, true)
  activeRaster = createRaster(64, 64, [0, 0, 0, 0]) // canvas goes blank
  await scheduler.step() // blank tick bumps epoch
  resolveClassify(makeScores(6, 0.99))
  await step1
  assert.equal(scheduler.getState().isBlank, true)
  assert.equal(scheduler.getState().displayedGuess, null)
  assert.equal(scheduler.getState().discardedCount, 1)
  assert.equal(emitted.length, 0)

  // 2. stop() during in-flight + classify rejection -> discarded cleanly without unhandled rejection or onError
  drawSegment(activeRaster, 10, 32, 54, 32, 4)
  const step2 = scheduler.step()
  scheduler.stop()
  rejectClassify(new Error('DoodleNet model is not ready'))
  await step2
  assert.equal(scheduler.getState().discardedCount, 2)
  assert.equal(errors.length, 0)

  // 3. Active-epoch classify rejection -> caught cleanly and forwarded to onError
  const step3 = scheduler.step()
  rejectClassify(new Error('backend failure'))
  await step3
  assert.equal(errors.length, 1)
  assert.equal(scheduler.getState().inFlight, false)
})

test('InferenceScheduler live 500ms chatLog emits thinking/guess/system entries, uses cached scores, skips blank, and caps at MAX_AI_CHAT_ENTRIES', async () => {
  // Pure helper checks: formatAiGuessEntry + appendAiChatEntry cap
  const thinking = formatAiGuessEntry({ tick: 1, label: 'sun', confidence: 0.42, qualifies: false, timestamp: 1000 })
  assert.equal(thinking.kind, 'thinking')
  assert.equal(thinking.text, 'Hmm… maybe sun?')
  assert.equal(thinking.label, 'sun')
  assert.equal(thinking.confidence, 0.42)
  assert.equal(thinking.timestamp, 1000)

  const qualifying = formatAiGuessEntry({ tick: 2, label: 'sun', confidence: 0.88, qualifies: true, timestamp: 1500 })
  assert.equal(qualifying.kind, 'guess')
  assert.equal(qualifying.text, 'Is it a sun?')

  let cappedLog: readonly AiGuessChatEntry[] = []
  for (let i = 1; i <= MAX_AI_CHAT_ENTRIES + 15; i++) {
    cappedLog = appendAiChatEntry(
      cappedLog,
      formatAiGuessEntry({ tick: i, label: 'sun', confidence: 0.9, qualifies: true, timestamp: i * 500 }),
    )
  }
  assert.equal(cappedLog.length, MAX_AI_CHAT_ENTRIES)
  assert.equal(cappedLog[0].tick, 16)
  assert.equal(cappedLog[cappedLog.length - 1].tick, MAX_AI_CHAT_ENTRIES + 15)

  // Scheduler integration checks
  let activeRaster = createRaster(64, 64, [0, 0, 0, 0])
  let classifyCalls = 0
  let nextResult: () => Promise<ClassificationResult> = async () => makeScores(6, 0.52) // sun @ 52%

  const scheduler = new InferenceScheduler({
    getSnapshot: () => activeRaster,
    classify: async () => {
      classifyCalls++
      return await nextResult()
    },
    clock: createManualClock().clock,
    totalTicks: MAX_AI_CHAT_ENTRIES + 20,
  })

  // 1. Blank canvas stays completely quiet
  await scheduler.step() // tick 1
  await scheduler.step() // tick 2
  assert.equal(classifyCalls, 0)
  assert.equal(scheduler.getState().chatLog.length, 0)

  // 2. Non-blank below 70% threshold emits 'thinking'
  drawSegment(activeRaster, 10, 32, 54, 32, 4)
  await scheduler.step() // tick 3
  assert.equal(classifyCalls, 1)
  let log = scheduler.getState().chatLog
  assert.equal(log.length, 1)
  assert.equal(log[0].kind, 'thinking')
  assert.equal(log[0].tick, 3)
  assert.equal(log[0].label, 'sun')
  assert.equal(log[0].text, 'Hmm… maybe sun?')

  // 3. Unchanged canvas on next tick still appends live chat entry via cached scores WITHOUT extra classify()
  await scheduler.step() // tick 4
  assert.equal(classifyCalls, 1)
  log = scheduler.getState().chatLog
  assert.equal(log.length, 2)
  assert.equal(log[1].kind, 'thinking')
  assert.equal(log[1].tick, 4)

  // 4. Canvas change crossing threshold emits 'guess', and unchanged tick after that STILL posts 'guess'
  //    even though displayedGuess suppresses consecutive duplicates
  drawSegment(activeRaster, 10, 16, 54, 16, 4)
  nextResult = async () => makeScores(6, 0.86) // sun @ 86%
  await scheduler.step() // tick 5
  assert.equal(classifyCalls, 2)
  await scheduler.step() // tick 6 (unchanged canvas, duplicate suppressed on displayedGuess)
  assert.equal(classifyCalls, 2)
  assert.equal(scheduler.getState().suppressedDuplicate, true)

  log = scheduler.getState().chatLog
  assert.equal(log.length, 4)
  assert.equal(log[2].kind, 'guess')
  assert.equal(log[2].tick, 5)
  assert.equal(log[2].text, 'Is it a sun?')
  assert.equal(log[3].kind, 'guess')
  assert.equal(log[3].tick, 6)
  assert.equal(log[3].text, 'Is it a sun?')

  // 5. clear() appends 'system' entry ("Canvas cleared"), and subsequent blank ticks stay quiet
  scheduler.clear()
  activeRaster = createRaster(64, 64, [0, 0, 0, 0])
  await scheduler.step() // tick 7 (blank)
  log = scheduler.getState().chatLog
  assert.equal(log.length, 5)
  assert.equal(log[4].kind, 'system')
  assert.equal(log[4].text, 'Canvas cleared')

  // 6. reset() clears chatLog cleanly for a new round
  scheduler.reset()
  assert.equal(scheduler.getState().chatLog.length, 0)

  // 7. Running > MAX_AI_CHAT_ENTRIES non-blank ticks caps chatLog at MAX_AI_CHAT_ENTRIES without extra classify calls
  drawSegment(activeRaster, 12, 12, 52, 52, 4)
  classifyCalls = 0
  for (let i = 0; i < MAX_AI_CHAT_ENTRIES + 10; i++) {
    await scheduler.step()
  }
  assert.equal(classifyCalls, 1)
  log = scheduler.getState().chatLog
  assert.equal(log.length, MAX_AI_CHAT_ENTRIES)
  assert.equal(log[0].tick, 11)
  assert.equal(log[log.length - 1].tick, MAX_AI_CHAT_ENTRIES + 10)
})
