import { useEffect, useRef, useState } from 'react'
import { Surface } from '../canvas/Surface'
import type { Choice, Drawing } from '../../../../packages/shared/game.ts'
import {
  AiGuessChat,
  DoodleNetRuntime,
  InferenceScheduler,
  type InferenceBackend,
  type ModelSnapshot,
  type PreprocessMode,
  type SchedulerState,
} from '../ai/index.ts'
import './inference.css'

type BackendChoice = 'auto' | InferenceBackend
type InferencePlaygroundProps = {
  choice?: Choice
  onExit?: () => void
}

const BACKEND_MAP: Record<BackendChoice, readonly InferenceBackend[]> = {
  auto: ['wasm', 'webgl', 'cpu'],
  wasm: ['wasm', 'webgl', 'cpu'],
  webgl: ['webgl', 'wasm', 'cpu'],
  cpu: ['cpu'],
}

function formatMs(value: number | null): string {
  return value === null ? '—' : `${value.toFixed(1)} ms`
}

function formatPct(value: number): string {
  return `${(value * 100).toFixed(1)}%`
}

export function InferencePlayground({ choice, onExit }: InferencePlaygroundProps) {
  const pen = useRef<Drawing>(null)
  const runtimeRef = useRef<DoodleNetRuntime | null>(null)
  const schedulerRef = useRef<InferenceScheduler | null>(null)

  const [backendChoice, setBackendChoice] = useState<BackendChoice>('auto')
  const [preprocessMode, setPreprocessMode] = useState<PreprocessMode>('bbox')
  const [modelState, setModelState] = useState<ModelSnapshot>({
    status: 'loading',
    backend: null,
    webGpuAvailable: false,
    loadMs: null,
    warmupMs: null,
    tensorCount: 0,
    cached: false,
    error: null,
  })
  const [schedState, setSchedState] = useState<SchedulerState>({
    running: false,
    tick: 0,
    totalTicks: 120,
    currentThreshold: 0.7,
    inFlight: false,
    isBlank: true,
    displayedGuess: null,
    qualifyingGuess: null,
    suppressedDuplicate: false,
    top5: [],
    latencyMs: null,
    tensorCount: null,
    inferenceCount: 0,
    skippedCount: 0,
    discardedCount: 0,
    chatLog: [],
  })

  useEffect(() => {
    const runtime = new DoodleNetRuntime({ preferredBackends: BACKEND_MAP.auto })
    runtimeRef.current = runtime
    setModelState(runtime.getSnapshot())
    const unsubscribe = runtime.subscribe(setModelState)

    const scheduler = new InferenceScheduler({
      getSnapshot: () => pen.current?.snapshot() ?? null,
      classify: pixels => runtime.classify(pixels),
      onState: setSchedState,
      mode: 'bbox',
    })
    schedulerRef.current = scheduler

    let cancelled = false
    void runtime.load().then(snapshot => {
      if (!cancelled && snapshot.status === 'ready') {
        scheduler.start()
      }
    })

    return () => {
      cancelled = true
      scheduler.stop()
      unsubscribe()
      runtime.dispose()
      schedulerRef.current = null
      runtimeRef.current = null
    }
  }, [])

  function handleClear() {
    pen.current?.clear()
    schedulerRef.current?.clear()
  }

  function handleInkChange() {
    if (runtimeRef.current?.getSnapshot().status !== 'ready') return
    const scheduler = schedulerRef.current
    if (!scheduler) return
    if (scheduler.getState().tick >= scheduler.getState().totalTicks) scheduler.reset()
    if (!scheduler.getState().running) scheduler.start()
    void scheduler.step()
  }

  function handleAskAi() {
    if (modelState.status !== 'ready' || schedState.isBlank || schedState.inFlight) return
    const scheduler = schedulerRef.current
    if (!scheduler) return
    if (scheduler.getState().tick >= scheduler.getState().totalTicks) scheduler.reset()
    if (!scheduler.getState().running) scheduler.start()
    void scheduler.step()
  }

  function handleRestart() {
    pen.current?.clear()
    const scheduler = schedulerRef.current
    if (!scheduler) return
    scheduler.reset()
    if (runtimeRef.current?.getSnapshot().status === 'ready') {
      scheduler.start()
    }
  }

  async function handleRetry(choice: BackendChoice = backendChoice) {
    const runtime = runtimeRef.current
    const scheduler = schedulerRef.current
    if (!runtime || !scheduler) return
    scheduler.stop()
    const snapshot = await runtime.retry(BACKEND_MAP[choice])
    if (snapshot.status === 'ready') {
      scheduler.reset()
      scheduler.start()
    }
  }

  function handleBackendChange(next: BackendChoice) {
    setBackendChoice(next)
    void handleRetry(next)
  }

  function handleModeChange(next: PreprocessMode) {
    setPreprocessMode(next)
    schedulerRef.current?.setMode(next)
  }

  const guessStatus = schedState.isBlank
    ? 'Canvas blank'
    : schedState.qualifyingGuess
      ? schedState.suppressedDuplicate
        ? 'Qualifying (duplicate suppressed)'
        : 'Qualifying'
      : schedState.top5.length > 0
        ? `Below ${Math.round(schedState.currentThreshold * 100)}% threshold`
        : 'Analyzing…'

  const activeTensorCount = schedState.tensorCount ?? modelState.tensorCount
  const chatStatus =
    modelState.status === 'ready'
      ? schedState.running
        ? 'Live · 500ms'
        : 'Paused'
      : modelState.status === 'loading'
        ? 'Loading model…'
        : 'Offline'

  return (
    <div className="inf-root">
      <header className="inf-header">
        <div className="inf-title">
          <b>Lbbirks.io</b>
          <small>Draw and let AI guess</small>
        </div>
        <span
          className="inf-badge"
          data-testid="model-status"
          data-status={modelState.status}
        >
          Model: {modelState.status}
        </span>
      </header>

      {modelState.status === 'error' && (
        <div className="inf-error-box" role="alert">
          <span>Model failed to load: {modelState.error}</span>
          <button type="button" onClick={() => void handleRetry()}>
            Retry
          </button>
        </div>
      )}

      <section className="inf-prompt">
        <h1>{choice ? `Draw ${choice.label}` : 'Draw something for the AI to guess'}</h1>
        <p>Draw, then tap “Ask AI to guess”. DoodleNet runs on this device; your sketch stays here.</p>
      </section>

      <div className="inf-guess-action" aria-live="polite">
        <div className="inf-guess-box">
          <div className="inf-guess-label">AI guess</div>
          <div className="inf-guess-value" data-testid="current-guess">
            {schedState.displayedGuess ? schedState.displayedGuess.label : '—'}
          </div>
          <div className="inf-guess-sub" data-testid="guess-confidence">
            {schedState.displayedGuess
              ? `${formatPct(schedState.displayedGuess.confidence)} · ${guessStatus}`
              : guessStatus}
          </div>
        </div>
        <button
          type="button"
          className="inf-ask-button"
          disabled={modelState.status !== 'ready' || schedState.isBlank || schedState.inFlight}
          onClick={handleAskAi}
        >
          {schedState.inFlight ? 'AI is thinking…' : 'Ask AI to guess'}
        </button>
      </div>

      <div className="inf-stage">
        <div className="inf-canvas-card">
          <div className="inf-canvas-wrap">
            <Surface ref={pen} onInkChange={handleInkChange} />
          </div>
          <div className="inf-actions">
            <button type="button" onClick={handleClear}>
              Clear
            </button>
            <button type="button" onClick={handleRestart}>
              Restart
            </button>
            {onExit && (
              <button type="button" className="inf-secondary-button" onClick={onExit}>
                Change word
              </button>
            )}
          </div>
          <div className="inf-controls">
            <label>
              Backend
              <select
                aria-label="Inference backend"
                value={backendChoice}
                onChange={e => handleBackendChange(e.target.value as BackendChoice)}
              >
                <option value="auto">Auto (WASM)</option>
                <option value="wasm">WASM</option>
                <option value="webgl">WebGL</option>
                <option value="cpu">CPU</option>
              </select>
            </label>
            <label>
              Preprocess
              <select
                aria-label="Preprocessing mode"
                value={preprocessMode}
                onChange={e => handleModeChange(e.target.value as PreprocessMode)}
              >
                <option value="bbox">Tight BBox (28×28)</option>
                <option value="full">Full Canvas (28×28)</option>
              </select>
            </label>
          </div>
        </div>

        <AiGuessChat
          entries={schedState.chatLog}
          title="AI Guess Chat"
          status={chatStatus}
          emptyHint="Draw on the whiteboard — DoodleNet guesses every 0.5s."
          className="inf-chat-card"
        />
      </div>

      <div className="inf-panel" aria-live="polite">
        <div className="inf-telemetry-grid">
          <div className="inf-telemetry-col">
            <div className="inf-guess-label" style={{ marginBottom: '0.4rem' }}>
              Top 5 Predictions
            </div>
            <ol className="inf-top5" data-testid="top5-list">
              {schedState.top5.length === 0 ? (
                <li className="inf-guess-sub">Draw on the canvas to run DoodleNet locally.</li>
              ) : (
                schedState.top5.map(item => (
                  <li key={item.id} className="inf-top5-row" data-testid="top5-item">
                    <span>{item.label}</span>
                    <span>{formatPct(item.confidence)}</span>
                    <div className="inf-bar-track">
                      <div
                        className="inf-bar-fill"
                        style={{ width: `${Math.min(100, item.confidence * 100)}%` }}
                      />
                    </div>
                  </li>
                ))
              )}
            </ol>
          </div>

          <dl className="inf-metrics">
            <div className="inf-metric">
              <dt>Latency</dt>
              <dd data-testid="metric-latency">{formatMs(schedState.latencyMs)}</dd>
            </div>
            <div className="inf-metric">
              <dt>Backend</dt>
              <dd data-testid="metric-backend">
                {modelState.backend ?? '—'}
                {modelState.webGpuAvailable ? ' (WebGPU avail)' : ''}
              </dd>
            </div>
            <div className="inf-metric">
              <dt>Model Load + Warmup</dt>
              <dd data-testid="metric-load">
                {formatMs(modelState.loadMs)} + {formatMs(modelState.warmupMs)}
              </dd>
            </div>
            <div className="inf-metric">
              <dt>Tick</dt>
              <dd data-testid="metric-tick">
                {schedState.tick} / {schedState.totalTicks}
              </dd>
            </div>
            <div className="inf-metric">
              <dt>Threshold</dt>
              <dd data-testid="metric-threshold">
                {Math.round(schedState.currentThreshold * 100)}%
              </dd>
            </div>
            <div className="inf-metric">
              <dt>Tensor Count</dt>
              <dd data-testid="metric-tensors">{activeTensorCount}</dd>
            </div>
          </dl>
        </div>
      </div>
    </div>
  )
}
