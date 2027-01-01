import { spawn } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import { chromium, webkit } from '@playwright/test'
import * as tf from '@tensorflow/tfjs-core'
import { categories } from '../packages/shared/game.ts'
import { bestGuess } from '../apps/web/src/ai/predict.ts'
import { preprocessImageData } from '../apps/web/src/ai/preprocess.ts'
import { DoodleNetRuntime } from '../apps/web/src/ai/model.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const MODEL_DIR = join(ROOT, 'apps', 'web', 'public', 'models', 'doodlenet')
const WASM_DIR = join(ROOT, 'apps', 'web', 'public', 'tfjs-wasm')
const DIST_ASSETS_DIR = join(ROOT, 'apps', 'web', 'dist', 'assets')

const QUICKDRAW_CATEGORIES = [
  'sun',
  'clock',
  'house',
  'cat',
  'apple',
  'airplane',
  'bicycle',
  'fish',
  'star',
  'umbrella',
  'eyeglasses',
  'guitar',
  'smiley face',
  'tree',
  'car',
]

const COMPLETIONS = [0.2, 0.4, 0.6, 0.8, 1.0]

function parseArgs(argv) {
  const opts = { only: null, perCategory: 25 }
  for (const arg of argv) {
    if (arg.startsWith('--only=')) opts.only = arg.slice('--only='.length)
    else if (arg.startsWith('--per-category=')) opts.perCategory = Number(arg.slice('--per-category='.length))
  }
  return opts
}

function percentile(sorted, p) {
  if (sorted.length === 0) return 0
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[idx]
}

function formatKB(bytes) {
  return `${(bytes / 1024).toFixed(2)} kB`
}

function measureAssets() {
  const entries = []
  const inspectFile = (label, fullPath) => {
    if (!existsSync(fullPath)) return
    const buf = readFileSync(fullPath)
    entries.push({
      label,
      rawBytes: buf.length,
      gzipBytes: gzipSync(buf, { level: 9 }).length,
    })
  }

  inspectFile('models/doodlenet/model.json', join(MODEL_DIR, 'model.json'))
  inspectFile('models/doodlenet/group1-shard1of1.bin', join(MODEL_DIR, 'group1-shard1of1.bin'))
  inspectFile('models/doodlenet/class_names.txt', join(MODEL_DIR, 'class_names.txt'))

  if (existsSync(WASM_DIR)) {
    for (const f of readdirSync(WASM_DIR).filter(x => x.endsWith('.wasm')).sort()) {
      inspectFile(`tfjs-wasm/${f}`, join(WASM_DIR, f))
    }
  }

  if (existsSync(DIST_ASSETS_DIR)) {
    for (const f of readdirSync(DIST_ASSETS_DIR).sort()) {
      const full = join(DIST_ASSETS_DIR, f)
      if (!statSync(full).isFile()) continue
      const tag = f.startsWith('tfjs-')
        ? `dist/assets/${f} (tfjs chunk)`
        : f.startsWith('index-') && f.endsWith('.js')
          ? `dist/assets/${f} (app chunk)`
          : `dist/assets/${f}`
      inspectFile(tag, full)
    }
  }
  return entries
}

async function waitForHttp(url, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url)
      if (res.ok) return
    } catch {
      // retry until Vite starts
    }
    await new Promise(r => setTimeout(r, 150))
  }
  throw new Error(`Timed out waiting for ${url}`)
}

