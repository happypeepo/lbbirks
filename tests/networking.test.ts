import test from 'node:test'
import assert from 'node:assert/strict'
import type { Socket } from 'socket.io-client'
import { createApp } from '../apps/server/src/app.ts'
import { ClockSync } from '../apps/web/src/networking/clockSync.ts'
import { RoomStore, type RoomStoreSnapshot, type StorageLike } from '../apps/web/src/networking/roomStore.ts'
import { SyncedInferenceDriver, type DrawingGuess } from '../apps/web/src/networking/useDrawingInference.ts'
import { classicPoints } from '../packages/shared/scoring.ts'

class MemoryStorage implements StorageLike {
  private readonly map = new Map<string, string>()
  getItem(key: string): string | null {
    return this.map.get(key) ?? null
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value)
  }
  removeItem(key: string): void {
    this.map.delete(key)
  }
}

function waitForSnapshot(
  store: RoomStore,
  predicate: (snap: RoomStoreSnapshot) => boolean,
  timeoutMs = 4_000
): Promise<RoomStoreSnapshot> {
  const current = store.getSnapshot()
  if (predicate(current)) return Promise.resolve(current)
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      unsubscribe()
      reject(new Error('Timed out waiting for RoomStore snapshot condition'))
    }, timeoutMs)
    const unsubscribe = store.subscribe(() => {
      const next = store.getSnapshot()
      if (predicate(next)) {
        clearTimeout(timer)
        unsubscribe()
        resolve(next)
      }
    })
  })
}

test('ClockSync filters RTT spikes, computes offset, logical tick, and remaining time', async () => {
  let localNow = 10_000
  const serverDelta = 2_500 // server is 2500ms ahead of client

  const sync = new ClockSync({ now: () => localNow, maxSamples: 6 })
  assert.equal(sync.getSnapshot().synced, false)
  assert.equal(sync.serverNow(), 10_000)

  // Simulate 5 samples with one big latency spike (400ms RTT + asymmetric skew)
  const rtts = [20, 400, 16, 24, 18]
  let idx = 0
  await sync.syncBurst(
    async clientSentAt => {
      const rtt = rtts[idx++]
      const skew = rtt === 400 ? 150 : 0 // asymmetric delay during spike
      localNow += rtt
      const serverTime = clientSentAt + rtt / 2 + serverDelta + skew
      return { ok: true, serverTime, clientSentAt }
    },
    rtts.length,
    0
  )

  const snap = sync.getSnapshot()
  assert.equal(snap.synced, true)
  assert.equal(snap.sampleCount, 5)
  assert.equal(snap.rttMs, 16)
  // Lowest-RTT subset (16, 18, 20) ignores the 400ms outlier -> exact 2500ms offset!
  assert.equal(snap.offsetMs, serverDelta)
  assert.equal(sync.serverNow(), localNow + serverDelta)

  // Logical tick math using synchronized serverNow()
  const roundStartAt = sync.serverNow() + 1_000
  assert.equal(sync.logicalTick(roundStartAt, 120), 0) // before start
  assert.equal(sync.remainingMs(roundStartAt), 1_000)

  localNow += 1_000 // exact round start
  assert.equal(sync.logicalTick(roundStartAt, 120), 1)

  localNow += 29_500 // 59 ticks elapsed -> tick 60
  assert.equal(sync.logicalTick(roundStartAt, 120), 60)

  localNow += 40_000 // past end -> clamped to totalTicks
  assert.equal(sync.logicalTick(roundStartAt, 120), 120)
  assert.equal(sync.remainingMs(roundStartAt), 0)

  sync.reset()
  assert.equal(sync.getSnapshot().synced, false)

  // Negative RTT (backward clock jump) must be rejected; 0ms RTT must be accepted
  const negSnap = sync.recordSample(20_000, 25_000, 19_950)
  assert.equal(negSnap.synced, false)
  assert.equal(negSnap.sampleCount, 0)

  const zeroSnap = sync.recordSample(20_000, 21_200, 20_000)
  assert.equal(zeroSnap.synced, true)
  assert.equal(zeroSnap.rttMs, 0)
  assert.equal(zeroSnap.offsetMs, 1_200)

  // Non-integer / invalid totalTicks returns 0
  assert.equal(sync.logicalTick(20_000, 12.5), 0)
  assert.equal(sync.logicalTick(20_000, Number.NaN), 0)
})

