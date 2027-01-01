import * as tf from '@tensorflow/tfjs-core'
import { loadLayersModel, type LayersModel } from '@tensorflow/tfjs-layers'
import { setThreadsCount, setWasmPaths } from '@tensorflow/tfjs-backend-wasm'
import { categories } from '../../../../packages/shared/game.ts'
import { MODEL_INPUT_SIZE, MODEL_PIXEL_COUNT } from './preprocess.ts'

export type InferenceBackend = 'wasm' | 'webgl' | 'cpu'
export type ModelStatus = 'idle' | 'loading' | 'ready' | 'error'

export type TopPrediction = {
  id: number
  label: string
  confidence: number
}

export type ClassificationResult = {
  scores: Float32Array
  latencyMs: number
  tensorCount: number
  top5: TopPrediction[]
}

export type ModelSnapshot = {
  status: ModelStatus
  backend: InferenceBackend | null
  webGpuAvailable: boolean
  loadMs: number | null
  warmupMs: number | null
  tensorCount: number
  cached: boolean
  error: string | null
}

export type ModelRuntimeOptions = {
  modelSource?: string | tf.io.IOHandler
  wasmPath?: string
  preferredBackends?: readonly InferenceBackend[]
  cacheKey?: string | null
}

const DEFAULT_MODEL_URL = '/models/doodlenet/model.json'
const DEFAULT_WASM_PATH = '/tfjs-wasm/'
const DEFAULT_CACHE_KEY = 'indexeddb://lbbirks-doodlenet-v1'
const DEFAULT_BACKENDS: readonly InferenceBackend[] = ['wasm', 'webgl', 'cpu']

const backendModuleLoads = new Map<InferenceBackend, Promise<unknown>>()

// Load fallback backends lazily so default WASM clients never download WebGL or CPU bundles.
function loadBackendModule(backend: InferenceBackend): Promise<unknown> {
  if (backend === 'wasm') return Promise.resolve()
  let pending = backendModuleLoads.get(backend)
  if (!pending) {
    pending = (
      backend === 'webgl'
        ? import('@tensorflow/tfjs-backend-webgl')
        : import('@tensorflow/tfjs-backend-cpu')
    ).catch(err => {
      backendModuleLoads.delete(backend)
      throw err
    })
    backendModuleLoads.set(backend, pending)
  }
  return pending
}

export function isWebGpuAvailable(): boolean {
  return typeof navigator !== 'undefined' && 'gpu' in navigator && Boolean((navigator as { gpu?: unknown }).gpu)
}

export function topKPredictions(scores: Float32Array, k = 5): TopPrediction[] {
  const best: TopPrediction[] = []
  for (let i = 0; i < scores.length; i++) {
    const confidence = scores[i]
    if (!Number.isFinite(confidence)) continue
    if (best.length < k || confidence > best[best.length - 1].confidence) {
      best.push({ id: i, label: categories[i] ?? `#${i}`, confidence })
      best.sort((a, b) => b.confidence - a.confidence)
      if (best.length > k) best.pop()
    }
  }
  return best
}

function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now()
}

function safeTensorCount(): number {
  try {
    return tf.getBackend() ? tf.memory().numTensors : 0
  } catch {
    return 0
  }
}

function hasIndexedDb(): boolean {
  try {
    return typeof indexedDB !== 'undefined' && indexedDB !== null
  } catch {
    return false
  }
}

export class DoodleNetRuntime {
  private model: LayersModel | null = null
  private loadPromise: Promise<ModelSnapshot> | null = null
  private loadGeneration = 0
  private options: Required<ModelRuntimeOptions>
  private listeners = new Set<(snapshot: ModelSnapshot) => void>()
  private snapshot: ModelSnapshot

  constructor(options: ModelRuntimeOptions = {}) {
    this.options = {
      modelSource: options.modelSource ?? DEFAULT_MODEL_URL,
      wasmPath: options.wasmPath ?? DEFAULT_WASM_PATH,
      preferredBackends: options.preferredBackends ?? DEFAULT_BACKENDS,
      cacheKey: options.cacheKey === undefined ? DEFAULT_CACHE_KEY : options.cacheKey,
    }
    this.snapshot = {
      status: 'idle',
      backend: null,
      webGpuAvailable: isWebGpuAvailable(),
      loadMs: null,
      warmupMs: null,
      tensorCount: safeTensorCount(),
      cached: false,
      error: null,
    }
  }

  getSnapshot(): ModelSnapshot {
    return { ...this.snapshot, tensorCount: safeTensorCount() }
  }