async function runBrowserBenchmarks() {
  const port = 4179
  const baseUrl = `http://127.0.0.1:${port}`
  const viteProc = spawn(
    process.execPath,
    [join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'apps/web', '--host', '127.0.0.1', '--port', String(port), '--strictPort'],
    { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] },
  )

  try {
    await waitForHttp(baseUrl)

    const configs = [
      { label: 'Chromium — wasm', engine: 'chromium', backend: 'wasm', cpuThrottle: 1 },
      { label: 'Chromium — webgl', engine: 'chromium', backend: 'webgl', cpuThrottle: 1 },
      { label: 'Chromium — cpu', engine: 'chromium', backend: 'cpu', cpuThrottle: 1 },
      { label: 'WebKit — wasm', engine: 'webkit', backend: 'wasm', cpuThrottle: 1 },
      { label: 'WebKit — webgl', engine: 'webkit', backend: 'webgl', cpuThrottle: 1 },
      { label: 'Chromium (4× CPU throttle, emulated) — wasm', engine: 'chromium', backend: 'wasm', cpuThrottle: 4 },
      { label: 'Chromium (6× CPU throttle, emulated) — wasm', engine: 'chromium', backend: 'wasm', cpuThrottle: 6 },
      { label: 'Chromium (6× CPU throttle, emulated) — webgl', engine: 'chromium', backend: 'webgl', cpuThrottle: 6 },
    ]

    const chromiumArgs =
      process.platform === 'darwin'
        ? ['--use-gl=angle', '--use-angle=metal']
        : ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']

    const browsers = {
      chromium: await chromium.launch({ args: chromiumArgs }),
      webkit: await webkit.launch(),
    }
    const versions = {
      chromium: browsers.chromium.version(),
      webkit: browsers.webkit.version(),
    }

    const results = []
    try {
      for (const cfg of configs) {
        const browser = browsers[cfg.engine]
        const context = await browser.newContext()
        const page = await context.newPage()
        let cdp = null
        if (cfg.engine === 'chromium' && cfg.cpuThrottle > 1) {
          cdp = await context.newCDPSession(page)
          await cdp.send('Emulation.setCPUThrottlingRate', { rate: cfg.cpuThrottle })
        }

        // Load "/" first so IndexedDB is completely clean and model is NOT pre-loaded before cold measurement.
        await page.goto(baseUrl, { waitUntil: 'networkidle' })

        const cold = await page.evaluate(async backend => {
          const { DoodleNetRuntime } = await import('/src/ai/model.ts')
          const runtime = new DoodleNetRuntime({ preferredBackends: [backend] })
          const snap = await runtime.load()
          // Wait briefly for best-effort IndexedDB save to flush before reload test.
          await new Promise(r => setTimeout(r, 250))
          runtime.dispose()
          return snap
        }, cfg.backend)

        // Reload in the same browser context to measure cached load (IndexedDB + HTTP cache).
        await page.reload({ waitUntil: 'networkidle' })

        const bench = await page.evaluate(async backend => {
          const { DoodleNetRuntime } = await import('/src/ai/model.ts')
          const runtime = new DoodleNetRuntime({ preferredBackends: [backend] })
          const cachedSnap = await runtime.load()
          if (cachedSnap.status !== 'ready') {
            runtime.dispose()
            return { cachedSnap, failed: true }
          }

          // Build a deterministic 28x28 sun-like test input tensor buffer.
          const baseInput = new Float32Array(784)
          for (let y = 0; y < 28; y++) {
            for (let x = 0; x < 28; x++) {
              const d = Math.hypot(x - 13.5, y - 13.5)
              if (Math.abs(d - 6.5) < 1.0) baseInput[y * 28 + x] = 0.95
            }
          }

          let longTasks = 0
          let maxLongTaskMs = 0
          let observer = null
          try {
            observer = new PerformanceObserver(list => {
              for (const entry of list.getEntries()) {
                longTasks++
                if (entry.duration > maxLongTaskMs) maxLongTaskMs = entry.duration
              }
            })
            observer.observe({ entryTypes: ['longtask'] })
          } catch {
            // longtask unsupported in WebKit
          }

          const latencies = []
          const frameDeltas = []
          const tensors = {}
          const heaps = {}
          const getHeapMB = () => {
            const mem = performance.memory
            return mem ? Number((mem.usedJSHeapSize / (1024 * 1024)).toFixed(2)) : null
          }

          const nextFrame = () => new Promise(r => requestAnimationFrame(ts => r(ts)))

          for (let tick = 1; tick <= 120; tick++) {
            // Slightly vary one pixel per tick to avoid trivial constant folding.
            baseInput[0] = (tick % 10) * 0.01
            const tFrame0 = await nextFrame()
            const res = await runtime.classify(baseInput)
            const tFrame1 = await nextFrame()
            latencies.push(res.latencyMs)
            frameDeltas.push(tFrame1 - tFrame0)
            if (tick === 1 || tick === 60 || tick === 120) {
              tensors[tick] = res.tensorCount
              heaps[tick] = getHeapMB()
            }
          }

          if (observer) observer.disconnect()
          runtime.dispose()
          return { cachedSnap, latencies, frameDeltas, tensors, heaps, longTasks, maxLongTaskMs }
        }, cfg.backend)

        if (bench.failed) {
          results.push({
            label: cfg.label,
            backendSelected: null,
            error: bench.cachedSnap.error ?? cold.error ?? 'Backend unavailable',
          })
          if (cdp) await cdp.detach()
          await context.close()
          continue
        }

        const sortedLat = [...bench.latencies].sort((a, b) => a - b)
        const missedTicks = bench.latencies.filter(ms => ms >= 500).length
        const maxFrameDeltaMs = Math.max(...bench.frameDeltas)

        results.push({
          label: cfg.label,
          backendSelected: bench.cachedSnap.backend,
          coldLoadMs: cold.loadMs,
          coldWarmupMs: cold.warmupMs,
          cachedLoadMs: bench.cachedSnap.loadMs,
          cachedWarmupMs: bench.cachedSnap.warmupMs,
          cachedHit: bench.cachedSnap.cached,
          p50Ms: percentile(sortedLat, 50),
          p95Ms: percentile(sortedLat, 95),
          p99Ms: percentile(sortedLat, 99),
          maxMs: sortedLat.at(-1),
          tensors: bench.tensors,
          heapsMB: bench.heaps,
          missedTicks,
          maxFrameDeltaMs,
          longTasks: bench.longTasks,
          maxLongTaskMs: bench.maxLongTaskMs,
        })

        if (cdp) await cdp.detach()
        await context.close()
      }

      // Measure real end-to-end /preview/inference cold ready time on Chromium & WebKit
      const pageLoads = {}
      for (const engine of ['chromium', 'webkit']) {
        const ctx = await browsers[engine].newContext()
        const page = await ctx.newPage()
        const t0 = performance.now()
        await page.goto(`${baseUrl}/preview/inference`)
        await page.locator('[data-testid="model-status"][data-status="ready"]').waitFor({ timeout: 30000 })
        pageLoads[engine] = Number((performance.now() - t0).toFixed(1))
        await ctx.close()
      }

      return { versions, results, pageLoads }
    } finally {
      await browsers.chromium.close()
      await browsers.webkit.close()
    }
  } finally {
    viteProc.kill('SIGTERM')
  }
}