test('RoomStore integrates end-to-end with Fastify/Socket.IO server including reconnect and rematch', { timeout: 10_000 }, async t => {
  const server = createApp({
    engine: {
      disconnectGraceMs: 5_000,
      emptyRoomTtlMs: 5_000,
    },
  })
  const url = await server.listen({ port: 0, host: '127.0.0.1' })

  const stores: RoomStore[] = []
  const makeStore = (storage: StorageLike) => {
    const store = new RoomStore({
      url,
      storage,
      syncIntervalMs: 0,
      syncBurstCount: 2,
      syncBurstSpacingMs: 5,
      socketOptions: { transports: ['websocket'] },
    })
    stores.push(store)
    return store
  }

  t.after(async () => {
    stores.forEach(s => s.dispose())
    await server.close()
  })

  const storage1 = new MemoryStorage()
  const storage2 = new MemoryStorage()
  const hostStore = makeStore(storage1)
  const guestStore = makeStore(storage2)

  // Verify snapshot referential stability for useSyncExternalStore
  const initialSnap = hostStore.getSnapshot()
  assert.equal(hostStore.getSnapshot(), initialSnap)

  // Host creates room
  const created = await hostStore.createRoom('Ari', {
    roundCount: 1,
    roundDurationSec: 15,
    wordSelectionMs: 5_000,
    countdownMs: 80,
    roundResultsMs: 80,
  })
  assert.equal(created.ok, true)
  if (!created.ok) return
  const code = created.room.code
  assert.deepEqual(hostStore.getStoredSession(), {
    code,
    playerId: created.playerId,
    reconnectToken: created.reconnectToken,
  })

  // Wait for initial clock sync burst to finish
  const syncedSnap = await waitForSnapshot(hostStore, s => s.clock.synced)
  assert.equal(syncedSnap.clock.synced, true)
  assert.ok(syncedSnap.clock.rttMs !== null && syncedSnap.clock.rttMs >= 0)

  // Guest joins room
  const joined = await guestStore.joinRoom(code, 'Sam')
  assert.equal(joined.ok, true)
  if (!joined.ok) return

  // Both mark DoodleNet ready
  assert.equal((await hostStore.setModelReady(true)).ok, true)
  assert.equal((await guestStore.setModelReady(true)).ok, true)

  // Host starts match -> both receive private offers
  const startRes = await hostStore.startMatch()
  assert.equal(startRes.ok, true)

  const [hostSel, guestSel] = await Promise.all([
    waitForSnapshot(hostStore, s => s.room?.phase === 'WORD_SELECTION' && Boolean(s.privateState?.offers)),
    waitForSnapshot(guestStore, s => s.room?.phase === 'WORD_SELECTION' && Boolean(s.privateState?.offers)),
  ])
  const hostWord = hostSel.privateState!.offers![0]
  const guestWord = guestSel.privateState!.offers![1]
  assert.notEqual(hostWord.id, guestWord.id)

  // Both pick words -> DRAWING
  assert.equal((await hostStore.selectWord(hostWord.id)).ok, true)
  assert.equal((await guestStore.selectWord(guestWord.id)).ok, true)

  await Promise.all([
    waitForSnapshot(hostStore, s => s.room?.phase === 'DRAWING'),
    waitForSnapshot(guestStore, s => s.room?.phase === 'DRAWING'),
  ])
  // The phase event can precede the client's estimated round start by a few milliseconds.
  await t.waitFor(() => hostStore.getLogicalTick() >= 1, { interval: 5, timeout: 500 })
  assert.ok(hostStore.getLogicalTick() >= 1)

  // Simulate guest tab reload: dispose old guestStore and create a fresh RoomStore sharing storage2
  guestStore.dispose()
  const reloadedGuest = makeStore(storage2)
  const reconnRes = await reloadedGuest.reconnect()
  assert.equal(reconnRes.ok, true)
  const restored = await waitForSnapshot(
    reloadedGuest,
    s => s.room?.phase === 'DRAWING' && s.privateState?.selectedWord?.id === guestWord.id
  )
  assert.equal(restored.privateState?.selectedWord?.id, guestWord.id)

  // Both submit qualifying guesses at tick 1 -> GAME_RESULTS
  const expectedPts = classicPoints(1, 30)
  const [g1, g2] = await Promise.all([
    hostStore.submitGuess({ round: 1, tick: 1, categoryId: hostWord.id, confidence: 0.92 }),
    reloadedGuest.submitGuess({ round: 1, tick: 1, categoryId: guestWord.id, confidence: 0.88 }),
  ])
  assert.equal(g1.ok && g1.matched && g1.points === expectedPts, true)
  assert.equal(g2.ok && g2.matched && g2.points === expectedPts, true)

  const gameOver = await waitForSnapshot(hostStore, s => s.room?.phase === 'GAME_RESULTS')
  assert.equal(gameOver.room?.leaderboard.length, 2)
  assert.equal(gameOver.room?.leaderboard[0].rank, 1)
  assert.equal(gameOver.room?.leaderboard[1].rank, 1)

  // Host triggers rematch -> returns to LOBBY
  const rematchRes = await hostStore.rematch()
  assert.equal(rematchRes.ok, true)
  await waitForSnapshot(reloadedGuest, s => s.room?.phase === 'LOBBY')

  // Guest leaves cleanly -> session storage cleared
  const leaveRes = await reloadedGuest.leaveRoom()
  assert.equal(leaveRes.ok, true)
  assert.equal(reloadedGuest.getStoredSession(), null)
})

