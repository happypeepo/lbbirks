import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { categories, roundTicks, tickMs, type Drawing, type Guess } from '../../../../packages/shared/game.ts'
import { modeRequiresAi, type PublicRoomState } from '../../../../packages/shared/state.ts'
import { shareStrokes } from '../../../../packages/shared/strokes.ts'
import { qualifiesForRound, thresholdForTick } from '../../../../packages/shared/scoring.ts'
import {
  DoodleNetRuntime,
  type InferenceBackend,
  type ModelSnapshot,
  type ModelStatus,
  type TopPrediction,
} from '../ai/model.ts'
import { preprocessImageData, type PreprocessMode, type RasterSource } from '../ai/preprocess.ts'
import {
  appendAiChatEntry,
  formatAiGuessEntry,
  type AiGuessChatEntry,
  type AiGuessChatKind,
} from '../ai/scheduler.ts'
import { useRoomSnapshot, useRoomStore } from './hooks.ts'

export type DrawingGuess = Guess & {
  label: string
}

export type SyncedInferenceState = {
  currentTick: number
  threshold: number
  isBlank: boolean
  currentGuess: DrawingGuess | null
  displayedGuess: DrawingGuess | null
  top5: TopPrediction[]
  chatLog: readonly AiGuessChatEntry[]
  latencyMs: number | null
  tensorCount: number
  inFlight: boolean
}

export type SyncedInferenceDriverOptions = {
  getSnapshot: () => RasterSource | null
  getLogicalTick: () => number
  getTotalTicks: () => number
  classify: (pixels28x28: Float32Array) => Promise<{
    scores: Float32Array
    latencyMs: number
    tensorCount: number
    top5: TopPrediction[]
  }>
  onQualifyingGuess: (guess: DrawingGuess) => void
  onState?: (state: SyncedInferenceState) => void
  mode?: PreprocessMode
  yieldToMain?: () => Promise<void>
}

function argmaxScore(scores: Float32Array): { id: number; confidence: number } | null {
  if (scores.length !== categories.length) return null
  let bestId = 0
  for (let i = 0; i < scores.length; i++) {
    const val = scores[i]
    if (!Number.isFinite(val) || val < 0 || val > 1) return null
    if (val > scores[bestId]) bestId = i
  }
  return { id: bestId, confidence: scores[bestId] }
}

export class SyncedInferenceDriver {
  private readonly getSnapshot: () => RasterSource | null
  private readonly getLogicalTick: () => number
  private readonly getTotalTicks: () => number
  private readonly classify: SyncedInferenceDriverOptions['classify']
  private readonly onQualifyingGuess: (guess: DrawingGuess) => void
  private readonly onState?: (state: SyncedInferenceState) => void
  private readonly mode: PreprocessMode
  private readonly yieldToMain: () => Promise<void>

  private epoch = 0
  private chatSeq = 0
  private inFlight = false
  private lastEvaluatedTick = 0
  private lastFingerprint: string | null = null
  private lastSubmittedFingerprint: string | null = null
  private lastScores: Float32Array | null = null
  private lastDisplayedCategoryId: number | null = null
  private state: SyncedInferenceState = {
    currentTick: 0,
    threshold: 0.70,
    isBlank: true,
    currentGuess: null,
    displayedGuess: null,
    top5: [],
    chatLog: [],
    latencyMs: null,
    tensorCount: 0,
    inFlight: false,
  }

  constructor(options: SyncedInferenceDriverOptions) {
    this.getSnapshot = options.getSnapshot
    this.getLogicalTick = options.getLogicalTick
    this.getTotalTicks = options.getTotalTicks
    this.classify = options.classify
    this.onQualifyingGuess = options.onQualifyingGuess
    this.onState = options.onState
    this.mode = options.mode ?? 'bbox'
    this.yieldToMain = options.yieldToMain ?? (() => new Promise(resolve => setTimeout(resolve, 0)))
  }

  getState(): SyncedInferenceState {
    return { ...this.state, top5: [...this.state.top5], chatLog: [...this.state.chatLog] }
  }

  appendChatEntry(
    text: string,
    kind: AiGuessChatKind = 'system',
    extra?: { tick?: number; label?: string; confidence?: number }
  ): void {
    const tick = extra?.tick ?? this.state.currentTick
    const entry: AiGuessChatEntry = {
      id: `${kind}-${tick}-${++this.chatSeq}`,
      tick,
      timestamp: Date.now(),
      kind,
      ...(extra?.label !== undefined ? { label: extra.label } : {}),
      ...(extra?.confidence !== undefined ? { confidence: extra.confidence } : {}),
      text,
    }
    this.state = {
      ...this.state,
      chatLog: appendAiChatEntry(this.state.chatLog, entry),
    }
    this.emit()
  }