async function fetchQuickDrawSamples(category, count) {
  const encoded = encodeURIComponent(category)
  const url = `https://storage.googleapis.com/quickdraw_dataset/full/simplified/${encoded}.ndjson`
  const res = await fetch(url, { headers: { Range: 'bytes=0-131071' } })
  if (!res.ok && res.status !== 206) {
    throw new Error(`Failed fetching ${category}: HTTP ${res.status}`)
  }
  const text = await res.text()
  const lines = text.split('\n')
  // Drop trailing potentially truncated line from Range fetch.
  lines.pop()
  const samples = []
  for (const line of lines) {
    if (!line.trim()) continue
    try {
      const obj = JSON.parse(line)
      if (obj.recognized && Array.isArray(obj.drawing) && obj.drawing.length > 0) {
        samples.push(obj.drawing)
        if (samples.length >= count) break
      }
    } catch {
      // ignore malformed line
    }
  }
  return samples
}

function drawDisc(raster, cx, cy, radius) {
  const r2 = radius * radius
  const x0 = Math.max(0, Math.floor(cx - radius))
  const x1 = Math.min(raster.width - 1, Math.ceil(cx + radius))
  const y0 = Math.max(0, Math.floor(cy - radius))
  const y1 = Math.min(raster.height - 1, Math.ceil(cy + radius))
  for (let y = y0; y <= y1; y++) {
    const dy = y - cy
    const row = y * raster.width
    for (let x = x0; x <= x1; x++) {
      const dx = x - cx
      if (dx * dx + dy * dy <= r2) {
        raster.data[(row + x) * 4 + 3] = 255
      }
    }
  }
}

function drawSegment(raster, x0, y0, x1, y1, radius) {
  const dist = Math.hypot(x1 - x0, y1 - y0)
  const steps = Math.max(1, Math.ceil(dist / 1.5))
  for (let i = 0; i <= steps; i++) {
    const t = i / steps
    drawDisc(raster, x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, radius)
  }
}

/**
 * Renders a simplified Quick, Draw! vector drawing (0..255 coords) onto a 512x512 transparent
 * canvas matching Surface.tsx (lineWidth=10 => radius=5, round caps, black ink), truncated to
 * `completion` fraction (0..1] of total stroke arc length.
 */
