import { tickMs } from '../../../../packages/shared/game.ts'

export type ClockSample = {
  rttMs: number
  offsetMs: number
  receivedAt: number
}

export type ClockSyncSnapshot = {
  offsetMs: number
  rttMs: number | null
  synced: boolean
  sampleCount: number
}

export type ClockSyncResponse =
  | { ok: true; serverTime: number; clientSentAt: number }
  | { ok: false }

export type ClockSyncOptions = {
  now?: () => number
  maxSamples?: number
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

export class ClockSync {
  private readonly now: () => number
  private readonly maxSamples: number
  private samples: ClockSample[] = []
  private snapshot: ClockSyncSnapshot = {
    offsetMs: 0,
    rttMs: null,
    synced: false,
    sampleCount: 0,
  }

  constructor(options: ClockSyncOptions = {}) {
    this.now = options.now ?? (() => Date.now())
    this.maxSamples = Math.max(1, options.maxSamples ?? 8)
  }

  recordSample(
    clientSentAt: number,
    serverTime: number,
    clientReceivedAt = this.now()
  ): ClockSyncSnapshot {
    if (
      !Number.isFinite(clientSentAt) ||
      !Number.isFinite(serverTime) ||
      !Number.isFinite(clientReceivedAt) ||
      clientReceivedAt < clientSentAt
    ) {
      return this.snapshot
    }

    const rttMs = clientReceivedAt - clientSentAt
    const offsetMs = serverTime - (clientSentAt + rttMs / 2)
    this.samples.push({ rttMs, offsetMs, receivedAt: clientReceivedAt })
    if (this.samples.length > this.maxSamples) {
      this.samples = this.samples.slice(this.samples.length - this.maxSamples)
    }

    this.recompute()
    return this.snapshot
  }

  async syncOnce(
    sendSync: (clientSentAt: number) => Promise<ClockSyncResponse>
  ): Promise<ClockSyncSnapshot> {
    const sentAt = this.now()
    const response = await sendSync(sentAt)
    const receivedAt = this.now()
    if (response.ok) {
      this.recordSample(response.clientSentAt, response.serverTime, receivedAt)
    }
    return this.snapshot
  }

  async syncBurst(
    sendSync: (clientSentAt: number) => Promise<ClockSyncResponse>,
    count = 4,
    spacingMs = 40,
    wait: (ms: number) => Promise<void> = ms => new Promise(resolve => setTimeout(resolve, ms))
  ): Promise<ClockSyncSnapshot> {
    const iterations = Math.max(1, count)
    for (let i = 0; i < iterations; i++) {
      await this.syncOnce(sendSync)
      if (i + 1 < iterations && spacingMs > 0) {
        await wait(spacingMs)
      }
    }
    return this.snapshot
  }

  serverNow(): number {
    return this.now() + this.snapshot.offsetMs
  }

  logicalTick(roundStartAt: number, totalTicks: number, stepMs = tickMs): number {
    if (
      !Number.isFinite(roundStartAt) ||
      !Number.isInteger(totalTicks) ||
      totalTicks < 1 ||
      !Number.isFinite(stepMs) ||
      stepMs <= 0
    ) {
      return 0
    }
    const elapsed = this.serverNow() - roundStartAt
    if (elapsed < 0) return 0
    const tick = Math.floor(elapsed / stepMs) + 1
    return Math.min(totalTicks, Math.max(1, tick))
  }

  remainingMs(endsAt: number | null): number {
    if (endsAt === null || !Number.isFinite(endsAt)) return 0
    return Math.max(0, endsAt - this.serverNow())
  }

  getSnapshot(): ClockSyncSnapshot {
    return this.snapshot
  }

  reset(): void {
    this.samples = []
    this.snapshot = {
      offsetMs: 0,
      rttMs: null,
      synced: false,
      sampleCount: 0,
    }
  }

  private recompute(): void {
    if (this.samples.length === 0) return
    const byRtt = [...this.samples].sort((a, b) => a.rttMs - b.rttMs)
    // Keep the lowest-RTT samples to reject network latency spikes, then take median offset.
    const bestCount = Math.min(3, byRtt.length)
    const best = byRtt.slice(0, bestCount)
    this.snapshot = {
      offsetMs: median(best.map(s => s.offsetMs)),
      rttMs: best[0].rttMs,
      synced: true,
      sampleCount: this.samples.length,
    }
  }
}
