import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { createClient } from 'redis'
import { createApp } from '../apps/server/src/app.ts'
import { RoomStore, type RoomStoreSnapshot } from '../apps/web/src/networking/roomStore.ts'
import type { MatchSettings } from '../packages/shared/state.ts'

// CI provides REDIS_URL. Locally a throwaway redis-server is used if one is installed.
const hasRedis = Boolean(process.env.REDIS_URL) || spawnSync('redis-server', ['--version']).status === 0
const options = { skip: hasRedis ? false : 'needs REDIS_URL or redis-server', timeout: 60_000 }

let port = 6390

async function redisUrl(t: TestContext): Promise<string> {
  if (process.env.REDIS_URL) return process.env.REDIS_URL
  const url = `redis://127.0.0.1:${++port}`
  const redis = spawn('redis-server', ['--port', String(port), '--save', '', '--appendonly', 'no'])
  cleanup(t, async () => {
    redis.kill()
    await once(redis, 'exit')
  })
  for await (const line of redis.stdout) if (String(line).includes('Ready to accept')) break
  redis.stdout.resume()
  return url
}

const cleanups = new WeakMap<TestContext, (() => unknown)[]>()

/** Like `t.after`, but newest first: players leave before servers stop, and servers before Redis. */
function cleanup(t: TestContext, fn: () => unknown) {
  const known = cleanups.get(t)
  if (known) return void known.push(fn)
  const list = [fn]
  cleanups.set(t, list)
  t.after(async () => {
    for (const next of list.reverse()) await next()
  })
}

const prefix = () => `test:${randomUUID()}`

async function startServer(t: TestContext, url: string, sharedPrefix: string) {
  const server = createApp({ redis: { url, prefix: sharedPrefix }, engine: { disconnectGraceMs: 2_000 } })
  const address = await server.listen({ port: 0, host: '127.0.0.1' })
  let open = true
  const close = async () => {
    if (open) await server.close()
    open = false
  }
  cleanup(t, close)
  return { address, close }
}

function player(t: TestContext, url: string) {
  const store = new RoomStore({ url, storage: null, syncBurstCount: 1, socketOptions: { forceNew: true } })
  cleanup(t, () => store.dispose())
  return store
}

function until(store: RoomStore, what: string, check: (s: RoomStoreSnapshot) => unknown, ms = 10_000) {
  return new Promise<RoomStoreSnapshot>((resolve, reject) => {
    const timer = setTimeout(() => {
      stop()
      reject(new Error(`Timed out waiting until ${what}`))
    }, ms)
    const look = () => {
      if (!check(store.getSnapshot())) return
      clearTimeout(timer)
      stop()
      resolve(store.getSnapshot())
    }
    const stop = store.subscribe(look)
    look()
  })
}

const fast: Partial<MatchSettings> = {
  mode: 'classic',
  roundCount: 2,
  roundDurationSec: 15,
  countdownMs: 300,
  wordSelectionMs: 1_500,
  roundResultsMs: 400,
}

async function seat(stores: RoomStore[], settings = fast) {
  const created = await stores[0].createRoom('Host', settings)
  assert.ok(created.ok)
  for (const [i, store] of stores.entries()) {
    if (i) assert.ok((await store.joinRoom(created.room.code, `P${i}`)).ok)
    assert.ok((await store.setModelReady(true)).ok)
  }
  return created.room.code
}

async function solve(store: RoomStore, round: number) {
  const s = await until(store, `round ${round} is drawing`, x => x.room?.phase === 'DRAWING' && x.room.round === round)
  for (let tick = 1; tick <= 4; tick++) {
    const res = await store.submitGuess({ round, tick, categoryId: s.privateState!.selectedWord!.id, confidence: 0.99 })
    if (res.ok) return res
  }
  assert.fail('no guess was accepted')
}