function renderQuickDraw(strokes, completion, targetBox = { x: 76, y: 76, size: 360 }) {
  const raster = { width: 512, height: 512, data: new Uint8ClampedArray(512 * 512 * 4) }
  const segments = []
  let totalLen = 0

  for (const [xs, ys] of strokes) {
    if (!xs || xs.length === 0) continue
    if (xs.length === 1) {
      segments.push({ x0: xs[0], y0: ys[0], x1: xs[0], y1: ys[0], len: 1 })
      totalLen += 1
      continue
    }
    for (let i = 1; i < xs.length; i++) {
      const len = Math.max(0.5, Math.hypot(xs[i] - xs[i - 1], ys[i] - ys[i - 1]))
      segments.push({ x0: xs[i - 1], y0: ys[i - 1], x1: xs[i], y1: ys[i], len })
      totalLen += len
    }
  }

  const budget = Math.max(1, totalLen * completion)
  const scale = targetBox.size / 255
  let drawn = 0

  for (const seg of segments) {
    if (drawn >= budget) break
    const remain = budget - drawn
    const frac = Math.min(1, remain / seg.len)
    const sx0 = targetBox.x + seg.x0 * scale
    const sy0 = targetBox.y + seg.y0 * scale
    const sx1 = targetBox.x + (seg.x0 + (seg.x1 - seg.x0) * frac) * scale
    const sy1 = targetBox.y + (seg.y0 + (seg.y1 - seg.y0) * frac) * scale
    drawSegment(raster, sx0, sy0, sx1, sy1, 5)
    drawn += seg.len
  }
  return raster
}

function createDiskModelIOHandler(dir) {
  return {
    load: async () => {
      const json = JSON.parse(readFileSync(join(dir, 'model.json'), 'utf8'))
      const manifest = json.weightsManifest[0]
      const buffers = manifest.paths.map(p => readFileSync(join(dir, p)))
      const combined = Buffer.concat(buffers)
      return {
        modelTopology: json.modelTopology,
        format: json.format,
        generatedBy: json.generatedBy,
        convertedBy: json.convertedBy,
        weightSpecs: manifest.weights,
        weightData: combined.buffer.slice(combined.byteOffset, combined.byteOffset + combined.byteLength),
      }
    },
  }
}

async function runQuickDrawBenchmark(perCategory) {
  const runtime = new DoodleNetRuntime({
    modelSource: createDiskModelIOHandler(MODEL_DIR),
    preferredBackends: ['cpu'],
    cacheKey: null,
  })
  await runtime.load()

  const dataset = []
  for (const cat of QUICKDRAW_CATEGORIES) {
    const expectedId = categories.indexOf(cat)
    if (expectedId < 0) throw new Error(`Unknown category: ${cat}`)
    const drawings = await fetchQuickDrawSamples(cat, perCategory)
    dataset.push({ category: cat, expectedId, drawings })
  }

  const totalDrawings = dataset.reduce((acc, d) => acc + d.drawings.length, 0)

  const makeBucket = () => ({ total: 0, top1: 0, top5: 0, qual70: 0, qual35: 0 })
  const byCompletion = Object.fromEntries(COMPLETIONS.map(c => [c, makeBucket()]))
  const perCategory100 = {}
  const smallBbox = makeBucket()
  const smallFull = makeBucket()

  try {
    for (const { category, expectedId, drawings } of dataset) {
      perCategory100[category] = makeBucket()
      for (const strokes of drawings) {
        for (const comp of COMPLETIONS) {
          const raster = renderQuickDraw(strokes, comp)
          const pre = preprocessImageData(raster, { mode: 'bbox' })
          const b = byCompletion[comp]
          b.total++
          if (comp === 1.0) perCategory100[category].total++
          if (!pre) continue
          const res = await runtime.classify(pre.pixels)
          const isTop1 = res.top5[0]?.id === expectedId
          const isTop5 = res.top5.some(p => p.id === expectedId)
          const g70 = bestGuess(res.scores, 1)
          const g35 = bestGuess(res.scores, 60)
          if (isTop1) b.top1++
          if (isTop5) b.top5++
          if (g70?.id === expectedId) b.qual70++
          if (g35?.id === expectedId) b.qual35++
          if (comp === 1.0) {
            const pc = perCategory100[category]
            if (isTop1) pc.top1++
            if (isTop5) pc.top5++
            if (g70?.id === expectedId) pc.qual70++
            if (g35?.id === expectedId) pc.qual35++
          }
        }

        // Small corner drawing (~23.4% of canvas width: 120x120 at (36, 36) on 512x512)
        const smallRaster = renderQuickDraw(strokes, 1.0, { x: 36, y: 36, size: 120 })
        for (const [mode, bucket] of [
          ['bbox', smallBbox],
          ['full', smallFull],
        ]) {
          bucket.total++
          const pre = preprocessImageData(smallRaster, { mode })
          if (!pre) continue
          const res = await runtime.classify(pre.pixels)
          if (res.top5[0]?.id === expectedId) bucket.top1++
          if (res.top5.some(p => p.id === expectedId)) bucket.top5++
          if (bestGuess(res.scores, 1)?.id === expectedId) bucket.qual70++
          if (bestGuess(res.scores, 60)?.id === expectedId) bucket.qual35++
        }
      }
    }
  } finally {
    runtime.dispose()
  }

  return {
    categories: QUICKDRAW_CATEGORIES.length,
    perCategory,
    totalDrawings,
    byCompletion,
    perCategory100,
    smallCorner: { bbox: smallBbox, full: smallFull },
    finalTensors: tf.memory().numTensors,
  }
}