test('SyncedInferenceDriver syncs to server ticks, re-evaluates threshold drop on cached scores, discards stale clear, and resets rounds', async () => {
  const width = 64
  const height = 64
  const blankPixels = new Uint8ClampedArray(width * height * 4)
  const drawnPixels = new Uint8ClampedArray(width * height * 4)
  for (let y = 16; y < 48; y++) {
    for (let x = 16; x < 48; x++) {
      const idx = (y * width + x) * 4
      drawnPixels[idx + 3] = 255
    }
  }

  let currentTick = 0
  let totalTicks = 120
  let activeRaster: { data: Uint8ClampedArray; width: number; height: number } | null = {
    data: blankPixels,
    width,
    height,
  }
  let classifyCalls = 0
  let pendingResolve: (() => void) | null = null
  const nextScores = new Float32Array(345)
  nextScores[6] = 0.45 // 'sun': below 70% before tick 60, qualifies at >= 35% at tick 60!

  const emitted: DrawingGuess[] = []
  const driver = new SyncedInferenceDriver({
    getSnapshot: () => activeRaster,
    getLogicalTick: () => currentTick,
    getTotalTicks: () => totalTicks,
    yieldToMain: async () => {},
    classify: async () => {
      classifyCalls++
      if (pendingResolve) {
        await new Promise<void>(resolve => {
          const prev = pendingResolve!
          pendingResolve = () => {
            prev()
            resolve()
          }
        })
      }
      return {
        scores: new Float32Array(nextScores),
        latencyMs: 2.1,
        tensorCount: 16,
        top5: [{ id: 6, label: 'sun', confidence: nextScores[6] }],
      }
    },
    onQualifyingGuess: g => emitted.push(g),
  })

  // Tick 0 (before roundStartAt) does nothing
  await driver.pollTick()
  assert.equal(classifyCalls, 0)

  // Blank canvas at tick 1 never runs model
  currentTick = 1
  await driver.pollTick()
  assert.equal(classifyCalls, 0)
  assert.equal(driver.getState().isBlank, true)

  // Polling same tick again is a no-op
  activeRaster = { data: drawnPixels, width, height }
  await driver.pollTick()
  assert.equal(classifyCalls, 0)

  // Tick 2 runs model once; 0.45 < 0.70 so no qualifying guess yet, but live AI chat logs 'thinking'
  currentTick = 2
  await driver.pollTick()
  assert.equal(classifyCalls, 1)
  assert.equal(emitted.length, 0)
  assert.equal(driver.getState().threshold, 0.70)
  assert.equal(driver.getState().chatLog.length, 1)
  assert.equal(driver.getState().chatLog[0].kind, 'thinking')
  assert.equal(driver.getState().chatLog[0].label, 'sun')

  // Tick 60 (halfway threshold drops to 35%): unchanged canvas skips model re-run AND immediately qualifies + logs 'guess'!
  currentTick = 60
  await driver.pollTick()
  assert.equal(classifyCalls, 1)
  assert.equal(emitted.length, 1)
  assert.equal(emitted[0].id, 6)
  assert.equal(emitted[0].tick, 60)
  assert.equal(driver.getState().displayedGuess?.label, 'sun')
  assert.equal(driver.getState().chatLog.length, 2)
  assert.equal(driver.getState().chatLog[1].kind, 'guess')

  // Tick 61 with same unchanged fingerprint suppresses duplicate displayedGuess & network submit, while chat keeps pulsing every 500ms!
  const prevDisplayed = driver.getState().displayedGuess
  currentTick = 61
  await driver.pollTick()
  assert.equal(classifyCalls, 1)
  assert.equal(driver.getState().displayedGuess, prevDisplayed)
  assert.equal(emitted.length, 1)
  assert.equal(driver.getState().chatLog.length, 3)

  // appendChatEntry records matched bubbles and clearCanvasCache records a system message
  driver.appendChatEntry('Matched "sun"! +300 pts', 'matched', { tick: 61, label: 'sun', confidence: 0.45 })
  assert.equal(driver.getState().chatLog.at(-1)?.kind, 'matched')

  // New ink (changed fingerprint) triggers a fresh classification and submission
  const drawnPixels2 = new Uint8ClampedArray(drawnPixels)
  for (let y = 4; y < 12; y++) {
    for (let x = 4; x < 12; x++) {
      drawnPixels2[(y * width + x) * 4 + 3] = 255
    }
  }
  activeRaster = { data: drawnPixels2, width, height }
  currentTick = 62
  await driver.pollTick()
  assert.equal(classifyCalls, 2)
  assert.equal(emitted.length, 2)

  // dispose() during yieldToMain aborts before classify() runs
  let releaseYield!: () => void
  let disposedClassifyCalls = 0
  const driver3 = new SyncedInferenceDriver({
    getSnapshot: () => ({ data: drawnPixels, width, height }),
    getLogicalTick: () => 1,
    getTotalTicks: () => 120,
    yieldToMain: () => new Promise<void>(resolve => { releaseYield = resolve }),
    classify: async () => {
      disposedClassifyCalls++
      return { scores: new Float32Array(345), latencyMs: 1, tensorCount: 16, top5: [] }
    },
    onQualifyingGuess: g => emitted.push(g),
  })
  const yieldPending = driver3.pollTick()
  driver3.dispose()
  releaseYield()
  await yieldPending
  assert.equal(disposedClassifyCalls, 0)

  // Clear mid-flight discards stale result and logs system message
  driver.clearCanvasCache()
  assert.equal(driver.getState().displayedGuess, null)
  assert.equal(driver.getState().chatLog.at(-1)?.kind, 'system')
  let releaseInFlight!: () => void
  const blocker = new Promise<void>(resolve => {
    releaseInFlight = resolve
  })

  const driver2 = new SyncedInferenceDriver({
    getSnapshot: () => ({ data: drawnPixels, width, height }),
    getLogicalTick: () => 62,
    getTotalTicks: () => 120,
    yieldToMain: async () => {},
    classify: async () => {
      await blocker
      const s = new Float32Array(345)
      s[6] = 0.9
      return { scores: s, latencyMs: 1.5, tensorCount: 16, top5: [{ id: 6, label: 'sun', confidence: 0.9 }] }
    },
    onQualifyingGuess: g => emitted.push(g),
  })
  const countBefore = emitted.length
  const inflight = driver2.pollTick()
  driver2.clearCanvasCache()
  releaseInFlight()
  await inflight
  assert.equal(emitted.length, countBefore)

  // resetRound allows tick 1 again for next round with custom totalTicks and clears chatLog
  totalTicks = 30
  driver.resetRound(totalTicks)
  assert.equal(driver.getState().chatLog.length, 0)
  currentTick = 1
  nextScores[6] = 0.85
  await driver.pollTick()
  assert.equal(classifyCalls, 3)
  assert.equal(driver.getState().currentTick, 1)
  assert.equal(emitted[emitted.length - 1].tick, 1)
})