  /** Lets an unchanged drawing submit again after the server or network rejected its guess. */
  allowResubmit(): void {
    this.lastSubmittedFingerprint = null
  }

  clearCanvasCache(systemMessage = 'Canvas cleared'): void {
    this.epoch++
    this.lastFingerprint = null
    this.lastSubmittedFingerprint = null
    this.lastScores = null
    this.lastDisplayedCategoryId = null
    const nextChat =
      systemMessage.length > 0
        ? appendAiChatEntry(this.state.chatLog, {
            id: `sys-${this.state.currentTick}-${++this.chatSeq}`,
            tick: this.state.currentTick,
            timestamp: Date.now(),
            kind: 'system',
            text: systemMessage,
          })
        : this.state.chatLog
    this.state = {
      ...this.state,
      isBlank: true,
      currentGuess: null,
      displayedGuess: null,
      top5: [],
      chatLog: nextChat,
    }
    this.emit()
  }

  resetRound(totalTicks = 120): void {
    this.epoch++
    this.lastEvaluatedTick = 0
    this.lastFingerprint = null
    this.lastSubmittedFingerprint = null
    this.lastScores = null
    this.lastDisplayedCategoryId = null
    this.state = {
      currentTick: 0,
      threshold: thresholdForTick(1, totalTicks),
      isBlank: true,
      currentGuess: null,
      displayedGuess: null,
      top5: [],
      chatLog: [],
      latencyMs: null,
      tensorCount: this.state.tensorCount,
      inFlight: this.inFlight,
    }
    this.emit()
  }

  dispose(): void {
    this.epoch++
    this.lastFingerprint = null
    this.lastSubmittedFingerprint = null
    this.lastScores = null
  }

  async pollTick(): Promise<void> {
    const totalTicks = this.getTotalTicks()
    if (totalTicks < 1) return
    const tick = this.getLogicalTick()
    if (tick < 1 || tick > totalTicks || tick <= this.lastEvaluatedTick) return
    if (this.inFlight) return

    this.lastEvaluatedTick = tick
    const currentThreshold = thresholdForTick(tick, totalTicks)
    const capturedEpoch = this.epoch

    const raw = this.getSnapshot()
    const preprocessed = raw ? preprocessImageData(raw, { mode: this.mode }) : null

    if (!preprocessed) {
      this.lastFingerprint = null
      this.lastSubmittedFingerprint = null
      this.lastScores = null
      this.lastDisplayedCategoryId = null
      this.state = {
        ...this.state,
        currentTick: tick,
        threshold: currentThreshold,
        isBlank: true,
        currentGuess: null,
        displayedGuess: null,
        top5: [],
      }
      this.emit()
      return
    }

    // Unchanged canvas: reuse cached softmax probabilities to catch threshold drops cleanly.
    if (preprocessed.fingerprint === this.lastFingerprint && this.lastScores !== null) {
      this.state = {
        ...this.state,
        currentTick: tick,
        threshold: currentThreshold,
        isBlank: false,
      }
      this.evaluateScores(this.lastScores, tick, totalTicks, preprocessed.fingerprint)
      return
    }

    this.inFlight = true
    this.state = {
      ...this.state,
      currentTick: tick,
      threshold: currentThreshold,
      isBlank: false,
      inFlight: true,
    }
    this.emit()

    try {
      await this.yieldToMain()
      if (capturedEpoch !== this.epoch) return

      const result = await this.classify(preprocessed.pixels)
      if (capturedEpoch !== this.epoch) return

      this.lastFingerprint = preprocessed.fingerprint
      this.lastScores = result.scores
      this.state = {
        ...this.state,
        top5: result.top5,
        latencyMs: result.latencyMs,
        tensorCount: result.tensorCount,
      }
      this.evaluateScores(result.scores, tick, totalTicks, preprocessed.fingerprint)
    } catch {
      // Model errors are surfaced through DoodleNetRuntime snapshot.
    } finally {
      this.inFlight = false
      this.state = { ...this.state, inFlight: false }
      this.emit()
    }
  }

