import test from 'node:test'
import assert from 'node:assert/strict'
import { io, type Socket } from 'socket.io-client'
import { SOCKET_PATH } from '../packages/shared/protocol.ts'
import { createApp } from '../apps/server/src/app.ts'
import { MultiplayerEngine } from '../apps/server/src/engine.ts'
import type { Clock, TimerHandle } from '../apps/server/src/clock.ts'
import { classicPoints, qualifiesForRound, sortLeaderboard, thresholdForTick } from '../packages/shared/scoring.ts'
import {
  validateClockSync,
  validateGuessSubmit,
  validateRoomCreate,
  validateRoomJoin,
  validateWordSelect,
  validateWordSkip,
  type AckResult,
  type ClientToServerEvents,
  type PlayerSolvedEvent,
  type RoomClosedEvent,
  type ServerToClientEvents,
} from '../packages/shared/protocol.ts'
import type { PrivatePlayerState, PublicRoomState } from '../packages/shared/state.ts'

class FakeClock implements Clock {
  private currentMs: number
  private nextId = 1
  private readonly timers = new Map<number, { runAt: number; fn: () => void }>()

  constructor(startMs = 1_000_000) {
    this.currentMs = startMs
  }

  now(): number {
    return this.currentMs
  }

  setTimeout(fn: () => void, ms: number): TimerHandle {
    const id = this.nextId++
    this.timers.set(id, { runAt: this.currentMs + Math.max(0, ms), fn })
    return id
  }

  clearTimeout(handle: TimerHandle): void {
    this.timers.delete(handle as number)
  }

  pendingCount(): number {
    return this.timers.size
  }

  advanceBy(ms: number): void {
    const target = this.currentMs + ms
    while (true) {
      let nextId: number | null = null
      let nextRunAt = Infinity
      for (const [id, entry] of this.timers.entries()) {
        if (entry.runAt <= target && entry.runAt < nextRunAt) {
          nextRunAt = entry.runAt
          nextId = id
        }
      }
      if (nextId === null) break
      const entry = this.timers.get(nextId)!
      this.timers.delete(nextId)
      this.currentMs = entry.runAt
      entry.fn()
    }
    this.currentMs = target
  }
}

function makeRng(seed = 123456789): () => number {
  let state = seed >>> 0
  return () => {
    state = (1664525 * state + 1013904223) >>> 0
    return state / 0x100000000
  }
}

function makeTokenFactory(): () => string {
  let seq = 1
  return () => `tok-${seq++}`
}

type TypedClient = Socket<ServerToClientEvents, ClientToServerEvents>