test('RoomStore guards against stale reconnect races, caches storedSession, and aborts pending timers on dispose', { timeout: 6_000 }, async t => {
  const server = createApp({ corsOrigin: 'https://example.com' })
  const url = await server.listen({ port: 0, host: '127.0.0.1' })
  const stores: RoomStore[] = []

  t.after(async () => {
    stores.forEach(s => s.dispose())
    await server.close()
  })

  // Stale failed reconnect raced against createRoom must NOT wipe the newly created room
  const storage = new MemoryStorage()
  storage.setItem(
    'lbbirks.session.v1',
    JSON.stringify({ code: 'OLD999', playerId: 'p99', reconnectToken: 'stale' })
  )
  const store = new RoomStore({
    url,
    storage,
    syncIntervalMs: 0,
    syncBurstCount: 1,
    socketOptions: { transports: ['websocket'] },
  })
  stores.push(store)

  // storedSession reference is stable across consecutive getSnapshot() reads
  const s1 = store.getSnapshot().storedSession
  const s2 = store.getSnapshot().storedSession
  assert.equal(s1, s2)
  assert.equal(s1?.code, 'OLD999')

  await store.connect()
  const staleReconnectPromise = store.reconnect({ code: 'OLD999', playerId: 'p99', reconnectToken: 'stale' })
  const createdPromise = store.createRoom('FreshHost')
  const [staleRes, createdRes] = await Promise.all([staleReconnectPromise, createdPromise])
  assert.equal(staleRes.ok, false)
  assert.equal(createdRes.ok, true)
  if (createdRes.ok) {
    assert.equal(store.getSnapshot().room?.code, createdRes.room.code)
    assert.equal(store.getSnapshot().storedSession?.code, createdRes.room.code)
  }

  // dispose() while connect() is pending must settle immediately without leaking 5s timeout
  const badStore = new RoomStore({
    url: 'http://127.0.0.1:1',
    storage: null,
    ackTimeoutMs: 60_000,
    syncIntervalMs: 0,
    socketOptions: { transports: ['websocket'], reconnection: false },
  })
  stores.push(badStore)
  const pendingConnect = badStore.connect()
  badStore.dispose()
  await assert.rejects(pendingConnect, /disposed|ECONNREFUSED|xhr poll error|websocket error/i)
})