  subscribe(listener: (snapshot: ModelSnapshot) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private update(patch: Partial<ModelSnapshot>): ModelSnapshot {
    this.snapshot = {
      ...this.snapshot,
      ...patch,
      tensorCount: safeTensorCount(),
    }
    const copy = { ...this.snapshot }
    for (const listener of this.listeners) listener(copy)
    return copy
  }

  private async selectBackend(
    preferred: readonly InferenceBackend[],
    gen: number,
  ): Promise<InferenceBackend | null> {
    let lastError: unknown = null
    for (const backend of preferred) {
      if (gen !== this.loadGeneration) return null
      try {
        await loadBackendModule(backend)
        if (gen !== this.loadGeneration) return null
        if (backend === 'wasm') {
          setWasmPaths(this.options.wasmPath)
          // Single-threaded SIMD works on iOS Safari & Android Chrome without COOP/COEP headers.
          tf.env().set('WASM_HAS_MULTITHREAD_SUPPORT', false)
          setThreadsCount(1)
        }
        const ok = await tf.setBackend(backend)
        if (!ok) continue
        await tf.ready()
        if (gen !== this.loadGeneration) return null
        if (tf.getBackend() === backend) return backend
      } catch (err) {
        lastError = err
      }
    }
    if (gen !== this.loadGeneration) return null
    throw lastError instanceof Error ? lastError : new Error('No TensorFlow.js backend could be initialized')
  }

  async load(overrideBackends?: readonly InferenceBackend[]): Promise<ModelSnapshot> {
    if (this.loadPromise && !overrideBackends) return this.loadPromise
    if (this.model && this.snapshot.status === 'ready' && !overrideBackends) {
      return this.getSnapshot()
    }

    if (overrideBackends) {
      this.options = { ...this.options, preferredBackends: overrideBackends }
    }

    const gen = ++this.loadGeneration
    const pending = this.performLoad(gen).finally(() => {
      if (this.loadPromise === pending) {
        this.loadPromise = null
      }
    })
    this.loadPromise = pending
    return pending
  }

  private async performLoad(gen: number): Promise<ModelSnapshot> {
    if (this.model) {
      this.model.dispose()
      this.model = null
    }
    this.update({ status: 'loading', error: null, cached: false })

    let loadedModel: LayersModel | null = null
    try {
      const backend = await this.selectBackend(this.options.preferredBackends, gen)
      if (!backend || gen !== this.loadGeneration) return this.getSnapshot()

      const loadStart = nowMs()
      let fromCache = false

      const canUseIndexedDb =
        typeof this.options.modelSource === 'string' &&
        typeof this.options.cacheKey === 'string' &&
        this.options.cacheKey.length > 0 &&
        hasIndexedDb()

      if (canUseIndexedDb && this.options.cacheKey) {
        try {
          loadedModel = await loadLayersModel(this.options.cacheKey)
          fromCache = true
        } catch {
          // Cache miss or Safari Private Mode IndexedDB restriction — fall back to HTTP fetch.
        }
      }

      if (gen !== this.loadGeneration) {
        loadedModel?.dispose()
        loadedModel = null
        return this.getSnapshot()
      }

      if (!loadedModel) {
        loadedModel = await loadLayersModel(this.options.modelSource)
        if (gen !== this.loadGeneration) {
          loadedModel.dispose()
          loadedModel = null
          return this.getSnapshot()
        }
        if (canUseIndexedDb && this.options.cacheKey) {
          loadedModel.save(this.options.cacheKey).catch(() => {
            // Best-effort cache write; ignore storage quota / private browsing errors.
          })
        }
      }

      const loadMs = nowMs() - loadStart
      const warmupStart = nowMs()
      const modelToWarm = loadedModel
      const warmupOut = tf.tidy(() => {
        const dummy = tf.zeros([1, MODEL_INPUT_SIZE, MODEL_INPUT_SIZE, 1], 'float32')
        const pred = modelToWarm.predict(dummy)
        return Array.isArray(pred) ? pred[0] : pred
      })
      try {
        await warmupOut.data()
      } finally {
        warmupOut.dispose()
      }
      const warmupMs = nowMs() - warmupStart

      if (gen !== this.loadGeneration) {
        loadedModel.dispose()
        loadedModel = null
        return this.getSnapshot()
      }

      this.model = loadedModel
      loadedModel = null
      return this.update({
        status: 'ready',
        backend,
        loadMs,
        warmupMs,
        cached: fromCache,
        error: null,
      })
    } catch (err) {
      if (loadedModel) {
        loadedModel.dispose()
        loadedModel = null
      }
      if (gen !== this.loadGeneration) return this.getSnapshot()
      const message = err instanceof Error ? err.message : String(err)
      return this.update({
        status: 'error',
        error: message,
      })
    }
  }

  async retry(overrideBackends?: readonly InferenceBackend[]): Promise<ModelSnapshot> {
    return this.load(overrideBackends)
  }

  async classify(pixels28x28: Float32Array): Promise<ClassificationResult> {
    if (!this.model || this.snapshot.status !== 'ready') {
      throw new Error('DoodleNet model is not ready')
    }
    if (pixels28x28.length !== MODEL_PIXEL_COUNT) {
      throw new RangeError(`Expected ${MODEL_PIXEL_COUNT} float32 pixels, got ${pixels28x28.length}`)
    }

    const start = nowMs()
    const model = this.model
    const output = tf.tidy(() => {
      const input = tf.tensor4d(pixels28x28, [1, MODEL_INPUT_SIZE, MODEL_INPUT_SIZE, 1], 'float32')
      const pred = model.predict(input)
      return Array.isArray(pred) ? pred[0] : pred
    })

    let raw: Float32Array | Int32Array | Uint8Array
    try {
      raw = await output.data()
    } finally {
      output.dispose()
    }

    const scores = new Float32Array(raw.length)
    scores.set(raw)
    const latencyMs = nowMs() - start
    const tensorCount = safeTensorCount()
    this.snapshot = { ...this.snapshot, tensorCount }

    return {
      scores,
      latencyMs,
      tensorCount,
      top5: topKPredictions(scores, 5),
    }
  }

  dispose(): void {
    this.loadGeneration++
    this.loadPromise = null
    if (this.model) {
      this.model.dispose()
      this.model = null
    }
    this.update({ status: 'idle', backend: null, loadMs: null, warmupMs: null, cached: false, error: null })
    this.listeners.clear()
  }
}
