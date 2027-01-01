import {
  categories,
  roundTicks,
  threshold,
  tickMs,
  type Guess,
} from '../../../../packages/shared/game.ts'
import { bestGuess } from './predict.ts'
import {
  preprocessImageData,
  type PreprocessMode,
  type RasterSource,
} from './preprocess.ts'
import type { ClassificationResult, TopPrediction } from './model.ts'

export type SchedulerTimerHandle = ReturnType<typeof setInterval> | number

export type SchedulerClock = {
  setInterval: (fn: () => void, ms: number) => SchedulerTimerHandle
  clearInterval: (handle: SchedulerTimerHandle) => void
  yieldToMain?: () => Promise<void>
}

export type AiGuessChatKind = 'guess' | 'thinking' | 'matched' | 'system'

export type AiGuessChatEntry = {
  id: string
  tick: number
  timestamp: number
  kind: AiGuessChatKind
  label?: string
  confidence?: number
  text: string
}

export const MAX_AI_CHAT_ENTRIES = 120

export type FormatAiGuessEntryParams = {
  tick: number
  label: string
  confidence: number
  qualifies: boolean
  timestamp?: number
}

let chatEntrySeq = 0

function nextChatId(prefix: string, tick: number): string {
  return `${prefix}-${tick}-${++chatEntrySeq}`
}

export function appendAiChatEntry(
  log: readonly AiGuessChatEntry[],
  entry: AiGuessChatEntry,
): readonly AiGuessChatEntry[] {
  const next = [...log, entry]
  return next.length > MAX_AI_CHAT_ENTRIES
    ? next.slice(next.length - MAX_AI_CHAT_ENTRIES)
    : next
}

export function formatAiGuessEntry(params: FormatAiGuessEntryParams): AiGuessChatEntry {
  const { tick, label, confidence, qualifies, timestamp = Date.now() } = params
  return {
    id: nextChatId(qualifies ? 'guess' : 'think', tick),
    tick,
    timestamp,
    kind: qualifies ? 'guess' : 'thinking',
    label,
    confidence,
    text: qualifies ? `Is it a ${label}?` : `Hmm… maybe ${label}?`,
  }
}

function makeSystemEntry(tick: number, text: string): AiGuessChatEntry {
  return {
    id: nextChatId('sys', tick),
    tick,
    timestamp: Date.now(),
    kind: 'system',
    text,
  }
}

function topPrediction(scores: Float32Array): { id: number; confidence: number } | null {
  if (scores.length !== categories.length) return null
  let id = 0
  for (let i = 0; i < scores.length; i++) {
    const value = scores[i]
    if (!Number.isFinite(value) || value < 0 || value > 1) return null
    if (value > scores[id]) id = i
  }
  return { id, confidence: scores[id] }
}

export type DisplayedGuess = Guess & {
  label: string
}

export type SchedulerState = {
  running: boolean
  tick: number
  totalTicks: number
  currentThreshold: number
  inFlight: boolean
  isBlank: boolean
  displayedGuess: DisplayedGuess | null
  qualifyingGuess: DisplayedGuess | null
  suppressedDuplicate: boolean
  top5: TopPrediction[]
  latencyMs: number | null
  tensorCount: number | null
  inferenceCount: number
  skippedCount: number
  discardedCount: number
  chatLog: readonly AiGuessChatEntry[]
}

export type InferenceSchedulerOptions = {
  getSnapshot: () => RasterSource | null
  classify: (pixels28x28: Float32Array) => Promise<ClassificationResult>
  onState?: (state: SchedulerState) => void
  onGuess?: (guess: DisplayedGuess) => void
  onError?: (error: unknown) => void
  mode?: PreprocessMode
  intervalMs?: number
  totalTicks?: number
  clock?: SchedulerClock
}

const defaultClock: SchedulerClock = {
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: handle => clearInterval(handle as ReturnType<typeof setInterval>),
  yieldToMain: () => new Promise(resolve => setTimeout(resolve, 0)),
}