test('RoomStore supports Time Attack word:skip and rapid multi-word solve over real Socket.IO', { timeout: 10_000 }, async t => {
  const server = createApp({
    engine: {
      disconnectGraceMs: 5_000,
      emptyRoomTtlMs: 5_000,
      skipCooldownMs: 100,
    },
  })
  const url = await server.listen({ port: 0, host: '127.0.0.1' })
  const stores: RoomStore[] = []
  const makeStore = () => {
    const store = new RoomStore({
      url,
      storage: null,
      syncIntervalMs: 0,
      syncBurstCount: 1,
      socketOptions: { transports: ['websocket'] },
    })
    stores.push(store)
    return store
  }

  t.after(async () => {
    stores.forEach(s => s.dispose())
    await server.close()
  })

  const s1 = makeStore()
  const s2 = makeStore()
  const created = await s1.createRoom('Ari', {
    mode: 'time_attack',
    roundDurationSec: 15,
    countdownMs: 40,
  })
  assert.equal(created.ok, true)
  if (!created.ok) return
  assert.equal((await s2.joinRoom(created.room.code, 'Sam')).ok, true)
  assert.equal((await s1.setModelReady(true)).ok, true)
  assert.equal((await s2.setModelReady(true)).ok, true)
  assert.equal((await s1.startMatch()).ok, true)

  const [draw1] = await Promise.all([
    waitForSnapshot(s1, s => s.room?.phase === 'DRAWING' && Boolean(s.privateState?.selectedWord)),
    waitForSnapshot(s2, s => s.room?.phase === 'DRAWING' && Boolean(s.privateState?.selectedWord)),
  ])
  const word1 = draw1.privateState!.selectedWord!

  // Solve word 1 -> immediately receives nextWord + score 100
  const solve = await s1.submitGuess({ round: 1, tick: 1, categoryId: word1.id, confidence: 0.95 })
  assert.equal(solve.ok && solve.matched && solve.points === 100 && Boolean(solve.nextWord), true)
  if (!solve.ok || !solve.nextWord) return
  assert.notEqual(solve.nextWord.id, word1.id)
  assert.equal(s1.getSnapshot().privateState?.selectedWord?.id, solve.nextWord.id)

  // Skip word -> receives another distinct word
  const skipped = await s1.skipWord(1)
  assert.equal(skipped.ok, true)
  if (skipped.ok) {
    assert.notEqual(skipped.nextWord.id, solve.nextWord.id)
    assert.equal(s1.getSnapshot().privateState?.selectedWord?.id, skipped.nextWord.id)
  }
})