function emitAck<K extends keyof ClientToServerEvents>(
  socket: TypedClient,
  event: K,
  ...args: unknown[]
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out waiting for ack: ${String(event)}`)), 4000)
    ;(socket.emit as (...a: unknown[]) => void)(event, ...args, (res: unknown) => {
      clearTimeout(timer)
      resolve(res)
    })
  })
}

function waitForEvent<K extends keyof ServerToClientEvents>(
  socket: TypedClient,
  event: K,
  predicate?: (payload: Parameters<ServerToClientEvents[K]>[0]) => boolean
): Promise<Parameters<ServerToClientEvents[K]>[0]> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, onEvent as never)
      reject(new Error(`Timed out waiting for event: ${String(event)}`))
    }, 4000)
    const onEvent = (payload: Parameters<ServerToClientEvents[K]>[0]) => {
      if (!predicate || predicate(payload)) {
        clearTimeout(timer)
        socket.off(event, onEvent as never)
        resolve(payload)
      }
    }
    socket.on(event, onEvent as never)
  })
}

test('scoring formula, thresholds and tie-preserving leaderboard', () => {
  assert.equal(classicPoints(1, 120), 497)
  assert.equal(classicPoints(60, 120), 300)
  assert.equal(classicPoints(120, 120), 100)
  assert.equal(classicPoints(25, 120), classicPoints(25, 120))
  for (const invalid of [0, -1, 121, 1.5, NaN]) {
    assert.equal(classicPoints(invalid, 120), 0)
  }
  assert.equal(classicPoints(30, 60), 300)

  assert.equal(thresholdForTick(59, 120), 0.70)
  assert.equal(thresholdForTick(60, 120), 0.35)
  assert.equal(thresholdForTick(29, 60), 0.70)
  assert.equal(thresholdForTick(30, 60), 0.35)

  assert.equal(qualifiesForRound({ id: 5, tick: 59, confidence: 0.70 }, 120), true)
  assert.equal(qualifiesForRound({ id: 5, tick: 59, confidence: 0.6999 }, 120), false)
  assert.equal(qualifiesForRound({ id: 5, tick: 60, confidence: Math.fround(0.35) }, 120), true)
  assert.equal(qualifiesForRound({ id: 5, tick: 60, confidence: 0.3499 }, 120), false)

  const original = [
    { id: 'p3', name: 'Zed', score: 300 },
    { id: 'p1', name: 'Ari', score: 500 },
    { id: 'p2', name: 'Bea', score: 500 },
    { id: 'p4', name: 'Cal', score: 0 },
  ]
  const ranked = sortLeaderboard(original)
  assert.deepEqual(
    ranked.map(r => [r.id, r.score, r.rank]),
    [
      ['p1', 500, 1],
      ['p2', 500, 1],
      ['p3', 300, 3],
      ['p4', 0, 4],
    ]
  )
  // Original array must not be mutated.
  assert.equal(original[0].id, 'p3')
})

test('protocol runtime validators reject malformed payloads and image blobs', () => {
  assert.equal(validateRoomCreate({ name: '  Ari  ' }).ok, true)
  assert.equal(validateRoomCreate({ name: 'Ari', settings: { mode: 'battle_royale' } }).ok, true)
  assert.equal(validateRoomCreate({ name: 'Ari', settings: { mode: 'bogus' as never } }).ok, false)
  assert.equal(validateRoomCreate({ name: '   ' }).ok, false)
  assert.equal(validateRoomCreate({ name: 'Ari', settings: { roundCount: 99 } }).ok, false)
  assert.equal(validateRoomCreate({ name: 'Ari', extra: 1 }).ok, false)

  assert.equal(validateWordSkip({ round: 1 }).ok, true)
  assert.equal(validateWordSkip({ round: 0 }).ok, false)
  assert.equal(validateWordSkip({ round: 1, extra: true }).ok, false)

  const joined = validateRoomJoin({ code: ' ab12cd ', name: 'Sam' })
  assert.equal(joined.ok, true)
  if (joined.ok) assert.equal(joined.value.code, 'AB12CD')
  assert.equal(validateRoomJoin({ code: 'bad code!', name: 'Sam' }).ok, false)

  assert.equal(validateWordSelect({ round: 1, categoryId: 0 }).ok, true)
  assert.equal(validateWordSelect({ round: 1, categoryId: 345 }).ok, false)

  assert.equal(validateGuessSubmit({ round: 1, tick: 10, categoryId: 5, confidence: 0.8 }).ok, true)
  assert.equal(
    validateGuessSubmit({ round: 1, tick: 10, categoryId: 5, confidence: 0.8, image: 'data:image/png;base64,AAA' }).ok,
    false
  )
  assert.equal(validateGuessSubmit({ round: 1, tick: 10, categoryId: 5, confidence: Number.NaN }).ok, false)
  assert.equal(validateGuessSubmit({ round: 1, tick: 10, categoryId: 5, confidence: 1.05 }).ok, false)

  assert.equal(validateClockSync({ clientSentAt: 12345 }).ok, true)
  assert.equal(validateClockSync({ clientSentAt: Number.POSITIVE_INFINITY }).ok, false)
})

test('engine enforces room lifecycle, 2–32 cap, host transfer, and model/ready gates', () => {
  const clock = new FakeClock(10_000)
  const closed: RoomClosedEvent[] = []
  const engine = new MultiplayerEngine({
    clock,
    rng: makeRng(1),
    tokenFactory: makeTokenFactory(),
    disconnectGraceMs: 5_000,
    emptyRoomTtlMs: 10_000,
    hooks: { onRoomClosed: e => closed.push(e) },
  })

  const r1 = engine.createRoom('s1', 'Host')
  assert.equal(r1.ok, true)
  if (!r1.ok) return
  const code = r1.room.code
  assert.match(code, /^[A-Z2-9]{6}$/)

  // Unique room code for second room
  const r2 = engine.createRoom('s-other', 'Other')
  assert.equal(r2.ok, true)
  if (r2.ok) assert.notEqual(r2.room.code, code)

  // Invalid room join
  const badJoin = engine.joinRoom('s2', 'ZZZZZZ', 'Guest')
  assert.equal(badJoin.ok, false)
  if (!badJoin.ok) assert.equal(badJoin.code, 'ROOM_NOT_FOUND')

  // Cannot start with 1 player
  engine.setModelReady('s1', true)
  const soloStart = engine.startMatch('s1')
  assert.equal(soloStart.ok, false)
  if (!soloStart.ok) assert.equal(soloStart.code, 'NOT_ENOUGH_PLAYERS')

  // Join players 2..32
  for (let i = 2; i <= 32; i++) {
    const j = engine.joinRoom(`s${i}`, code, `P${i}`)
    assert.equal(j.ok, true)
  }

  // 33rd player rejected cleanly at cap 32
  const thirtyThird = engine.joinRoom('s33', code, 'P33')
  assert.equal(thirtyThird.ok, false)
  if (!thirtyThird.ok) assert.equal(thirtyThird.code, 'ROOM_FULL')

  // Non-host cannot update settings or start
  const guestSettings = engine.updateSettings('s2', { roundCount: 5 })
  assert.equal(guestSettings.ok, false)
  if (!guestSettings.ok) assert.equal(guestSettings.code, 'NOT_HOST')

  const guestStart = engine.startMatch('s2')
  assert.equal(guestStart.ok, false)
  if (!guestStart.ok) assert.equal(guestStart.code, 'NOT_HOST')

  // Model readiness gate
  const modelBlocked = engine.startMatch('s1')
  assert.equal(modelBlocked.ok, false)
  if (!modelBlocked.ok) assert.equal(modelBlocked.code, 'MODELS_NOT_READY')

  for (let i = 2; i <= 32; i++) engine.setModelReady(`s${i}`, true)

  // Ready gate when a player explicitly unreadies
  engine.setReady('s3', false)
  const readyBlocked = engine.startMatch('s1')
  assert.equal(readyBlocked.ok, false)
  if (!readyBlocked.ok) assert.equal(readyBlocked.code, 'PLAYERS_NOT_READY')
  engine.setReady('s3', true)

  // Host leaves -> host transfers to s2
  engine.leaveRoom('s1')
  const stateAfterLeave = engine.getRoomState(code)!
  assert.equal(stateAfterLeave.players.length, 31)
  assert.equal(stateAfterLeave.hostId, stateAfterLeave.players[0].id)

  // New host (s2) can update settings and start
  const upd = engine.updateSettings('s2', { roundCount: 3 })
  assert.equal(upd.ok, true)
  const started = engine.startMatch('s2')
  assert.equal(started.ok, true)

  // Cannot join once match started
  const lateJoin = engine.joinRoom('s34', code, 'Late')
  assert.equal(lateJoin.ok, false)
  if (!lateJoin.ok) assert.equal(lateJoin.code, 'GAME_IN_PROGRESS')

  engine.dispose()
  assert.equal(clock.pendingCount(), 0)
  assert.equal(closed.length, 0)
})

test('word selection privacy, non-repeating offers across 8 players x 10 rounds, and 10s auto-pick', () => {
  const clock = new FakeClock(50_000)
  const publicUpdates: PublicRoomState[] = []
  const privateBySocket = new Map<string, PrivatePlayerState>()

  const engine = new MultiplayerEngine({
    clock,
    rng: makeRng(42),
    tokenFactory: makeTokenFactory(),
    hooks: {
      onRoomState: room => publicUpdates.push(room),
      onPlayerPrivate: (socketId, state) => privateBySocket.set(socketId, state),
    },
  })

  const host = engine.createRoom('s1', 'P1', {
    roundCount: 10,
    roundDurationSec: 60,
    wordSelectionMs: 10_000,
    countdownMs: 2_000,
    roundResultsMs: 1_000,
  })
  assert.equal(host.ok, true)
  if (!host.ok) return
  const code = host.room.code
  engine.setModelReady('s1', true)

  for (let i = 2; i <= 8; i++) {
    assert.equal(engine.joinRoom(`s${i}`, code, `P${i}`).ok, true)
    engine.setModelReady(`s${i}`, true)
  }

  const seenOfferedIds = new Set<number>()
  assert.equal(engine.startMatch('s1').ok, true)

  for (let round = 1; round <= 10; round++) {
    const room = engine.getRoomState(code)!
    assert.equal(room.phase, 'WORD_SELECTION')
    assert.equal(room.round, round)
    assert.equal(room.roundSummary, null)
    // Public payload must never contain private fields.
    assert.equal('offers' in room.players[0], false)
    assert.equal('selectedWord' in room.players[0], false)

    // Verify all 8 players received 3 distinct unused category IDs (240 total across 10 rounds).
    for (let i = 1; i <= 8; i++) {
      const priv = privateBySocket.get(`s${i}`)!
      assert.equal(priv.round, round)
      assert.ok(priv.offers && priv.offers.length === 3)
      for (const c of priv.offers) {
        assert.equal(seenOfferedIds.has(c.id), false, `Category ${c.id} repeated in round ${round}`)
        seenOfferedIds.add(c.id)
      }
    }

    if (round === 1) {
      // Reject arbitrary category not in player's offer
      const p1Offers = privateBySocket.get('s1')!.offers!
      const notOffered = [0, 1, 2, 3, 4].find(id => !p1Offers.some(o => o.id === id))!
      const badPick = engine.selectWord('s1', { round: 1, categoryId: notOffered })
      assert.equal(badPick.ok, false)
      if (!badPick.ok) assert.equal(badPick.code, 'INVALID_CHOICE')

      // Valid pick + duplicate pick rejected
      const okPick = engine.selectWord('s1', { round: 1, categoryId: p1Offers[0].id })
      assert.equal(okPick.ok, true)
      const dupPick = engine.selectWord('s1', { round: 1, categoryId: p1Offers[1].id })
      assert.equal(dupPick.ok, false)
      if (!dupPick.ok) assert.equal(dupPick.code, 'ALREADY_SELECTED')

      // Remaining 7 players let the 10s timer expire -> auto-pick from their private offers
      clock.advanceBy(10_000)
      const afterTimeout = engine.getRoomState(code)!
      assert.equal(afterTimeout.phase, 'COUNTDOWN')
      assert.equal(afterTimeout.roundStartAt, clock.now() + 2_000)
      for (let i = 2; i <= 8; i++) {
        const priv = privateBySocket.get(`s${i}`)!
        assert.ok(priv.selectedWord)
        assert.ok(priv.offers!.some(o => o.id === priv.selectedWord!.id))
      }
    } else {
      // All 8 pick immediately -> skips straight to COUNTDOWN without waiting 10s
      for (let i = 1; i <= 8; i++) {
        const priv = privateBySocket.get(`s${i}`)!
        assert.equal(engine.selectWord(`s${i}`, { round, categoryId: priv.offers![0].id }).ok, true)
      }
      assert.equal(engine.getRoomState(code)!.phase, 'COUNTDOWN')
    }

    // Advance through countdown -> drawing -> timeout -> round results -> next round/game results
    clock.advanceBy(2_000)
    assert.equal(engine.getRoomState(code)!.phase, 'DRAWING')
    clock.advanceBy(60_000)
    const resState = engine.getRoomState(code)!
    assert.equal(resState.phase, 'ROUND_RESULTS')
    assert.equal(resState.roundSummary?.endedReason, 'timeout')
    clock.advanceBy(1_000)
  }

  assert.equal(seenOfferedIds.size, 240)
  assert.equal(engine.getRoomState(code)!.phase, 'GAME_RESULTS')
  engine.dispose()
  assert.equal(clock.pendingCount(), 0)
})

test('tick validation, halfway threshold drop, tied scores, early finish, and rematch', () => {
  const clock = new FakeClock(100_000)
  const privateBySocket = new Map<string, PrivatePlayerState>()
  const solvedEvents: PlayerSolvedEvent[] = []

  const engine = new MultiplayerEngine({
    clock,
    rng: makeRng(7),
    tokenFactory: makeTokenFactory(),
    hooks: {
      onPlayerPrivate: (socketId, state) => privateBySocket.set(socketId, state),
      onPlayerSolved: e => solvedEvents.push(e),
    },
  })

  const host = engine.createRoom('s1', 'Ari', {
    roundCount: 2,
    roundDurationSec: 60,
    wordSelectionMs: 10_000,
    countdownMs: 3_000,
    roundResultsMs: 2_000,
  })
  assert.equal(host.ok, true)
  if (!host.ok) return
  const code = host.room.code
  assert.equal(engine.joinRoom('s2', code, 'Sam').ok, true)
  engine.setModelReady('s1', true)
  engine.setModelReady('s2', true)
  assert.equal(engine.startMatch('s1').ok, true)

  // Round 1 selection
  const p1Target = privateBySocket.get('s1')!.offers![0]
  const p2Target = privateBySocket.get('s2')!.offers![0]
  assert.equal(engine.selectWord('s1', { round: 1, categoryId: p1Target.id }).ok, true)
  assert.equal(engine.selectWord('s2', { round: 1, categoryId: p2Target.id }).ok, true)

  // Reject guess during countdown
  const earlyGuess = engine.submitGuess('s1', { round: 1, tick: 1, categoryId: p1Target.id, confidence: 0.9 })
  assert.equal(earlyGuess.ok, false)
  if (!earlyGuess.ok) assert.equal(earlyGuess.code, 'INVALID_PHASE')

  // Enter DRAWING (serverTick = 1)
  clock.advanceBy(3_000)
  assert.equal(engine.getRoomState(code)!.phase, 'DRAWING')

  // Reject future tick (> serverTick + 1)
  const futureRes = engine.submitGuess('s1', { round: 1, tick: 5, categoryId: p1Target.id, confidence: 0.9 })
  assert.equal(futureRes.ok, false)
  if (!futureRes.ok) assert.equal(futureRes.code, 'FUTURE_TICK')

  // Advance to tick 20 (t = 19 * 500 = 9500ms)
  clock.advanceBy(9_500)

  // Reject stale tick (< serverTick - 6 => < 14)
  const staleRes = engine.submitGuess('s1', { round: 1, tick: 10, categoryId: p1Target.id, confidence: 0.9 })
  assert.equal(staleRes.ok, false)
  if (!staleRes.ok) assert.equal(staleRes.code, 'STALE_TICK')

  // Wrong category above threshold acks matched:false cleanly
  const wrongId = (p1Target.id + 1) % 345
  const wrongRes = engine.submitGuess('s1', { round: 1, tick: 19, categoryId: wrongId, confidence: 0.85 })
  assert.equal(wrongRes.ok, true)
  if (wrongRes.ok) {
    assert.equal(wrongRes.matched, false)
    assert.equal(wrongRes.points, 0)
  }

  // Duplicate / non-monotonic tick rejected
  const dupTick = engine.submitGuess('s1', { round: 1, tick: 19, categoryId: p1Target.id, confidence: 0.9 })
  assert.equal(dupTick.ok, false)
  if (!dupTick.ok) assert.equal(dupTick.code, 'STALE_TICK')

  // Sub-threshold at tick 20 (< 0.70) rejected without burning tick 20
  const lowConf = engine.submitGuess('s1', { round: 1, tick: 20, categoryId: p1Target.id, confidence: 0.69 })
  assert.equal(lowConf.ok, false)
  if (!lowConf.ok) assert.equal(lowConf.code, 'BELOW_THRESHOLD')

  // Both players solve at identical tick 20 -> equal points + early round finish!
  const expectedPts = classicPoints(20, 120)
  const s1Solve = engine.submitGuess('s1', { round: 1, tick: 20, categoryId: p1Target.id, confidence: 0.70 })
  assert.equal(s1Solve.ok, true)
  if (s1Solve.ok) {
    assert.equal(s1Solve.matched, true)
    assert.equal(s1Solve.points, expectedPts)
  }

  // Post-lock guess rejected
  const afterLock = engine.submitGuess('s1', { round: 1, tick: 21, categoryId: p1Target.id, confidence: 0.95 })
  assert.equal(afterLock.ok, false)
  if (!afterLock.ok) assert.equal(afterLock.code, 'ALREADY_SOLVED')

  const s2Solve = engine.submitGuess('s2', { round: 1, tick: 20, categoryId: p2Target.id, confidence: 0.88 })
  assert.equal(s2Solve.ok, true)
  if (s2Solve.ok) assert.equal(s2Solve.points, expectedPts)

  assert.equal(solvedEvents.length, 2)
  const afterR1 = engine.getRoomState(code)!
  assert.equal(afterR1.phase, 'ROUND_RESULTS')
  assert.equal(afterR1.roundSummary?.endedReason, 'all_solved')
  assert.equal(afterR1.leaderboard[0].rank, 1)
  assert.equal(afterR1.leaderboard[1].rank, 1)

  // Round 2: test halfway threshold drop at tick 59 vs tick 60, stale round rejection, and timeout with 1 miss (0 pts)
  clock.advanceBy(2_000)
  assert.equal(engine.getRoomState(code)!.phase, 'WORD_SELECTION')
  const staleSelect = engine.selectWord('s1', { round: 1, categoryId: p1Target.id })
  assert.equal(staleSelect.ok, false)
  if (!staleSelect.ok) assert.equal(staleSelect.code, 'STALE_ROUND')

  const r2p1 = privateBySocket.get('s1')!.offers![1]
  const r2p2 = privateBySocket.get('s2')!.offers![1]
  engine.selectWord('s1', { round: 2, categoryId: r2p1.id })
  engine.selectWord('s2', { round: 2, categoryId: r2p2.id })
  clock.advanceBy(3_000) // DRAWING start

  const staleGuess = engine.submitGuess('s1', { round: 1, tick: 1, categoryId: r2p1.id, confidence: 0.9 })
  assert.equal(staleGuess.ok, false)
  if (!staleGuess.ok) assert.equal(staleGuess.code, 'STALE_ROUND')

  // Advance to tick 59 (58 * 500 = 29_000ms)
  clock.advanceBy(29_000)
  const t59Reject = engine.submitGuess('s1', { round: 2, tick: 59, categoryId: r2p1.id, confidence: 0.40 })
  assert.equal(t59Reject.ok, false)
  if (!t59Reject.ok) assert.equal(t59Reject.code, 'BELOW_THRESHOLD')

  // Advance 500ms -> tick 60 -> 0.35 now qualifies!
  clock.advanceBy(500)
  const t60Accept = engine.submitGuess('s1', { round: 2, tick: 60, categoryId: r2p1.id, confidence: 0.35 })
  assert.equal(t60Accept.ok, true)
  if (t60Accept.ok) assert.equal(t60Accept.points, 300)

  // Player 2 misses -> round times out after remaining 30_500ms
  clock.advanceBy(30_500)
  const r2Results = engine.getRoomState(code)!
  assert.equal(r2Results.phase, 'ROUND_RESULTS')
  assert.equal(r2Results.roundSummary?.endedReason, 'timeout')
  const p2Summary = r2Results.roundSummary!.players.find(p => p.name === 'Sam')!
  assert.equal(p2Summary.solved, false)
  assert.equal(p2Summary.roundPoints, 0)

  // Advance to GAME_RESULTS
  clock.advanceBy(2_000)
  const gameOver = engine.getRoomState(code)!
  assert.equal(gameOver.phase, 'GAME_RESULTS')
  assert.equal(gameOver.leaderboard[0].name, 'Ari')
  assert.equal(gameOver.leaderboard[0].score, expectedPts + 300)
  assert.equal(gameOver.leaderboard[1].name, 'Sam')
  assert.equal(gameOver.leaderboard[1].score, expectedPts)

  // Host triggers rematch -> back to LOBBY with scores reset
  const rematch = engine.rematch('s1')
  assert.equal(rematch.ok, true)
  if (rematch.ok) {
    assert.equal(rematch.room.phase, 'LOBBY')
    assert.equal(rematch.room.round, 0)
    assert.ok(rematch.room.players.every(p => p.score === 0))
  }

  engine.dispose()
  assert.equal(clock.pendingCount(), 0)
})

test('disconnect, reconnect mid-selection and mid-drawing, and empty room TTL expiration', () => {
  const clock = new FakeClock(200_000)
  const privateBySocket = new Map<string, PrivatePlayerState>()
  const closed: RoomClosedEvent[] = []

  const engine = new MultiplayerEngine({
    clock,
    rng: makeRng(99),
    tokenFactory: makeTokenFactory(),
    disconnectGraceMs: 5_000,
    emptyRoomTtlMs: 15_000,
    hooks: {
      onPlayerPrivate: (socketId, state) => privateBySocket.set(socketId, state),
      onRoomClosed: e => closed.push(e),
    },
  })

  const p1 = engine.createRoom('s1', 'Ari', {
    roundCount: 1,
    wordSelectionMs: 10_000,
    countdownMs: 1_000,
    roundResultsMs: 1_000,
  })
  assert.equal(p1.ok, true)
  if (!p1.ok) return
  const code = p1.room.code

  const p2 = engine.joinRoom('s2', code, 'Sam')
  assert.equal(p2.ok, true)
  if (!p2.ok) return

  engine.setModelReady('s1', true)
  engine.setModelReady('s2', true)
  assert.equal(engine.startMatch('s1').ok, true)

  // Disconnect s2 during WORD_SELECTION before s1 picks
  const s2OffersBefore = privateBySocket.get('s2')!.offers!
  engine.handleDisconnect('s2')
  assert.equal(engine.getRoomState(code)!.players.find(p => p.id === p2.playerId)!.connected, false)

  // Bad token rejected
  const badReconn = engine.reconnectPlayer('s2-new', code, p2.playerId, 'wrong-token')
  assert.equal(badReconn.ok, false)
  if (!badReconn.ok) assert.equal(badReconn.code, 'INVALID_RECONNECT')

  // Valid reconnect restores exact offers
  const reconn1 = engine.reconnectPlayer('s2-new', code, p2.playerId, p2.reconnectToken)
  assert.equal(reconn1.ok, true)
  assert.deepEqual(privateBySocket.get('s2-new')!.offers, s2OffersBefore)

  // Both pick words -> COUNTDOWN -> DRAWING
  const p1Choice = privateBySocket.get('s1')!.offers![0]
  const p2Choice = s2OffersBefore[2]
  engine.selectWord('s1', { round: 1, categoryId: p1Choice.id })
  engine.selectWord('s2-new', { round: 1, categoryId: p2Choice.id })
  clock.advanceBy(1_000)
  assert.equal(engine.getRoomState(code)!.phase, 'DRAWING')

  // Disconnect s2-new mid-DRAWING, then reconnect on s2-v3 and solve!
  engine.handleDisconnect('s2-new')
  clock.advanceBy(2_000) // tick 5
  const reconn2 = engine.reconnectPlayer('s2-v3', code, p2.playerId, p2.reconnectToken)
  assert.equal(reconn2.ok, true)
  assert.deepEqual(privateBySocket.get('s2-v3')!.selectedWord, p2Choice)

  const solveAfterReconn = engine.submitGuess('s2-v3', {
    round: 1,
    tick: 5,
    categoryId: p2Choice.id,
    confidence: 0.9,
  })
  assert.equal(solveAfterReconn.ok, true)
  if (solveAfterReconn.ok) assert.equal(solveAfterReconn.matched, true)

  // Disconnect everyone -> room expires after emptyRoomTtlMs
  engine.handleDisconnect('s1')
  engine.handleDisconnect('s2-v3')
  clock.advanceBy(14_999)
  assert.equal(engine.getRoomCount(), 1)
  clock.advanceBy(1)
  assert.equal(engine.getRoomCount(), 0)
  assert.equal(closed.length, 1)
  assert.equal(closed[0].reason, 'expired')
  assert.equal(clock.pendingCount(), 0)
})

test('Socket.IO integration: 8 concurrent clients, wire privacy, clock sync, reconnect, and full match', { timeout: 10_000 }, async t => {
  const server = createApp({
    engine: {
      rng: makeRng(2027),
      disconnectGraceMs: 5_000,
      emptyRoomTtlMs: 5_000,
    },
  })
  const url = await server.listen({ port: 0, host: '127.0.0.1' })
  const clients: TypedClient[] = []

  const connectClient = async (): Promise<TypedClient> => {
    const socket: TypedClient = io(url, {
      forceNew: true,
      path: SOCKET_PATH,
      transports: ['websocket'],
      autoConnect: false,
    })
    clients.push(socket)
    const configPromise = waitForEvent(socket, 'config')
    socket.connect()
    const cfg = await configPromise
    assert.deepEqual(cfg, { categories: 345, tickMs: 500 })
    return socket
  }

  t.after(async () => {
    clients.forEach(c => c.close())
    await server.close()
  })

  // Connect 8 clients concurrently
  const sockets = await Promise.all(Array.from({ length: 8 }, () => connectClient()))

  // Clock sync check
  const syncAck = (await emitAck(sockets[0], 'clock:sync', { clientSentAt: 1234 })) as AckResult<{
    serverTime: number
    clientSentAt: number
  }>
  assert.equal(syncAck.ok, true)
  if (syncAck.ok) {
    assert.equal(syncAck.clientSentAt, 1234)
    assert.ok(typeof syncAck.serverTime === 'number' && syncAck.serverTime > 0)
  }

  // Host creates room with fast timers for real-socket E2E flow
  const created = (await emitAck(sockets[0], 'room:create', {
    name: 'Host',
    settings: {
      roundCount: 1,
      roundDurationSec: 15,
      wordSelectionMs: 5_000,
      countdownMs: 100,
      roundResultsMs: 100,
    },
  })) as AckResult<{ room: PublicRoomState; playerId: string; reconnectToken: string }>
  assert.equal(created.ok, true)
  if (!created.ok) return
  const code = created.room.code

  // Remaining 7 clients join concurrently
  const joins = (await Promise.all(
    sockets.slice(1).map((s, idx) => emitAck(s, 'room:join', { code, name: `Player${idx + 2}` }))
  )) as Array<AckResult<{ room: PublicRoomState; playerId: string; reconnectToken: string }>>
  for (const j of joins) assert.equal(j.ok, true)

  const p2Session = joins[0]
  assert.equal(p2Session.ok, true)
  if (!p2Session.ok) return

  // Track every private message each client receives to verify strict wire privacy
  const receivedPrivate = sockets.map(() => [] as PrivatePlayerState[])
  sockets.forEach((s, idx) => {
    s.on('player:private', state => receivedPrivate[idx].push(state))
  })

  // All 8 mark DoodleNet ready
  await Promise.all(sockets.map(s => emitAck(s, 'player:setModelReady', { modelReady: true })))

  // Start match & wait for all 8 private offers
  const privateWaiters = sockets.map(s =>
    waitForEvent(s, 'player:private', p => p.round === 1 && Array.isArray(p.offers))
  )
  const startAck = (await emitAck(sockets[0], 'match:start')) as AckResult<{ room: PublicRoomState }>
  assert.equal(startAck.ok, true)
  const roundOffers = await Promise.all(privateWaiters)

  // Verify each client only ever saw its OWN playerId on player:private and distinct offers
  const allOfferIds = new Set<number>()
  roundOffers.forEach((priv, idx) => {
    assert.equal(priv.offers!.length, 3)
    for (const o of priv.offers!) allOfferIds.add(o.id)
    assert.ok(receivedPrivate[idx].every(msg => msg.playerId === priv.playerId))
  })
  assert.equal(allOfferIds.size, 24)

  // All 8 select their first offered word -> synchronized COUNTDOWN -> DRAWING
  const drawingWaiters = sockets.map(s => waitForEvent(s, 'room:state', r => r.phase === 'DRAWING'))
  await Promise.all(
    sockets.map((s, idx) =>
      emitAck(s, 'word:select', { round: 1, categoryId: roundOffers[idx].offers![0].id })
    )
  )
  const drawingStates = await Promise.all(drawingWaiters)
  const roundStartAt = drawingStates[0].roundStartAt!
  assert.ok(roundStartAt > 0)
  for (const st of drawingStates) assert.equal(st.roundStartAt, roundStartAt)

  // Verify image payload rejected over real wire
  const imageRejected = (await emitAck(sockets[0], 'guess:submit', {
    round: 1,
    tick: 1,
    categoryId: roundOffers[0].offers![0].id,
    confidence: 0.9,
    imageData: 'forbidden',
  })) as AckResult<never>
  assert.equal(imageRejected.ok, false)
  if (!imageRejected.ok) assert.equal(imageRejected.code, 'INVALID_PAYLOAD')

  // Disconnect Player 2 and reconnect on a brand-new socket mid-DRAWING
  sockets[1].close()
  const p2Reconnected = await connectClient()
  const p2PrivWait = waitForEvent(p2Reconnected, 'player:private', p => p.selectedWord !== undefined)
  const reconnAck = (await emitAck(p2Reconnected, 'room:reconnect', {
    code,
    playerId: p2Session.playerId,
    reconnectToken: p2Session.reconnectToken,
  })) as AckResult<{ room: PublicRoomState; playerId: string; reconnectToken: string }>
  assert.equal(reconnAck.ok, true)
  const restoredPriv = await p2PrivWait
  assert.equal(restoredPriv.selectedWord?.id, roundOffers[1].offers![0].id)

  // Replace sockets[1] with reconnected socket and have all 8 players solve at tick 1
  const activeSockets = [sockets[0], p2Reconnected, ...sockets.slice(2)]
  const gameResultsWaiter = waitForEvent(sockets[0], 'room:state', r => r.phase === 'GAME_RESULTS')

  const guessAcks = (await Promise.all(
    activeSockets.map((s, idx) =>
      emitAck(s, 'guess:submit', {
        round: 1,
        tick: 1,
        categoryId: roundOffers[idx].offers![0].id,
        confidence: 0.95,
      })
    )
  )) as Array<AckResult<{ matched: boolean; solved: boolean; points: number }>>

  const expectedPoints = classicPoints(1, 30)
  for (const ack of guessAcks) {
    assert.equal(ack.ok, true)
    if (ack.ok) {
      assert.equal(ack.matched, true)
      assert.equal(ack.points, expectedPoints)
    }
  }

  const finalState = await gameResultsWaiter
  assert.equal(finalState.phase, 'GAME_RESULTS')
  assert.equal(finalState.roundSummary?.endedReason, 'all_solved')
  assert.ok(finalState.leaderboard.every(e => e.score === expectedPoints && e.rank === 1))

  // Host triggers rematch over real wire
  const rematchAck = (await emitAck(sockets[0], 'match:rematch')) as AckResult<{ room: PublicRoomState }>
  assert.equal(rematchAck.ok, true)
  if (rematchAck.ok) assert.equal(rematchAck.room.phase, 'LOBBY')
})

test('a lobby waits minutes for a host who left to share the invite, and keeps a winner who leaves the results', () => {
  const clock = new FakeClock(300_000)
  const engine = new MultiplayerEngine({ clock, rng: makeRng(7), tokenFactory: makeTokenFactory() })
  const host = engine.createRoom('h', 'Ari', { mode: 'time_attack', roundDurationSec: 15, countdownMs: 0 })
  assert.ok(host.ok)
  const code = host.room.code
  engine.handleDisconnect('h')
  clock.advanceBy(299_000)
  assert.ok(engine.reconnectPlayer('h', code, host.playerId, host.reconnectToken).ok)
  engine.handleDisconnect('h')
  clock.advanceBy(300_000)
  assert.equal(engine.getRoomCount(), 0)

  const winner = engine.createRoom('h', 'Ari', { mode: 'time_attack', roundDurationSec: 15, countdownMs: 0 })
  assert.ok(winner.ok)
  assert.ok(engine.joinRoom('g', winner.room.code, 'Sam').ok)
  engine.setModelReady('h', true)
  engine.setModelReady('g', true)
  assert.ok(engine.startMatch('h').ok)
  clock.advanceBy(15_000)
  assert.equal(engine.getRoomState(winner.room.code)!.phase, 'GAME_RESULTS')
  engine.leaveRoom('h')
  const after = engine.getRoomState(winner.room.code)!
  assert.deepEqual(after.leaderboard.map(p => p.name), ['Ari', 'Sam'])
  assert.ok(engine.rematch('g').ok, 'the remaining player hosts the rematch')
  assert.deepEqual(engine.getRoomState(winner.room.code)!.players.map(p => p.name), ['Sam'])
})

test('verifier edge cases: transient disconnect preservation, lobby grace, zero timers, and undefined settings', () => {
  const clock = new FakeClock(300_000)
  const privateBySocket = new Map<string, PrivatePlayerState>()
  const closed: RoomClosedEvent[] = []
  const engine = new MultiplayerEngine({
    clock,
    rng: makeRng(123),
    tokenFactory: makeTokenFactory(),
    futureSkewToleranceTicks: 0,
    disconnectGraceMs: 5_000,
    lobbyGraceMs: 5_000,
    emptyRoomTtlMs: 15_000,
    hooks: {
      onPlayerPrivate: (socketId, state) => privateBySocket.set(socketId, state),
      onRoomClosed: e => closed.push(e),
    },
  })

  // (e) undefined fields in partial settings must not clobber valid defaults
  const created = engine.createRoom('h1', 'Host', {
    roundCount: undefined,
    roundDurationSec: 60,
    countdownMs: 0,
    roundResultsMs: 0,
  })
  assert.equal(created.ok, true)
  if (!created.ok) return
  const code = created.room.code
  assert.equal(created.room.settings.roundCount, 10)
  assert.equal(created.room.totalTicks, 120)

  const updUndef = engine.updateSettings('h1', { roundDurationSec: undefined, roundCount: 2 })
  assert.equal(updUndef.ok, true)
  if (updUndef.ok) {
    assert.equal(updUndef.room.settings.roundDurationSec, 60)
    assert.equal(updUndef.room.settings.roundCount, 2)
  }

  // (a) Lobby lobbyGraceMs: reconnect before grace succeeds; after grace fails with INVALID_RECONNECT
  const g1 = engine.joinRoom('g1', code, 'Guest1')
  assert.equal(g1.ok, true)
  if (!g1.ok) return
  engine.handleDisconnect('g1')
  clock.advanceBy(4_000)
  const beforeGrace = engine.reconnectPlayer('g1-re', code, g1.playerId, g1.reconnectToken)
  assert.equal(beforeGrace.ok, true)

  engine.handleDisconnect('g1-re')
  clock.advanceBy(5_000) // grace expired -> removed from LOBBY
  assert.equal(engine.getRoomState(code)!.players.length, 1)
  const afterGrace = engine.reconnectPlayer('g1-late', code, g1.playerId, g1.reconnectToken)
  assert.equal(afterGrace.ok, false)
  if (!afterGrace.ok) assert.equal(afterGrace.code, 'INVALID_RECONNECT')

  // (d) Explicit leaveRoom while another player is transiently disconnected preserves room for emptyRoomTtlMs
  const g2 = engine.joinRoom('g2', code, 'Guest2')
  assert.equal(g2.ok, true)
  if (!g2.ok) return
  engine.handleDisconnect('h1')
  assert.equal(engine.getRoomState(code)!.hostId, g2.playerId) // host transferred on disconnect
  clock.advanceBy(1_000)
  engine.leaveRoom('g2')
  assert.equal(engine.getRoomCount(), 1) // room preserved for h1!
  const h1Reconn = engine.reconnectPlayer('h1-re', code, created.playerId, created.reconnectToken)
  assert.equal(h1Reconn.ok, true)

  // Re-join g3 & test (c) transient disconnect does NOT forfeit round, while explicit leaveRoom DOES end round
  const g3 = engine.joinRoom('g3', code, 'Guest3')
  assert.equal(g3.ok, true)
  if (!g3.ok) return
  engine.setModelReady('h1-re', true)
  engine.setModelReady('g3', true)
  assert.equal(engine.startMatch('h1-re').ok, true)

  const h1Word = privateBySocket.get('h1-re')!.offers![0]
  const g3Word = privateBySocket.get('g3')!.offers![0]
  assert.equal(engine.selectWord('h1-re', { round: 1, categoryId: h1Word.id }).ok, true)
  assert.equal(engine.selectWord('g3', { round: 1, categoryId: g3Word.id }).ok, true)
  // (e) countdownMs: 0 goes straight into DRAWING
  assert.equal(engine.getRoomState(code)!.phase, 'DRAWING')

  // Host solves at tick 1 (also verifies serverTick clamping >= 1 with futureSkewToleranceTicks=0)
  const h1Solve = engine.submitGuess('h1-re', { round: 1, tick: 1, categoryId: h1Word.id, confidence: 0.9 })
  assert.equal(h1Solve.ok, true)

  // Guest3 has a transient 1s disconnect -> round MUST stay in DRAWING, NOT forfeit Guest3!
  engine.handleDisconnect('g3')
  assert.equal(engine.getRoomState(code)!.phase, 'DRAWING')
  clock.advanceBy(1_000) // tick 3
  const g3Reconn = engine.reconnectPlayer('g3-re', code, g3.playerId, g3.reconnectToken)
  assert.equal(g3Reconn.ok, true)
  const g3Solve = engine.submitGuess('g3-re', { round: 1, tick: 3, categoryId: g3Word.id, confidence: 0.9 })
  assert.equal(g3Solve.ok, true)
  assert.equal(engine.getRoomState(code)!.phase, 'ROUND_RESULTS')

  // (b) Disconnect during ROUND_RESULTS + host transfer + roundResultsMs: 0 advancing to Round 2
  engine.handleDisconnect('h1-re')
  assert.equal(engine.getRoomState(code)!.hostId, g3.playerId)
  clock.advanceBy(0) // fires 0ms roundResultsMs timer -> Round 2 WORD_SELECTION
  assert.equal(engine.getRoomState(code)!.phase, 'WORD_SELECTION')
  assert.equal(engine.getRoomState(code)!.round, 2)
  assert.equal(engine.reconnectPlayer('h1-v3', code, created.playerId, created.reconnectToken).ok, true)

  // Round 2: explicit leaveRoom DOES allow early finish when remaining player solves
  const r2h1 = privateBySocket.get('h1-v3')!.offers![0]
  const r2g3 = privateBySocket.get('g3-re')!.offers![0]
  engine.selectWord('h1-v3', { round: 2, categoryId: r2h1.id })
  engine.selectWord('g3-re', { round: 2, categoryId: r2g3.id })
  assert.equal(engine.getRoomState(code)!.phase, 'DRAWING')

  engine.submitGuess('h1-v3', { round: 2, tick: 1, categoryId: r2h1.id, confidence: 0.9 })
  engine.leaveRoom('g3-re')
  assert.equal(engine.getRoomState(code)!.phase, 'ROUND_RESULTS')
  clock.advanceBy(0)
  assert.equal(engine.getRoomState(code)!.phase, 'GAME_RESULTS')

  // Test disconnect during COUNTDOWN with positive countdownMs
  const r2 = engine.createRoom('c1', 'C1', { roundCount: 1, countdownMs: 2_000, roundResultsMs: 1_000 })
  assert.equal(r2.ok, true)
  if (!r2.ok) return
  const c2 = engine.joinRoom('c2', r2.room.code, 'C2')
  assert.equal(c2.ok, true)
  if (!c2.ok) return
  engine.setModelReady('c1', true)
  engine.setModelReady('c2', true)
  engine.startMatch('c1')
  engine.selectWord('c1', { round: 1, categoryId: privateBySocket.get('c1')!.offers![0].id })
  engine.selectWord('c2', { round: 1, categoryId: privateBySocket.get('c2')!.offers![0].id })
  assert.equal(engine.getRoomState(r2.room.code)!.phase, 'COUNTDOWN')
  engine.handleDisconnect('c1')
  assert.equal(engine.getRoomState(r2.room.code)!.hostId, c2.playerId)
  clock.advanceBy(2_000)
  assert.equal(engine.getRoomState(r2.room.code)!.phase, 'DRAWING')
  assert.equal(engine.reconnectPlayer('c1-re', r2.room.code, r2.playerId, r2.reconnectToken).ok, true)

  engine.dispose()
  assert.equal(clock.pendingCount(), 0)
  assert.equal(closed.length, 0)
})

test('engine 32-player 10-round stress: cap, disjoint & non-repeating word pool, zero wrong-guess broadcasts, ties, misses, and rematch', () => {
  const clock = new FakeClock(400_000)
  const privateBySocket = new Map<string, PrivatePlayerState>()
  let roomStateBroadcasts = 0

  const engine = new MultiplayerEngine({
    clock,
    rng: makeRng(3232),
    tokenFactory: makeTokenFactory(),
    hooks: {
      onRoomState: () => {
        roomStateBroadcasts++
      },
      onPlayerPrivate: (socketId, state) => privateBySocket.set(socketId, state),
    },
  })

  const host = engine.createRoom('s1', 'P1', {
    roundCount: 10,
    roundDurationSec: 60,
    wordSelectionMs: 10_000,
    countdownMs: 0,
    roundResultsMs: 1_000,
  })
  assert.equal(host.ok, true)
  if (!host.ok) return
  const code = host.room.code
  engine.setModelReady('s1', true)

  for (let i = 2; i <= 32; i++) {
    assert.equal(engine.joinRoom(`s${i}`, code, `P${i}`).ok, true)
    engine.setModelReady(`s${i}`, true)
  }

  // 33rd player rejected cleanly at cap 32
  const overflow = engine.joinRoom('s33', code, 'P33')
  assert.equal(overflow.ok, false)
  if (!overflow.ok) assert.equal(overflow.code, 'ROOM_FULL')

  // No-op duplicate setModelReady should not broadcast room:state
  const broadcastsBeforeNoop = roomStateBroadcasts
  const noopRes = engine.setModelReady('s1', true)
  assert.equal(noopRes.ok, true)
  assert.equal(roomStateBroadcasts, broadcastsBeforeNoop)

  assert.equal(engine.startMatch('s1').ok, true)

  const perPlayerSeen = Array.from({ length: 32 }, () => new Set<number>())
  const globalSeen = new Set<number>()
  const expectedScores = new Array<number>(32).fill(0)

  for (let round = 1; round <= 10; round++) {
    const room = engine.getRoomState(code)!
    assert.equal(room.phase, 'WORD_SELECTION')
    assert.equal(room.round, round)

    const roundOffered = new Set<number>()
    for (let i = 1; i <= 32; i++) {
      const priv = privateBySocket.get(`s${i}`)!
      assert.equal(priv.round, round)
      assert.equal(priv.offers?.length, 3)
      for (const c of priv.offers!) {
        assert.equal(roundOffered.has(c.id), false, `Duplicate offer ${c.id} in round ${round}`)
        assert.equal(perPlayerSeen[i - 1].has(c.id), false, `Player P${i} repeated offer ${c.id} in round ${round}`)
        roundOffered.add(c.id)
        perPlayerSeen[i - 1].add(c.id)
        globalSeen.add(c.id)
      }
      assert.equal(engine.selectWord(`s${i}`, { round, categoryId: priv.offers![0].id }).ok, true)
    }

    assert.equal(roundOffered.size, 96)
    if (round === 3) assert.equal(globalSeen.size, 288)
    if (round === 4) assert.equal(globalSeen.size, 345)

    assert.equal(engine.getRoomState(code)!.phase, 'DRAWING')

    if (round === 1) {
      // Wrong guesses from all 32 players must NEVER broadcast room:state
      const beforeWrong = roomStateBroadcasts
      for (let i = 1; i <= 32; i++) {
        const targetId = privateBySocket.get(`s${i}`)!.selectedWord!.id
        const wrong = engine.submitGuess(`s${i}`, {
          round,
          tick: 1,
          categoryId: (targetId + 1) % 345,
          confidence: 0.9,
        })
        assert.equal(wrong.ok, true)
        if (wrong.ok) {
          assert.equal(wrong.matched, false)
          assert.equal(wrong.points, 0)
        }
      }
      assert.equal(roomStateBroadcasts, beforeWrong)

      // Staggered tied solves at tick 2 (players 1..16) and tick 5 (players 17..32)
      clock.advanceBy(500) // tick 2
      for (let i = 1; i <= 16; i++) {
        const targetId = privateBySocket.get(`s${i}`)!.selectedWord!.id
        const res = engine.submitGuess(`s${i}`, { round, tick: 2, categoryId: targetId, confidence: 0.9 })
        assert.equal(res.ok, true)
        expectedScores[i - 1] += classicPoints(2, 120)
      }
      clock.advanceBy(1_500) // tick 5
      for (let i = 17; i <= 32; i++) {
        const targetId = privateBySocket.get(`s${i}`)!.selectedWord!.id
        const res = engine.submitGuess(`s${i}`, { round, tick: 5, categoryId: targetId, confidence: 0.85 })
        assert.equal(res.ok, true)
        expectedScores[i - 1] += classicPoints(5, 120)
      }
      const r1Summary = engine.getRoomState(code)!
      assert.equal(r1Summary.phase, 'ROUND_RESULTS')
      assert.equal(r1Summary.roundSummary?.endedReason, 'all_solved')
    } else if (round === 2) {
      // 24 solve at tick 10, 8 miss via timeout
      clock.advanceBy(4_500) // tick 10
      for (let i = 1; i <= 24; i++) {
        const targetId = privateBySocket.get(`s${i}`)!.selectedWord!.id
        assert.equal(engine.submitGuess(`s${i}`, { round, tick: 10, categoryId: targetId, confidence: 0.8 }).ok, true)
        expectedScores[i - 1] += classicPoints(10, 120)
      }
      clock.advanceBy(55_500) // timeout
      const r2Summary = engine.getRoomState(code)!
      assert.equal(r2Summary.phase, 'ROUND_RESULTS')
      assert.equal(r2Summary.roundSummary?.endedReason, 'timeout')
      assert.equal(r2Summary.roundSummary?.players.filter(p => !p.solved).length, 8)
    } else {
      // All 32 solve concurrently at tick 1
      for (let i = 1; i <= 32; i++) {
        const targetId = privateBySocket.get(`s${i}`)!.selectedWord!.id
        assert.equal(engine.submitGuess(`s${i}`, { round, tick: 1, categoryId: targetId, confidence: 0.95 }).ok, true)
        expectedScores[i - 1] += classicPoints(1, 120)
      }
      assert.equal(engine.getRoomState(code)!.phase, 'ROUND_RESULTS')
    }

    clock.advanceBy(1_000) // roundResultsMs -> next round or GAME_RESULTS
  }

  for (let i = 0; i < 32; i++) {
    assert.equal(perPlayerSeen[i].size, 30, `Player P${i + 1} expected 30 unique offers over 10 rounds`)
  }
  assert.equal(globalSeen.size, 345)

  const finalRoom = engine.getRoomState(code)!
  assert.equal(finalRoom.phase, 'GAME_RESULTS')
  assert.equal(finalRoom.leaderboard.length, 32)
  // Top 16 tied at rank 1, next 8 tied at rank 17, bottom 8 tied at rank 25
  assert.equal(finalRoom.leaderboard[0].rank, 1)
  assert.equal(finalRoom.leaderboard[15].rank, 1)
  assert.equal(finalRoom.leaderboard[16].rank, 17)
  assert.equal(finalRoom.leaderboard[23].rank, 17)
  assert.equal(finalRoom.leaderboard[24].rank, 25)
  assert.equal(finalRoom.leaderboard[31].rank, 25)
  for (let i = 0; i < 32; i++) {
    const entry = finalRoom.leaderboard.find(e => e.name === `P${i + 1}`)!
    assert.equal(entry.score, expectedScores[i])
  }

  const rematch = engine.rematch('s1')
  assert.equal(rematch.ok, true)
  if (rematch.ok) {
    assert.equal(rematch.room.phase, 'LOBBY')
    assert.equal(rematch.room.players.length, 32)
    assert.ok(rematch.room.players.every(p => p.score === 0))
  }

  engine.dispose()
  assert.equal(clock.pendingCount(), 0)
})

test('Socket.IO 24-simultaneous-client match: 5 rounds (>345 offers), wire privacy, wrong-guess silence, ties/staggered/miss scoring, and rematch', { timeout: 20_000 }, async t => {
  const server = createApp({
    engine: {
      rng: makeRng(2424),
      disconnectGraceMs: 120,
      emptyRoomTtlMs: 5_000,
    },
  })
  const url = await server.listen({ port: 0, host: '127.0.0.1' })
  const allClients: TypedClient[] = []

  const connectClient = async (): Promise<TypedClient> => {
    const socket: TypedClient = io(url, {
      forceNew: true,
      path: SOCKET_PATH,
      transports: ['websocket'],
      autoConnect: false,
    })
    allClients.push(socket)
    const cfgWait = waitForEvent(socket, 'config')
    socket.connect()
    await cfgWait
    return socket
  }

  t.after(async () => {
    allClients.forEach(c => c.close())
    await server.close()
  })

  // Connect 24 real Socket.IO clients concurrently
  const sockets = await Promise.all(Array.from({ length: 24 }, () => connectClient()))

  const created = (await emitAck(sockets[0], 'room:create', {
    name: 'P1',
    settings: {
      roundCount: 5,
      roundDurationSec: 15,
      wordSelectionMs: 5_000,
      countdownMs: 40,
      roundResultsMs: 40,
    },
  })) as AckResult<{ room: PublicRoomState; playerId: string; reconnectToken: string }>
  assert.equal(created.ok, true)
  if (!created.ok) return
  const code = created.room.code

  // Remaining 23 join concurrently
  const joinAcks = (await Promise.all(
    sockets.slice(1).map((s, idx) => emitAck(s, 'room:join', { code, name: `P${idx + 2}` }))
  )) as Array<AckResult<{ room: PublicRoomState; playerId: string; reconnectToken: string }>>
  for (const ack of joinAcks) assert.equal(ack.ok, true)

  const sessions = [
    { playerId: created.playerId, reconnectToken: created.reconnectToken },
    ...joinAcks.map(a => {
      if (!a.ok) throw new Error('join failed')
      return { playerId: a.playerId, reconnectToken: a.reconnectToken }
    }),
  ]

  // Strict wire privacy tracker across all 24 sockets
  const receivedPrivate = sockets.map(() => [] as PrivatePlayerState[])
  sockets.forEach((s, idx) => {
    s.on('player:private', state => receivedPrivate[idx].push(state))
  })

  // All 24 set modelReady concurrently
  const readyAcks = (await Promise.all(
    sockets.map(s => emitAck(s, 'player:setModelReady', { modelReady: true }))
  )) as Array<AckResult<{ room: PublicRoomState }>>
  for (const ack of readyAcks) assert.equal(ack.ok, true)

  const perPlayerSeen = Array.from({ length: 24 }, () => new Set<number>())
  const globalSeen = new Set<number>()
  const expectedScores = new Array<number>(24).fill(0)
  const totalTicks = 30

  // Start 5-round match (24 * 3 * 5 = 360 offers > 345 DoodleNet categories)
  let nextOffersWaiters = sockets.map(s =>
    waitForEvent(s, 'player:private', p => p.round === 1 && Array.isArray(p.offers))
  )
  const startAck = (await emitAck(sockets[0], 'match:start')) as AckResult<{ room: PublicRoomState }>
  assert.equal(startAck.ok, true)

  for (let round = 1; round <= 5; round++) {
    const roundOffers = await Promise.all(nextOffersWaiters)

    // Verify 100% disjointness within round + zero personal repeats + strict wire privacy
    const roundIds = new Set<number>()
    for (let i = 0; i < 24; i++) {
      const priv = roundOffers[i]
      assert.equal(priv.playerId, sessions[i].playerId)
      assert.equal(priv.offers?.length, 3)
      for (const c of priv.offers!) {
        assert.equal(roundIds.has(c.id), false, `Round ${round} duplicated category ${c.id}`)
        assert.equal(perPlayerSeen[i].has(c.id), false, `Player ${i + 1} repeated category ${c.id} in round ${round}`)
        roundIds.add(c.id)
        perPlayerSeen[i].add(c.id)
        globalSeen.add(c.id)
      }
      assert.ok(receivedPrivate[i].every(m => m.playerId === sessions[i].playerId))
    }
    assert.equal(roundIds.size, 72)

    // All 24 select words concurrently -> synchronized DRAWING
    const drawingWaiters = sockets.map(s =>
      waitForEvent(s, 'room:state', r => r.phase === 'DRAWING' && r.round === round)
    )
    const selectAcks = (await Promise.all(
      sockets.map((s, i) =>
        emitAck(s, 'word:select', { round, categoryId: roundOffers[i].offers![0].id })
      )
    )) as Array<AckResult<{ round: number }>>
    for (const ack of selectAcks) assert.equal(ack.ok, true)

    const drawingStates = await Promise.all(drawingWaiters)
    const startAt = drawingStates[0].roundStartAt!
    for (const st of drawingStates) assert.equal(st.roundStartAt, startAt)

    // Arm waiters for next round offers or GAME_RESULTS before finishing this round
    if (round < 5) {
      nextOffersWaiters = sockets.map(s =>
        waitForEvent(s, 'player:private', p => p.round === round + 1 && Array.isArray(p.offers))
      )
    }
    const roundEndWaiter = waitForEvent(
      sockets[0],
      'room:state',
      r => r.phase === 'ROUND_RESULTS' && r.round === round
    )
    const gameResultsWaiter =
      round === 5 ? waitForEvent(sockets[0], 'room:state', r => r.phase === 'GAME_RESULTS') : null

    if (round === 1) {
      // Wrong guesses from all 24 must NOT broadcast room:state
      let wrongBroadcasts = 0
      const onState = () => {
        wrongBroadcasts++
      }
      sockets[0].on('room:state', onState)
      const wrongAcks = (await Promise.all(
        sockets.map((s, i) =>
          emitAck(s, 'guess:submit', {
            round,
            tick: 1,
            categoryId: (roundOffers[i].offers![0].id + 1) % 345,
            confidence: 0.9,
          })
        )
      )) as Array<AckResult<{ matched: boolean; solved: boolean; points: number }>>
      sockets[0].off('room:state', onState)
      for (const ack of wrongAcks) {
        assert.equal(ack.ok, true)
        if (ack.ok) {
          assert.equal(ack.matched, false)
          assert.equal(ack.points, 0)
        }
      }
      assert.equal(wrongBroadcasts, 0)

      // Advance one real tick (550ms -> serverTick = 2) so tick 2 and tick 3 are both valid staggered tiers
      await new Promise(resolve => setTimeout(resolve, 550))
      const solveAcks = (await Promise.all(
        sockets.map((s, i) => {
          const tick = i < 12 ? 2 : 3
          expectedScores[i] += classicPoints(tick, totalTicks)
          return emitAck(s, 'guess:submit', {
            round,
            tick,
            categoryId: roundOffers[i].offers![0].id,
            confidence: 0.92,
          })
        })
      )) as Array<AckResult<{ matched: boolean; points: number }>>
      for (const ack of solveAcks) {
        assert.equal(ack.ok && ack.matched, true)
      }
      const r1End = await roundEndWaiter
      assert.equal(r1End.roundSummary?.endedReason, 'all_solved')
    } else if (round < 5) {
      // Mix of tied tick 1 (0..7) and staggered tick 2 (8..23) -> early finish
      const solveAcks = (await Promise.all(
        sockets.map((s, i) => {
          const tick = i < 8 ? 1 : 2
          expectedScores[i] += classicPoints(tick, totalTicks)
          return emitAck(s, 'guess:submit', {
            round,
            tick,
            categoryId: roundOffers[i].offers![0].id,
            confidence: 0.95,
          })
        })
      )) as Array<AckResult<{ matched: boolean; points: number }>>
      for (const ack of solveAcks) {
        assert.equal(ack.ok && ack.matched, true)
      }
      const rEnd = await roundEndWaiter
      assert.equal(rEnd.roundSummary?.endedReason, 'all_solved')
    } else {
      // Round 5: players 0..22 solve concurrently; player 23 misses (disconnects past 120ms grace)
      sockets[23].close()
      const solveAcks = (await Promise.all(
        sockets.slice(0, 23).map((s, i) => {
          const tick = i < 8 ? 1 : 2
          expectedScores[i] += classicPoints(tick, totalTicks)
          return emitAck(s, 'guess:submit', {
            round,
            tick,
            categoryId: roundOffers[i].offers![0].id,
            confidence: 0.95,
          })
        })
      )) as Array<AckResult<{ matched: boolean; points: number }>>
      for (const ack of solveAcks) {
        assert.equal(ack.ok && ack.matched, true)
      }

      const r5End = await roundEndWaiter
      const p24Summary = r5End.roundSummary?.players.find(p => p.playerId === sessions[23].playerId)!
      assert.equal(p24Summary.solved, false)
      assert.equal(p24Summary.roundPoints, 0)

      const gameOver = await gameResultsWaiter!
      assert.equal(gameOver.phase, 'GAME_RESULTS')
      assert.equal(gameOver.leaderboard.length, 24)
      // Verify exact scores and tie-preserving ranks across all 24 players
      for (let i = 0; i < 24; i++) {
        const entry = gameOver.leaderboard.find(e => e.id === sessions[i].playerId)!
        assert.equal(entry.score, expectedScores[i])
      }
      // Players 0..7 tied at rank 1; players 8..11 tied at rank 9; players 12..22 tied at rank 13; player 23 at rank 24
      assert.equal(gameOver.leaderboard[0].rank, 1)
      assert.equal(gameOver.leaderboard[7].rank, 1)
      assert.equal(gameOver.leaderboard[8].rank, 9)
      assert.equal(gameOver.leaderboard[11].rank, 9)
      assert.equal(gameOver.leaderboard[12].rank, 13)
      assert.equal(gameOver.leaderboard[22].rank, 13)
      assert.equal(gameOver.leaderboard[23].rank, 24)
      assert.equal(gameOver.leaderboard[23].id, sessions[23].playerId)

      // Reconnect player 23 before rematch so all 24 return to LOBBY cleanly
      const p24Reconn = await connectClient()
      const reconnAck = (await emitAck(p24Reconn, 'room:reconnect', {
        code,
        playerId: sessions[23].playerId,
        reconnectToken: sessions[23].reconnectToken,
      })) as AckResult<{ room: PublicRoomState }>
      assert.equal(reconnAck.ok, true)

      const rematchAck = (await emitAck(sockets[0], 'match:rematch')) as AckResult<{ room: PublicRoomState }>
      assert.equal(rematchAck.ok, true)
      if (rematchAck.ok) {
        assert.equal(rematchAck.room.phase, 'LOBBY')
        assert.equal(rematchAck.room.players.length, 24)
        assert.ok(rematchAck.room.players.every(p => p.score === 0))
      }
    }
  }

  for (let i = 0; i < 24; i++) {
    assert.equal(perPlayerSeen[i].size, 15)
  }
  assert.equal(globalSeen.size, 345)
})

test('Socket.IO concurrent multi-room load: 2 rooms x 16 players (32 simultaneous sockets) isolated end-to-end', { timeout: 15_000 }, async t => {
  const server = createApp({
    engine: {
      rng: makeRng(1616),
      disconnectGraceMs: 5_000,
      emptyRoomTtlMs: 5_000,
    },
  })
  const url = await server.listen({ port: 0, host: '127.0.0.1' })
  const clients: TypedClient[] = []

  const connectClient = async (): Promise<TypedClient> => {
    const socket: TypedClient = io(url, {
      forceNew: true,
      path: SOCKET_PATH,
      transports: ['websocket'],
      autoConnect: false,
    })
    clients.push(socket)
    const cfgWait = waitForEvent(socket, 'config')
    socket.connect()
    await cfgWait
    return socket
  }

  t.after(async () => {
    clients.forEach(c => c.close())
    await server.close()
  })

  const allSockets = await Promise.all(Array.from({ length: 32 }, () => connectClient()))
  const roomASockets = allSockets.slice(0, 16)
  const roomBSockets = allSockets.slice(16, 32)

  const runRoom = async (sockets: TypedClient[], prefix: string): Promise<string> => {
    const created = (await emitAck(sockets[0], 'room:create', {
      name: `${prefix}1`,
      settings: {
        roundCount: 1,
        roundDurationSec: 15,
        wordSelectionMs: 5_000,
        countdownMs: 30,
        roundResultsMs: 30,
      },
    })) as AckResult<{ room: PublicRoomState; playerId: string; reconnectToken: string }>
    assert.equal(created.ok, true)
    if (!created.ok) throw new Error('create failed')
    const code = created.room.code

    const seenRoomCodes = new Set<string>()
    sockets.forEach(s => {
      s.on('room:state', st => seenRoomCodes.add(st.code))
    })

    const joins = (await Promise.all(
      sockets.slice(1).map((s, idx) => emitAck(s, 'room:join', { code, name: `${prefix}${idx + 2}` }))
    )) as Array<AckResult<{ room: PublicRoomState }>>
    for (const j of joins) assert.equal(j.ok, true)

    await Promise.all(sockets.map(s => emitAck(s, 'player:setModelReady', { modelReady: true })))

    const offerWaiters = sockets.map(s =>
      waitForEvent(s, 'player:private', p => p.round === 1 && Array.isArray(p.offers))
    )
    const started = (await emitAck(sockets[0], 'match:start')) as AckResult<{ room: PublicRoomState }>
    assert.equal(started.ok, true)
    const offersList = await Promise.all(offerWaiters)

    const offerIds = new Set<number>()
    for (const priv of offersList) {
      assert.equal(priv.roomCode, code)
      for (const o of priv.offers!) offerIds.add(o.id)
    }
    assert.equal(offerIds.size, 48)

    const drawingWaiters = sockets.map(s => waitForEvent(s, 'room:state', r => r.phase === 'DRAWING'))
    await Promise.all(
      sockets.map((s, i) => emitAck(s, 'word:select', { round: 1, categoryId: offersList[i].offers![0].id }))
    )
    await Promise.all(drawingWaiters)

    const resultsWaiter = waitForEvent(sockets[0], 'room:state', r => r.phase === 'GAME_RESULTS')
    const solveAcks = (await Promise.all(
      sockets.map((s, i) =>
        emitAck(s, 'guess:submit', {
          round: 1,
          tick: 1,
          categoryId: offersList[i].offers![0].id,
          confidence: 0.95,
        })
      )
    )) as Array<AckResult<{ matched: boolean }>>
    for (const ack of solveAcks) assert.equal(ack.ok && ack.matched, true)

    const finalState = await resultsWaiter
    assert.equal(finalState.leaderboard.length, 16)
    assert.deepEqual([...seenRoomCodes], [code])
    return code
  }

  const [codeA, codeB] = await Promise.all([runRoom(roomASockets, 'A'), runRoom(roomBSockets, 'B')])
  assert.notEqual(codeA, codeB)
})

test('P1 modes: time_attack sprint, multi-word solve, word:skip cooldown, and one_stroke round-trip', () => {
  const clock = new FakeClock(500_000)
  const privateBySocket = new Map<string, PrivatePlayerState>()
  const engine = new MultiplayerEngine({
    clock,
    rng: makeRng(777),
    tokenFactory: makeTokenFactory(),
    skipCooldownMs: 2_000,
    hooks: {
      onPlayerPrivate: (socketId, state) => privateBySocket.set(socketId, state),
    },
  })

  // One Stroke mode round-trip in create + updateSettings
  const os = engine.createRoom('o1', 'OneStrokeHost', { mode: 'one_stroke', roundCount: 1, countdownMs: 0 })
  assert.equal(os.ok, true)
  if (!os.ok) return
  assert.equal(os.room.settings.mode, 'one_stroke')
  assert.equal(engine.updateSettings('o1', { mode: 'classic' }).ok, true)
  assert.equal(engine.getRoomState(os.room.code)!.settings.mode, 'classic')
  assert.equal(engine.updateSettings('o1', { mode: 'one_stroke' }).ok, true)
  assert.equal(engine.getRoomState(os.room.code)!.settings.mode, 'one_stroke')

  // Time Attack sprint
  const ta = engine.createRoom('t1', 'Ari', {
    mode: 'time_attack',
    roundDurationSec: 30,
    countdownMs: 1_000,
  })
  assert.equal(ta.ok, true)
  if (!ta.ok) return
  const code = ta.room.code
  assert.equal(ta.room.totalRounds, 1)
  assert.equal(engine.joinRoom('t2', code, 'Sam').ok, true)
  engine.setModelReady('t1', true)
  engine.setModelReady('t2', true)

  // Match start skips WORD_SELECTION straight to COUNTDOWN with disjoint words dealt
  const started = engine.startMatch('t1')
  assert.equal(started.ok, true)
  assert.equal(engine.getRoomState(code)!.phase, 'COUNTDOWN')
  const t1Word1 = privateBySocket.get('t1')!.selectedWord!
  const t2Word1 = privateBySocket.get('t2')!.selectedWord!
  assert.ok(t1Word1 && t2Word1)
  assert.notEqual(t1Word1.id, t2Word1.id)

  // Enter DRAWING
  clock.advanceBy(1_000)
  assert.equal(engine.getRoomState(code)!.phase, 'DRAWING')

  // Solve word 1 at tick 1 -> +100 pts, solvedCount=1, immediate next unique word
  const solve1 = engine.submitGuess('t1', { round: 1, tick: 1, categoryId: t1Word1.id, confidence: 0.9 })
  assert.equal(solve1.ok, true)
  if (!solve1.ok) return
  assert.equal(solve1.matched, true)
  assert.equal(solve1.points, 100)
  assert.ok(solve1.nextWord && solve1.nextWord.id !== t1Word1.id && solve1.nextWord.id !== t2Word1.id)
  const t1Word2 = privateBySocket.get('t1')!.selectedWord!
  assert.equal(t1Word2.id, solve1.nextWord.id)

  // Cannot double-score a second word on the same tick 1
  const sameTick = engine.submitGuess('t1', { round: 1, tick: 1, categoryId: t1Word2.id, confidence: 0.9 })
  assert.equal(sameTick.ok, false)
  if (!sameTick.ok) assert.equal(sameTick.code, 'STALE_TICK')

  // Next tick (tick 2) scores word 2 cleanly
  clock.advanceBy(500)
  const solve2 = engine.submitGuess('t1', { round: 1, tick: 2, categoryId: t1Word2.id, confidence: 0.9 })
  assert.equal(solve2.ok && solve2.matched && solve2.points === 100, true)
  const t1Word3 = privateBySocket.get('t1')!.selectedWord!
  assert.notEqual(t1Word3.id, t1Word2.id)

  // word:skip deals a new unique word with 0 points, then enforces 2s cooldown
  const skip1 = engine.skipWord('t2', { round: 1 })
  assert.equal(skip1.ok, true)
  if (!skip1.ok) return
  assert.notEqual(skip1.nextWord.id, t2Word1.id)
  assert.equal(privateBySocket.get('t2')!.selectedWord!.id, skip1.nextWord.id)

  const skipTooFast = engine.skipWord('t2', { round: 1 })
  assert.equal(skipTooFast.ok, false)
  if (!skipTooFast.ok) assert.equal(skipTooFast.code, 'SKIP_COOLDOWN')

  clock.advanceBy(2_000)
  const skip2 = engine.skipWord('t2', { round: 1 })
  assert.equal(skip2.ok, true)
  if (skip2.ok) assert.notEqual(skip2.nextWord.id, skip1.nextWord.id)

  // Sprint timer expiry -> straight to GAME_RESULTS leaderboard
  clock.advanceBy(27_500)
  const ended = engine.getRoomState(code)!
  assert.equal(ended.phase, 'GAME_RESULTS')
  assert.equal(ended.leaderboard[0].name, 'Ari')
  assert.equal(ended.leaderboard[0].score, 200)
  assert.equal(ended.leaderboard[0].solvedCount, 2)
  assert.equal(ended.leaderboard[1].name, 'Sam')
  assert.equal(ended.leaderboard[1].score, 0)
  assert.equal(ended.leaderboard[1].solvedCount, 0)

  // word:skip rejected outside DRAWING / classic
  assert.equal(engine.skipWord('t1', { round: 1 }).ok, false)

  engine.dispose()
  assert.equal(clock.pendingCount(), 0)
})

test('P1 mode battle_royale: 24-player shrinking timers, unsolved & slowest-tick elimination, tie fairness, spectators, and survivor ranking', () => {
  const clock = new FakeClock(600_000)
  const privateBySocket = new Map<string, PrivatePlayerState>()
  const engine = new MultiplayerEngine({
    clock,
    rng: makeRng(8888),
    tokenFactory: makeTokenFactory(),
    hooks: {
      onPlayerPrivate: (socketId, state) => privateBySocket.set(socketId, state),
    },
  })

  const created = engine.createRoom('b1', 'B1', {
    mode: 'battle_royale',
    roundDurationSec: 60,
    roundCount: 10,
    wordSelectionMs: 5_000,
    countdownMs: 0,
    roundResultsMs: 1_000,
  })
  assert.equal(created.ok, true)
  if (!created.ok) return
  const code = created.room.code
  engine.setModelReady('b1', true)
  for (let i = 2; i <= 24; i++) {
    assert.equal(engine.joinRoom(`b${i}`, code, `B${i}`).ok, true)
    engine.setModelReady(`b${i}`, true)
  }

  assert.equal(engine.startMatch('b1').ok, true)

  // Round 1 (60s = 120 ticks): 16 solve, 8 miss -> timeout eliminates all 8 unsolved
  assert.equal(engine.getRoomState(code)!.totalTicks, 120)
  for (let i = 1; i <= 24; i++) {
    const offer = privateBySocket.get(`b${i}`)!.offers![0]
    assert.equal(engine.selectWord(`b${i}`, { round: 1, categoryId: offer.id }).ok, true)
  }
  assert.equal(engine.getRoomState(code)!.phase, 'DRAWING')
  for (let i = 1; i <= 16; i++) {
    const target = privateBySocket.get(`b${i}`)!.selectedWord!
    assert.equal(engine.submitGuess(`b${i}`, { round: 1, tick: 1, categoryId: target.id, confidence: 0.9 }).ok, true)
  }
  clock.advanceBy(60_000)
  const r1 = engine.getRoomState(code)!
  assert.equal(r1.phase, 'ROUND_RESULTS')
  assert.equal(r1.players.filter(p => !p.eliminated).length, 16)
  assert.equal(r1.players.filter(p => p.eliminated && p.eliminatedRound === 1).length, 8)

  // Round 2 (50s = 100 ticks): eliminated players get no offers & cannot select/guess; all 16 alive solve -> slowest 25% (4) eliminated
  clock.advanceBy(1_000)
  const r2Start = engine.getRoomState(code)!
  assert.equal(r2Start.phase, 'WORD_SELECTION')
  assert.equal(r2Start.round, 2)
  assert.equal(r2Start.totalTicks, 100)
  assert.equal(privateBySocket.get('b17')!.offers, undefined)
  const elimSelect = engine.selectWord('b17', { round: 2, categoryId: 0 })
  assert.equal(elimSelect.ok, false)
  if (!elimSelect.ok) assert.equal(elimSelect.code, 'PLAYER_ELIMINATED')

  for (let i = 1; i <= 16; i++) {
    const offer = privateBySocket.get(`b${i}`)!.offers![0]
    assert.equal(engine.selectWord(`b${i}`, { round: 2, categoryId: offer.id }).ok, true)
  }
  assert.equal(engine.getRoomState(code)!.phase, 'DRAWING')

  const elimGuess = engine.submitGuess('b17', { round: 2, tick: 1, categoryId: 0, confidence: 0.9 })
  assert.equal(elimGuess.ok, false)
  if (!elimGuess.ok) assert.equal(elimGuess.code, 'PLAYER_ELIMINATED')

  // Players 1..12 solve at tick 1, players 13..16 solve at tick 4 (slowest 4)
  for (let i = 1; i <= 12; i++) {
    const target = privateBySocket.get(`b${i}`)!.selectedWord!
    assert.equal(engine.submitGuess(`b${i}`, { round: 2, tick: 1, categoryId: target.id, confidence: 0.9 }).ok, true)
  }
  clock.advanceBy(1_500) // tick 4
  for (let i = 13; i <= 16; i++) {
    const target = privateBySocket.get(`b${i}`)!.selectedWord!
    assert.equal(engine.submitGuess(`b${i}`, { round: 2, tick: 4, categoryId: target.id, confidence: 0.9 }).ok, true)
  }
  const r2End = engine.getRoomState(code)!
  assert.equal(r2End.phase, 'ROUND_RESULTS')
  assert.equal(r2End.players.filter(p => !p.eliminated).length, 12)
  for (let i = 13; i <= 16; i++) {
    const p = r2End.players.find(pl => pl.name === `B${i}`)!
    assert.equal(p.eliminated, true)
    assert.equal(p.eliminatedRound, 2)
  }

  // Round 3 (40s = 80 ticks): all 12 tie on tick 1 -> fair tie: NOBODY eliminated!
  clock.advanceBy(1_000)
  assert.equal(engine.getRoomState(code)!.totalTicks, 80)
  for (let i = 1; i <= 12; i++) {
    const offer = privateBySocket.get(`b${i}`)!.offers![0]
    engine.selectWord(`b${i}`, { round: 3, categoryId: offer.id })
  }
  for (let i = 1; i <= 12; i++) {
    const target = privateBySocket.get(`b${i}`)!.selectedWord!
    engine.submitGuess(`b${i}`, { round: 3, tick: 1, categoryId: target.id, confidence: 0.95 })
  }
  assert.equal(engine.getRoomState(code)!.players.filter(p => !p.eliminated).length, 12)

  // Round 4 (30s = 60 ticks): ZERO players solve -> timeout keeps all 12 alive!
  clock.advanceBy(1_000)
  assert.equal(engine.getRoomState(code)!.totalTicks, 60)
  for (let i = 1; i <= 12; i++) {
    const offer = privateBySocket.get(`b${i}`)!.offers![0]
    engine.selectWord(`b${i}`, { round: 4, categoryId: offer.id })
  }
  clock.advanceBy(30_000)
  assert.equal(engine.getRoomState(code)!.phase, 'ROUND_RESULTS')
  assert.equal(engine.getRoomState(code)!.players.filter(p => !p.eliminated).length, 12)

  // Round 5 (20s = 40 ticks): only B1 solves -> 11 eliminated -> straight to GAME_RESULTS crowning B1!
  clock.advanceBy(1_000)
  assert.equal(engine.getRoomState(code)!.totalTicks, 40)
  for (let i = 1; i <= 12; i++) {
    const offer = privateBySocket.get(`b${i}`)!.offers![0]
    engine.selectWord(`b${i}`, { round: 5, categoryId: offer.id })
  }
  const b1Target = privateBySocket.get('b1')!.selectedWord!
  assert.equal(engine.submitGuess('b1', { round: 5, tick: 1, categoryId: b1Target.id, confidence: 0.9 }).ok, true)
  clock.advanceBy(20_000)

  const finalState = engine.getRoomState(code)!
  assert.equal(finalState.phase, 'GAME_RESULTS')
  assert.equal(finalState.leaderboard.length, 24)
  assert.equal(finalState.leaderboard[0].name, 'B1')
  assert.equal(finalState.leaderboard[0].rank, 1)
  assert.equal(finalState.leaderboard[0].eliminated, false)
  // B2..B12 eliminated R5 tied at rank 2
  assert.equal(finalState.leaderboard[1].rank, 2)
  assert.equal(finalState.leaderboard[11].rank, 2)
  assert.equal(finalState.leaderboard[11].eliminatedRound, 5)
  // B13..B16 eliminated R2 tied at rank 13
  assert.equal(finalState.leaderboard[12].rank, 13)
  assert.equal(finalState.leaderboard[15].rank, 13)
  assert.equal(finalState.leaderboard[15].eliminatedRound, 2)
  // B17..B24 eliminated R1 tied at rank 17
  assert.equal(finalState.leaderboard[16].rank, 17)
  assert.equal(finalState.leaderboard[23].rank, 17)
  assert.equal(finalState.leaderboard[23].eliminatedRound, 1)

  engine.dispose()
  assert.equal(clock.pendingCount(), 0)
})

test('P1 mode battle_royale ends as soon as leavers leave at most one contender, in every live phase', () => {
  for (const phase of ['WORD_SELECTION', 'COUNTDOWN', 'DRAWING', 'ROUND_RESULTS'] as const) {
    const clock = new FakeClock(700_000)
    const privateBySocket = new Map<string, PrivatePlayerState>()
    const engine = new MultiplayerEngine({
      clock,
      rng: makeRng(99),
      tokenFactory: makeTokenFactory(),
      hooks: { onPlayerPrivate: (socketId, state) => privateBySocket.set(socketId, state) },
    })
    const created = engine.createRoom('a', 'Ari', {
      mode: 'battle_royale',
      wordSelectionMs: 5_000,
      countdownMs: 1_000,
      roundResultsMs: 1_000,
    })
    assert.ok(created.ok)
    const code = created.room.code
    for (const id of ['b', 'c']) assert.ok(engine.joinRoom(id, code, id).ok)
    for (const id of ['a', 'b', 'c']) engine.setModelReady(id, true)
    assert.ok(engine.startMatch('a').ok)

    if (phase !== 'WORD_SELECTION') clock.advanceBy(5_000)
    if (phase === 'DRAWING' || phase === 'ROUND_RESULTS') clock.advanceBy(1_000)
    if (phase === 'ROUND_RESULTS') clock.advanceBy(60_000)
    assert.equal(engine.getRoomState(code)!.phase, phase)

    engine.leaveRoom('b')
    assert.equal(engine.getRoomState(code)!.phase, phase, 'two contenders keep playing')
    engine.leaveRoom('c')

    const done = engine.getRoomState(code)!
    assert.equal(done.phase, 'GAME_RESULTS', `last leaver during ${phase} ends the match`)
    assert.deepEqual(done.leaderboard.filter(p => p.rank === 1).map(p => p.name), ['Ari'])
    engine.dispose()
    assert.equal(clock.pendingCount(), 0)
  }
})