export class InferenceScheduler {
  private readonly getSnapshot: () => RasterSource | null
  private readonly classify: (pixels28x28: Float32Array) => Promise<ClassificationResult>
  private readonly onState?: (state: SchedulerState) => void
  private readonly onGuess?: (guess: DisplayedGuess) => void
  private readonly onError?: (error: unknown) => void
  private readonly intervalMs: number
  private readonly totalTicks: number
  private readonly clock: SchedulerClock

  private mode: PreprocessMode
  private timer: SchedulerTimerHandle | null = null
  private epoch = 0
  private tick = 0
  private inFlight = false
  private lastFingerprint: string | null = null
  private lastScores: Float32Array | null = null
  private lastDisplayedCategoryId: number | null = null

  private state: SchedulerState

  constructor(options: InferenceSchedulerOptions) {
    this.getSnapshot = options.getSnapshot
    this.classify = options.classify
    this.onState = options.onState
    this.onGuess = options.onGuess
    this.onError = options.onError
    this.mode = options.mode ?? 'bbox'
    this.intervalMs = options.intervalMs ?? tickMs
    this.totalTicks = options.totalTicks ?? roundTicks
    this.clock = options.clock ?? defaultClock

    this.state = this.initialState()
  }

  private initialState(): SchedulerState {
    return {
      running: false,
      tick: 0,
      totalTicks: this.totalTicks,
      currentThreshold: threshold(1),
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
    }
  }

  getState(): SchedulerState {
    return {
      ...this.state,
      top5: [...this.state.top5],
      chatLog: [...this.state.chatLog],
    }
  }

  setMode(mode: PreprocessMode): void {
    if (this.mode === mode) return
    this.mode = mode
    this.lastFingerprint = null
    this.lastScores = null
  }

  start(): void {
    if (this.timer !== null) return
    this.state = { ...this.state, running: true }
    this.emitState()
    this.timer = this.clock.setInterval(() => {
      void this.step()
    }, this.intervalMs)
  }

  stop(): void {
    this.epoch++
    if (this.timer !== null) {
      this.clock.clearInterval(this.timer)
      this.timer = null
    }
    this.state = { ...this.state, running: false }
    this.emitState()
  }

  /** Invalidates cached canvas scores and discards any in-flight inference from before the clear. */
  clear(): void {
    this.epoch++
    this.lastFingerprint = null
    this.lastScores = null
    this.lastDisplayedCategoryId = null
    this.state = {
      ...this.state,
      isBlank: true,
      displayedGuess: null,
      qualifyingGuess: null,
      suppressedDuplicate: false,
      top5: [],
      chatLog: appendAiChatEntry(
        this.state.chatLog,
        makeSystemEntry(this.tick, 'Canvas cleared'),
      ),
    }
    this.emitState()
  }

  /** Resets tick counter, cached scores, and epoch for a fresh round. */
  reset(): void {
    const wasRunning = this.timer !== null
    this.epoch++
    this.tick = 0
    this.lastFingerprint = null
    this.lastScores = null
    this.lastDisplayedCategoryId = null
    this.state = {
      ...this.initialState(),
      running: wasRunning,
      inFlight: this.inFlight,
      discardedCount: this.state.discardedCount,
    }
    this.emitState()
  }