test('SyncedInferenceDriver resubmits an unchanged drawing only after its guess was rejected', async () => {
  const data = new Uint8ClampedArray(64 * 64 * 4)
  for (let i = 16 * 64; i < 48 * 64; i++) data[i * 4 + 3] = i % 64 > 16 && i % 64 < 48 ? 255 : 0
  const scores = new Float32Array(345)
  scores[6] = 0.9
  let tick = 1
  let classifyCalls = 0
  const submitted: number[] = []
  const driver = new SyncedInferenceDriver({
    getSnapshot: () => ({ data, width: 64, height: 64 }),
    getLogicalTick: () => tick,
    getTotalTicks: () => 120,
    yieldToMain: async () => {},
    classify: async () => {
      classifyCalls++
      return { scores, latencyMs: 1, tensorCount: 0, top5: [] }
    },
    onQualifyingGuess: guess => submitted.push(guess.tick),
  })

  await driver.pollTick()
  tick = 2
  await driver.pollTick()
  assert.deepEqual(submitted, [1], 'an accepted guess is not repeated')

  driver.allowResubmit()
  tick = 3
  await driver.pollTick()
  tick = 4
  await driver.pollTick()
  assert.deepEqual(submitted, [1, 3], 'a rejected guess is retried once with a fresh tick')
  assert.equal(classifyCalls, 1, 'retry reuses cached scores')
})

test('RoomStore is not connected until its seat is back, and ignores room updates that arrive late', { timeout: 6_000 }, async t => {
  const server = createApp()
  const url = await server.listen({ port: 0, host: '127.0.0.1' })
  const store = new RoomStore({ url, storage: null, syncIntervalMs: 0, syncBurstCount: 1 })
  t.after(async () => {
    store.dispose()
    await server.close()
  })
  assert.ok((await store.createRoom('Ari')).ok)

  const seatedWhenConnected: boolean[] = []
  let dropped = false
  store.subscribe(() => {
    const { connection, room } = store.getSnapshot()
    if (connection === 'reconnecting') dropped = true
    if (dropped && connection === 'connected') seatedWhenConnected.push(room!.players[0].connected)
  })
  const { socket } = store as unknown as { socket: Socket }
  socket.io.engine.close()
  await waitForSnapshot(store, s => dropped && s.connection === 'connected')
  // The server refuses this until the seat is back, which used to leave players on "Loading AI" forever.
  assert.ok((await store.setModelReady(true)).ok)
  assert.equal(seatedWhenConnected[0], true)

  const room = { ...store.getSnapshot().room!, rev: 5 }
  const deliver = (next: typeof room) => socket.listeners('room:state').forEach(fn => fn(next))
  deliver(room)
  deliver({ ...room, rev: 4, phase: 'DRAWING' })
  assert.equal(store.getSnapshot().room!.phase, 'LOBBY')
})