test('players on two server instances share one match from lobby to rematch', options, async t => {
  const url = await redisUrl(t)
  const shared = prefix()
  const a = await startServer(t, url, shared)
  const b = await startServer(t, url, shared)
  const [host, guest] = [player(t, a.address), player(t, b.address)]
  const code = await seat([host, guest])
  await until(host, 'the host sees both players ready', s => s.room?.players.filter(p => p.modelReady).length === 2)

  // A different environment on the same database must not see the room.
  const other = player(t, (await startServer(t, url, prefix())).address)
  const stranger = await other.joinRoom(code, 'Stranger')
  assert.equal(!stranger.ok && stranger.code, 'ROOM_NOT_FOUND')

  assert.ok((await host.startMatch()).ok)
  for (const round of [1, 2]) {
    const offers = await Promise.all(
      [host, guest].map(s => until(s, `round ${round} offers`, x => x.privateState?.round === round && x.privateState.offers))
    )
    const ids = offers.flatMap(s => s.privateState!.offers!.map(o => o.id))
    assert.equal(new Set(ids).size, 6, 'offers stay private and distinct across instances')
    // Round 1 is chosen by hand, round 2 by the deadline that only a server timer can reach.
    if (round === 1) {
      await Promise.all([host, guest].map(s => s.selectWord(s.getSnapshot().privateState!.offers![0].id)))
    }
    await Promise.all([solve(host, round), solve(guest, round)])
  }
  const [x, y] = await Promise.all(
    [host, guest].map(s => until(s, 'the match is over', v => v.room?.phase === 'GAME_RESULTS'))
  )
  assert.deepEqual(x.room, y.room)
  assert.ok(x.room!.leaderboard.every(p => p.score > 0 && p.solvedCount === 2))

  assert.ok((await host.rematch()).ok)
  await until(guest, 'the rematch lobby opens', s => s.room?.phase === 'LOBBY')
  assert.ok((await guest.leaveRoom()).ok)
  await until(host, 'the guest is gone', s => s.room?.players.length === 1)
})

test('32 players acting at once across two instances lose no updates', options, async t => {
  const url = await redisUrl(t)
  const shared = prefix()
  const servers = [await startServer(t, url, shared), await startServer(t, url, shared)]
  const stores = Array.from({ length: 32 }, (_, i) => player(t, servers[i % 2].address))
  const created = await stores[0].createRoom('Host', fast)
  assert.ok(created.ok)
  const joins = await Promise.all(stores.slice(1).map((s, i) => s.joinRoom(created.room.code, `P${i + 1}`)))
  assert.ok(joins.every(r => r.ok))
  const ready = await Promise.all(stores.map(s => s.setModelReady(true)))
  assert.ok(ready.every(r => r.ok))
  for (const store of stores) {
    const s = await until(store, 'everyone is ready', x => x.room?.players.filter(p => p.modelReady).length === 32)
    assert.equal(new Set(s.room!.players.map(p => p.id)).size, 32)
  }
  const extra = await player(t, servers[1].address).joinRoom(created.room.code, 'Late')
  assert.equal(!extra.ok && extra.code, 'ROOM_FULL')
})

test('a match survives its instance going away, and the player resumes on another one', options, async t => {
  const url = await redisUrl(t)
  const shared = prefix()
  const a = await startServer(t, url, shared)
  const b = await startServer(t, url, shared)
  const host = player(t, a.address)
  const code = await seat([host, player(t, a.address)])
  assert.ok((await host.startMatch()).ok)
  const before = await until(host, 'offers arrive', s => s.privateState?.offers)
  const session = before.storedSession!

  await a.close()
  // Nobody is connected and no instance is watching the clock while word selection runs out.
  await new Promise(resolve => setTimeout(resolve, 1_600))

  const back = player(t, b.address)
  const resumed = await back.reconnect(session)
  assert.ok(resumed.ok)
  assert.equal(resumed.room.code, code)
  const s = await until(back, 'drawing starts late but starts', x => x.room?.phase === 'DRAWING')
  assert.ok(before.privateState!.offers!.some(o => o.id === s.privateState!.selectedWord!.id))
  assert.ok((await solve(back, 1)).matched)
})

test('players resume with fresh state when an instance may have missed updates', options, async t => {
  if (process.env.REDIS_URL && !process.env.CI) return t.skip('would disconnect other users of this Redis')
  const url = await redisUrl(t)
  const server = await startServer(t, url, prefix())
  const host = player(t, server.address)
  await seat([host])
  const admin = await createClient({ url }).connect()
  const { connection } = host.getSnapshot()
  assert.equal(connection, 'connected')
  // Cutting only the subscriber means missed announcements: the player must be made to resume.
  const dropped = until(host, 'the player is told to resume', s => s.connection === 'reconnecting')
  await admin.sendCommand(['CLIENT', 'KILL', 'TYPE', 'pubsub'])
  await dropped
  await until(host, 'the seat is back', s => s.connection === 'connected' && s.room?.players[0].connected)
  admin.destroy()
})