  /** Runs a single scheduler tick (exposed for deterministic testing). */
  async step(): Promise<void> {
    if (this.tick >= this.totalTicks) {
      this.stop()
      return
    }

    const currentTick = ++this.tick
    const currentThreshold = threshold(currentTick)
    const capturedEpoch = this.epoch

    const raw = this.getSnapshot()
    const preprocessed = raw ? preprocessImageData(raw, { mode: this.mode }) : null

    if (!preprocessed) {
      // Blank canvas clears cached predictions, invalidates in-flight results, and never triggers inference.
      this.epoch++
      this.lastFingerprint = null
      this.lastScores = null
      this.lastDisplayedCategoryId = null
      this.state = {
        ...this.state,
        tick: currentTick,
        currentThreshold,
        isBlank: true,
        displayedGuess: null,
        qualifyingGuess: null,
        suppressedDuplicate: false,
        top5: [],
      }
      this.emitState()
      return
    }

    // Unchanged canvas: skip redundant model execution, but re-evaluate cached scores for threshold drops.
    if (preprocessed.fingerprint === this.lastFingerprint && this.lastScores !== null) {
      this.state = {
        ...this.state,
        tick: currentTick,
        currentThreshold,
        isBlank: false,
        skippedCount: this.state.skippedCount + 1,
      }
      this.applyQualification(this.lastScores, currentTick)
      return
    }

    // Max 1 active inference at a time.
    if (this.inFlight) {
      this.state = {
        ...this.state,
        tick: currentTick,
        currentThreshold,
        isBlank: false,
      }
      this.emitState()
      return
    }

    this.inFlight = true
    this.state = {
      ...this.state,
      tick: currentTick,
      currentThreshold,
      isBlank: false,
      inFlight: true,
    }
    this.emitState()

    try {
      if (this.clock.yieldToMain) {
        await this.clock.yieldToMain()
      }
      if (capturedEpoch !== this.epoch) {
        this.state = { ...this.state, discardedCount: this.state.discardedCount + 1 }
        return
      }

      const result = await this.classify(preprocessed.pixels)

      if (capturedEpoch !== this.epoch) {
        this.state = { ...this.state, discardedCount: this.state.discardedCount + 1 }
        return
      }

      this.lastFingerprint = preprocessed.fingerprint
      this.lastScores = result.scores
      this.state = {
        ...this.state,
        top5: result.top5,
        latencyMs: result.latencyMs,
        tensorCount: result.tensorCount,
        inferenceCount: this.state.inferenceCount + 1,
      }
      this.applyQualification(result.scores, currentTick)
    } catch (err) {
      if (capturedEpoch !== this.epoch) {
        this.state = { ...this.state, discardedCount: this.state.discardedCount + 1 }
      } else {
        this.onError?.(err)
      }
    } finally {
      this.inFlight = false
      this.state = { ...this.state, inFlight: false }
      this.emitState()
    }
  }

  private applyQualification(scores: Float32Array, currentTick: number): void {
    const guess = bestGuess(scores, currentTick)
    if (!guess) {
      const top = topPrediction(scores)
      const nextChatLog = top
        ? appendAiChatEntry(
            this.state.chatLog,
            formatAiGuessEntry({
              tick: currentTick,
              label: categories[top.id] ?? `#${top.id}`,
              confidence: top.confidence,
              qualifies: false,
            }),
          )
        : this.state.chatLog

      this.state = {
        ...this.state,
        qualifyingGuess: null,
        suppressedDuplicate: false,
        chatLog: nextChatLog,
      }
      this.emitState()
      return
    }

    const enriched: DisplayedGuess = {
      ...guess,
      label: categories[guess.id] ?? `#${guess.id}`,
    }

    const nextChatLog = appendAiChatEntry(
      this.state.chatLog,
      formatAiGuessEntry({
        tick: currentTick,
        label: enriched.label,
        confidence: enriched.confidence,
        qualifies: true,
      }),
    )

    if (enriched.id === this.lastDisplayedCategoryId) {
      this.state = {
        ...this.state,
        qualifyingGuess: enriched,
        suppressedDuplicate: true,
        chatLog: nextChatLog,
      }
      this.emitState()
      return
    }

    this.lastDisplayedCategoryId = enriched.id
    this.state = {
      ...this.state,
      displayedGuess: enriched,
      qualifyingGuess: enriched,
      suppressedDuplicate: false,
      chatLog: nextChatLog,
    }
    this.emitState()
    this.onGuess?.(enriched)
  }

  private emitState(): void {
    this.onState?.(this.getState())
  }
}