function pct(n, d) {
  return d === 0 ? '0.0%' : `${((n / d) * 100).toFixed(1)}%`
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  const out = {}

  if (!opts.only || opts.only === 'assets') {
    out.assets = measureAssets()
    console.log('\n=== 1. ASSET & TRANSFER SIZES ===')
    for (const a of out.assets) {
      console.log(`  ${a.label.padEnd(50)} raw=${formatKB(a.rawBytes).padStart(10)}  gzip=${formatKB(a.gzipBytes).padStart(10)}`)
    }
  }

  if (!opts.only || opts.only === 'browser') {
    out.browser = await runBrowserBenchmarks()
    console.log(`\n=== 2. BROWSER RUNTIME BENCHMARKS (Chromium ${out.browser.versions.chromium}, WebKit ${out.browser.versions.webkit}) ===`)
    console.log(`  End-to-end /preview/inference cold ready: Chromium=${out.browser.pageLoads.chromium}ms, WebKit=${out.browser.pageLoads.webkit}ms`)
    for (const r of out.browser.results) {
      if (r.error) {
        console.log(`  ${r.label.padEnd(46)} UNAVAILABLE (${r.error})`)
        continue
      }
      console.log(
        `  ${r.label.padEnd(46)} cold=${r.coldLoadMs?.toFixed(1)}ms+${r.coldWarmupMs?.toFixed(1)}ms | cached=${r.cachedLoadMs?.toFixed(1)}ms(hit=${r.cachedHit}) | P50=${r.p50Ms.toFixed(2)}ms P95=${r.p95Ms.toFixed(2)}ms P99=${r.p99Ms.toFixed(2)}ms | miss=${r.missedTicks}/120 | rAFmax=${r.maxFrameDeltaMs.toFixed(1)}ms | tensors=${r.tensors[1]}/${r.tensors[60]}/${r.tensors[120]} | heap=${r.heapsMB[1]}->${r.heapsMB[120]}MB`,
      )
    }
  }

  if (!opts.only || opts.only === 'quickdraw') {
    out.quickdraw = await runQuickDrawBenchmark(opts.perCategory)
    console.log(`\n=== 3. REAL QUICK, DRAW! BENCHMARK (${out.quickdraw.totalDrawings} drawings across ${out.quickdraw.categories} categories) ===`)
    for (const comp of COMPLETIONS) {
      const b = out.quickdraw.byCompletion[comp]
      console.log(
        `  Completion ${String(Math.round(comp * 100)).padStart(3)}%: Top-1=${pct(b.top1, b.total)}  Top-5=${pct(b.top5, b.total)}  Qual(>=70%)=${pct(b.qual70, b.total)}  Qual(>=35%)=${pct(b.qual35, b.total)}`,
      )
    }
    const sb = out.quickdraw.smallCorner.bbox
    const sf = out.quickdraw.smallCorner.full
    console.log(`  Small corner (23.4% box) BBOX: Top-1=${pct(sb.top1, sb.total)}  Top-5=${pct(sb.top5, sb.total)}  Qual(>=70%)=${pct(sb.qual70, sb.total)}  Qual(>=35%)=${pct(sb.qual35, sb.total)}`)
    console.log(`  Small corner (23.4% box) FULL: Top-1=${pct(sf.top1, sf.total)}  Top-5=${pct(sf.top5, sf.total)}  Qual(>=70%)=${pct(sf.qual70, sf.total)}  Qual(>=35%)=${pct(sf.qual35, sf.total)}`)
    console.log('\n  Per-category at 100% completion:')
    for (const [cat, b] of Object.entries(out.quickdraw.perCategory100)) {
      console.log(`    ${cat.padEnd(14)} Top-1=${pct(b.top1, b.total).padStart(6)}  Top-5=${pct(b.top5, b.total).padStart(6)}  >=70%=${pct(b.qual70, b.total).padStart(6)}  >=35%=${pct(b.qual35, b.total).padStart(6)}`)
    }
  }
}

await main()