  private evaluateScores(
    scores: Float32Array,
    tick: number,
    totalTicks: number,
    fingerprint: string
  ): void {
    const top = argmaxScore(scores)
    if (!top) {
      this.state = { ...this.state, currentGuess: null }
      this.emit()
      return
    }

    const candidate: Guess = { id: top.id, confidence: top.confidence, tick }
    const label = categories[candidate.id] ?? `#${candidate.id}`
    const qualifies = qualifiesForRound(candidate, totalTicks)
    const chatEntry = formatAiGuessEntry({
      tick,
      label,
      confidence: candidate.confidence,
      qualifies,
    })
    const nextChatLog = appendAiChatEntry(this.state.chatLog, chatEntry)

    if (!qualifies) {
      this.state = { ...this.state, currentGuess: null, chatLog: nextChatLog }
      this.emit()
      return
    }

    const enriched: DrawingGuess = {
      ...candidate,
      label,
    }

    const nextDisplayed =
      enriched.id === this.lastDisplayedCategoryId ? this.state.displayedGuess : enriched
    this.lastDisplayedCategoryId = enriched.id

    this.state = {
      ...this.state,
      currentGuess: enriched,
      displayedGuess: nextDisplayed,
      chatLog: nextChatLog,
    }
    this.emit()
    if (fingerprint !== this.lastSubmittedFingerprint) {
      this.lastSubmittedFingerprint = fingerprint
      this.onQualifyingGuess(enriched)
    }
  }

  private emit(): void {
    this.onState?.(this.getState())
  }
}

export type UseDrawingInferenceOptions = {
  drawingRef: RefObject<Drawing | null>
  /** Monotonic origin for solo play. Never submit practice guesses to a room. */
  practiceStartedAt?: number
  enabled?: boolean
  backend?: InferenceBackend
  mode?: PreprocessMode
}

export type UseDrawingInferenceResult = {
  status: ModelStatus
  backend: InferenceBackend | null
  error: string | null
  loadMs: number | null
  warmupMs: number | null
  retry: () => Promise<void>
  currentGuess: DrawingGuess | null
  displayedGuess: DrawingGuess | null
  top5: TopPrediction[]
  chatLog: readonly AiGuessChatEntry[]
  latencyMs: number | null
  tensorCount: number
  currentTick: number
  threshold: number
  isBlank: boolean
  clearCanvas: () => void
}

const IDLE_MODEL_SNAPSHOT: ModelSnapshot = {
  status: 'idle',
  backend: null,
  webGpuAvailable: false,
  loadMs: null,
  warmupMs: null,
  tensorCount: 0,
  cached: false,
  error: null,
}

export function shouldEnableDrawingInference(room: PublicRoomState | null, enabled: boolean): boolean {
  return enabled && (!room || modeRequiresAi(room.settings.mode))
}

