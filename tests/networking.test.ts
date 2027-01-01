import test from 'node:test'
import assert from 'node:assert/strict'
import { createApp } from '../apps/server/src/app.ts'
import { ClockSync } from '../apps/web/src/networking/clockSync.ts'
import { RoomStore, type RoomStoreSnapshot, type StorageLike } from '../apps/web/src/networking/roomStore.ts'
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