export function useDrawingInference({
  drawingRef,
  enabled = true,
  practiceStartedAt,
  backend,
  mode = 'bbox',
}: UseDrawingInferenceOptions): UseDrawingInferenceResult {
  const store = useRoomStore()
  const snap = useRoomSnapshot()
  const room = snap.room
  const myPlayer = room && snap.playerId ? room.players.find(p => p.id === snap.playerId) ?? null : null
  const aiEnabled = shouldEnableDrawingInference(room, enabled)

  const runtimeRef = useRef<DoodleNetRuntime | null>(null)
  const driverRef = useRef<SyncedInferenceDriver | null>(null)
  const lastReportedReadyKeyRef = useRef<string | null>(null)
  const lastResetKeyRef = useRef<string>('')
  const lastWordIdRef = useRef<number | null>(null)
  const lastEliminatedRef = useRef<boolean>(false)

  const [modelSnap, setModelSnap] = useState<ModelSnapshot>(IDLE_MODEL_SNAPSHOT)

  const [infState, setInfState] = useState<SyncedInferenceState>({
    currentTick: 0,
    threshold: 0.70,
    isBlank: true,
    currentGuess: null,
    displayedGuess: null,
    top5: [],
    chatLog: [],
    latencyMs: null,
    tensorCount: 0,
    inFlight: false,
  })

  // Own and auto-load DoodleNetRuntime safely under React 19 StrictMode.
  useEffect(() => {
    if (!aiEnabled) {
      setModelSnap(IDLE_MODEL_SNAPSHOT)
      return
    }
    const preferred: readonly InferenceBackend[] | undefined = backend ? [backend] : undefined
    const runtime = new DoodleNetRuntime({ preferredBackends: preferred })
    runtimeRef.current = runtime
    setModelSnap(runtime.getSnapshot())
    const unsub = runtime.subscribe(next => setModelSnap(next))
    void runtime.load(preferred)

    return () => {
      unsub()
      runtime.dispose()
      if (runtimeRef.current === runtime) runtimeRef.current = null
    }
  }, [aiEnabled, backend])

  // Sync local model readiness to the room whenever connected & in an AI-requiring room.
  const inRoom = Boolean(room && snap.playerId && snap.connection === 'connected')
  const isModelReady = aiEnabled && modelSnap.status === 'ready'
  const serverSeesReady = myPlayer?.modelReady ?? false
  const reportKey =
    aiEnabled && inRoom && room && snap.playerId
      ? `${room.code}:${snap.playerId}:${isModelReady}`
      : null

  useEffect(() => {
    if (!reportKey) {
      lastReportedReadyKeyRef.current = null
      return
    }
    if (serverSeesReady === isModelReady) {
      lastReportedReadyKeyRef.current = reportKey
      return
    }
    if (lastReportedReadyKeyRef.current === reportKey) return
    lastReportedReadyKeyRef.current = reportKey
    void store.setModelReady(isModelReady).then(res => {
      if (!res.ok && lastReportedReadyKeyRef.current === reportKey) {
        lastReportedReadyKeyRef.current = null
      }
    })
  }, [reportKey, isModelReady, serverSeesReady, store])

  // Clear canvas & reset inference state whenever a new round starts or we leave DRAWING.
  const phase = room?.phase ?? null
  const gameMode = room?.settings.mode ?? 'classic'
  const round = room?.round ?? 0
  const skribblTurn = room?.skribbl?.turn ?? 0
  const totalTicks = room?.totalTicks ?? 120
  const solved = myPlayer?.solved ?? false
  const eliminated = myPlayer?.eliminated ?? false
  const eliminatedRound = myPlayer?.eliminatedRound ?? null
  const selectedWord =
    room &&
    snap.privateState &&
    snap.privateState.round === room.round &&
    (!room.skribbl || snap.privateState.turn === room.skribbl.turn)
      ? snap.privateState.selectedWord ?? null
      : null

  useEffect(() => {
    const resetKey = `${room?.code ?? ''}:${round}:${skribblTurn}:${phase ?? ''}`
    if (lastResetKeyRef.current === resetKey) return
    lastResetKeyRef.current = resetKey

    if (phase === 'WORD_SELECTION' || phase === 'COUNTDOWN' || phase === 'LOBBY') {
      lastWordIdRef.current = null
      drawingRef.current?.clear()
      driverRef.current?.resetRound(totalTicks)
      setInfState(prev => ({
        ...prev,
        currentTick: 0,
        threshold: thresholdForTick(1, totalTicks),
        isBlank: true,
        currentGuess: null,
        displayedGuess: null,
        top5: [],
        chatLog: [],
      }))
    }
  }, [room?.code, round, skribblTurn, phase, totalTicks, drawingRef])

  // Auto-clear canvas when Time Attack rotates to a new word (solve or skip).
  useEffect(() => {
    if (phase !== 'DRAWING' || gameMode !== 'time_attack' || !selectedWord) return
    if (lastWordIdRef.current !== null && lastWordIdRef.current !== selectedWord.id) {
      drawingRef.current?.clear()
      driverRef.current?.clearCanvasCache(`Next word: ${selectedWord.label}`)
    }
    lastWordIdRef.current = selectedWord.id
  }, [phase, gameMode, selectedWord?.id, selectedWord?.label, drawingRef])

  // Surface Battle Royale elimination in the chat feed.
  useEffect(() => {
    if (eliminated && !lastEliminatedRef.current) {
      const msg = eliminatedRound
        ? `Eliminated in Round ${eliminatedRound} — spectating`
        : 'Eliminated — spectating'
      if (driverRef.current) {
        driverRef.current.appendChatEntry(msg, 'system')
      } else {
        setInfState(prev => ({
          ...prev,
          chatLog: appendAiChatEntry(prev.chatLog, {
            id: `elim-${round}-${Date.now()}`,
            tick: prev.currentTick,
            timestamp: Date.now(),
            kind: 'system',
            text: msg,
          }),
        }))
      }
    }
    lastEliminatedRef.current = eliminated
  }, [eliminated, eliminatedRound, round])

  // Practice reuses the same model, confidence thresholds and stale-result guards.
  const soloStart = !room && aiEnabled && isModelReady ? practiceStartedAt : undefined
  const activeDrawing =
    aiEnabled &&
    isModelReady &&
    phase === 'DRAWING' &&
    room?.roundStartAt !== null &&
    !eliminated &&
    (gameMode === 'time_attack' || !solved)

  useEffect(() => {
    if ((!activeDrawing || !room) && soloStart === undefined) return

    const activeCode = room?.code
    const activeRound = room?.round
    const activeTotalTicks = room?.totalTicks ?? roundTicks
    let cancelled = false

    const driver = new SyncedInferenceDriver({
      mode,
      getSnapshot: () => drawingRef.current?.snapshot() ?? null,
      getLogicalTick: () => soloStart === undefined
        ? store.getLogicalTick()
        : Math.floor((performance.now() - soloStart) / tickMs),
      getTotalTicks: () => activeTotalTicks,
      classify: async pixels => {
        const runtime = runtimeRef.current
        if (!runtime) throw new Error('Runtime disposed')
        return runtime.classify(pixels)
      },
      onQualifyingGuess: guess => {
        if (cancelled || soloStart !== undefined || activeRound === undefined) return
        const latestRoom = store.getSnapshot().room
        if (!latestRoom || latestRoom.phase !== 'DRAWING' || latestRoom.round !== activeRound) return
        const me = latestRoom.players.find(p => p.id === store.getSnapshot().playerId)
        if (!me || me.eliminated || (latestRoom.settings.mode !== 'time_attack' && me.solved)) return
        // Nobody else sees wrong guesses, and the server would reload and save the whole room for each one.
        const mine = store.getSnapshot().privateState
        if (mine?.round === activeRound && mine.selectedWord && mine.selectedWord.id !== guess.id) {
          driver.allowResubmit()
          return
        }
        // A solve clears the board in Time Attack, so keep what the AI saw until the server agrees.
        const strokes = shareStrokes(drawingRef.current?.strokes() ?? [])
        void store
          .submitGuess(
            {
              round: activeRound,
              tick: guess.tick,
              categoryId: guess.id,
              confidence: guess.confidence,
            },
            { suppressRaceError: true }
          )
          .then(res => {
            if (!res.ok) {
              driver.allowResubmit()
              return
            }
            if (!res.matched) return
            void store.submitDrawing(activeRound, guess.id, strokes)
            const matchedText = `Matched "${guess.label}"! +${res.points} pts`
            if (!cancelled) {
              driver.appendChatEntry(matchedText, 'matched', {
                tick: guess.tick,
                label: guess.label,
                confidence: guess.confidence,
              })
              if (res.nextWord && lastWordIdRef.current !== res.nextWord.id) {
                lastWordIdRef.current = res.nextWord.id
                drawingRef.current?.clear()
                driver.clearCanvasCache(`Next word: ${res.nextWord.label}`)
              }
            } else {
              // In single-solve modes, room:state may stop activeDrawing before the guess ack resolves.
              const latest = store.getSnapshot().room
              if (latest && latest.code === activeCode && latest.round === activeRound) {
                setInfState(prev => ({
                  ...prev,
                  chatLog: appendAiChatEntry(prev.chatLog, {
                    id: `matched-${guess.tick}-${Date.now()}`,
                    tick: guess.tick,
                    timestamp: Date.now(),
                    kind: 'matched',
                    label: guess.label,
                    confidence: guess.confidence,
                    text: matchedText,
                  }),
                }))
              }
            }
          })
      },
      onState: next => {
        if (!cancelled) setInfState(next)
      },
    })
    driverRef.current = driver
    driver.resetRound(activeTotalTicks)

    void driver.pollTick()
    const pollIntervalMs = Math.min(100, Math.floor(tickMs / 5))
    const timer = setInterval(() => {
      if (!cancelled) void driver.pollTick()
    }, pollIntervalMs)

    return () => {
      cancelled = true
      clearInterval(timer)
      driver.dispose()
      if (driverRef.current === driver) driverRef.current = null
    }
  }, [activeDrawing, soloStart, room?.code, room?.round, room?.totalTicks, mode, drawingRef, store])

  const retry = useCallback(async () => {
    const preferred: readonly InferenceBackend[] | undefined = backend ? [backend] : undefined
    await runtimeRef.current?.retry(preferred)
  }, [backend])

  const clearCanvas = useCallback(() => {
    drawingRef.current?.clear()
    driverRef.current?.clearCanvasCache()
  }, [drawingRef])

  return {
    status: modelSnap.status,
    backend: modelSnap.backend,
    error: modelSnap.error,
    loadMs: modelSnap.loadMs,
    warmupMs: modelSnap.warmupMs,
    retry,
    currentGuess: infState.currentGuess,
    displayedGuess: infState.displayedGuess,
    top5: infState.top5,
    chatLog: infState.chatLog,
    latencyMs: infState.latencyMs,
    tensorCount: infState.tensorCount || modelSnap.tensorCount,
    currentTick: infState.currentTick,
    threshold: infState.threshold,
    isBlank: infState.isBlank,
    clearCanvas,
  }
}
