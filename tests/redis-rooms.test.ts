import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { createClient } from 'redis'
import { createApp } from '../apps/server/src/app.ts'
import { RoomStore, type RoomStoreSnapshot } from '../apps/web/src/networking/roomStore.ts'
import type { MatchSettings } from '../packages/shared/state.ts'
import type { SharedStroke } from '../packages/shared/strokes.ts'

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

/** A round in which the last player is done and the others still draw. */
async function watchableRound(stores: RoomStore[]) {
  const code = await seat(stores, { ...fast, roundDurationSec: 60 })
  assert.ok((await stores[0].startMatch()).ok)
  await Promise.all(stores.map(s => until(s, 'drawing starts', x => x.room?.phase === 'DRAWING')))
  await solve(stores.at(-1)!, 1)
  return code
}

const stroke = { tool: 'pen', width: 10, color: '#111827', points: [50, 100, 200, 100] } as const

test('live strokes cross server instances only while someone over there watches', options, async t => {
  const url = await redisUrl(t)
  const shared = prefix()
  const a = await startServer(t, url, shared)
  const b = await startServer(t, url, shared)
  const [drawer, neighbour, watcher] = [player(t, a.address), player(t, a.address), player(t, b.address)]
  const spy = await createClient({ url }).connect()
  cleanup(t, () => spy.destroy())
  const live: string[] = []
  const listener = await spy.duplicate().connect()
  cleanup(t, () => listener.destroy())
  await listener.subscribe(`${shared}:live`, message => void live.push(message))

  const code = await watchableRound([drawer, neighbour, watcher])
  const playerId = drawer.getSnapshot().playerId!
  const draw = async (y: number) => {
    // Longer than the server's limit between two batches.
    await new Promise(resolve => setTimeout(resolve, 300))
    return drawer.shareDrawing({ round: 1, strokes: [{ ...stroke, points: [50, y, 200, y] }] })
  }
  const sees = (store: RoomStore, y: number) =>
    until(store, `line ${y} arrives`, s => s.liveDrawing?.strokes[0]?.points[1] === y)

  assert.equal((await draw(1)).ok, false, 'nobody watches')
  assert.ok((await watcher.watchPlayer({ round: 1, playerId })).ok)
  await until(drawer, 'the drawer hears about it', s => s.watched)
  assert.ok((await draw(2)).ok)
  assert.deepEqual((await sees(watcher, 2)).liveDrawing, { round: 1, playerId, strokes: [{ ...stroke, points: [50, 2, 200, 2] }] })
  assert.equal(live.length, 1)
  assert.deepEqual(
    (await spy.keys(`${shared}:*`)).filter(key => !key.includes(':alive:')),
    [`${shared}:room:${code}`],
    'no drawing is stored'
  )
  assert.ok(!(await spy.hGet(`${shared}:room:${code}`, 'room'))!.includes('#111827'), 'nor saved with the room')

  // A watcher on the drawer's own instance costs no message.
  await solve(neighbour, 1)
  assert.ok((await neighbour.watchPlayer({ round: 1, playerId })).ok)
  watcher.dispose()
  await until(drawer, 'the far watcher is gone', s => s.room?.players.filter(p => p.connected).length === 2)
  assert.ok((await draw(3)).ok)
  await sees(neighbour, 3)
  assert.equal(live.length, 1)

  // The drawer stays watched when they come back on another instance.
  const session = drawer.getSnapshot().storedSession!
  const back = player(t, b.address)
  assert.ok((await back.reconnect(session)).ok)
  await until(back, 'the drawer is told again', s => s.watched)
  assert.ok((await back.shareDrawing({ round: 1, strokes: [{ ...stroke, points: [4, 4] }] })).ok)
  await sees(neighbour, 4)
  assert.equal(live.length, 2)
})

test('a drawer stops sharing when the server instance of their only watcher crashes', options, async t => {
  const url = await redisUrl(t)
  const shared = prefix()
  const a = await startServer(t, url, shared)
  const app = JSON.stringify(new URL('../apps/server/src/app.ts', import.meta.url).href)
  const redis = JSON.stringify({ url, prefix: shared })
  const script = `const { createApp } = await import(${app})
    console.log(await createApp({ redis: ${redis} }).listen({ port: 0, host: '127.0.0.1' }))`
  const b = spawn(process.execPath, ['--input-type=module', '-e', script])
  cleanup(t, () => b.kill('SIGKILL'))
  const [address] = await once(b.stdout, 'data')

  const [drawer, watcher] = [player(t, a.address), player(t, String(address).trim())]
  const code = await watchableRound([drawer, watcher])
  assert.ok((await watcher.watchPlayer({ round: 1, playerId: drawer.getSnapshot().playerId! })).ok)
  await until(drawer, 'the drawer hears about it', s => s.watched)

  b.kill('SIGKILL')
  await once(b, 'exit')
  // Its sign of life would take 45 seconds to run out.
  const admin = await createClient({ url }).connect()
  cleanup(t, () => admin.destroy())
  const room = JSON.parse((await admin.hGet(`${shared}:room:${code}`, 'room'))!)
  await admin.del(`${shared}:alive:${room.players[1].socketId.split('/')[0]}`)
  await until(drawer, 'the drawer is told to stop', s => s.watched === null && s.room?.phase === 'DRAWING', 25_000)
})

test('the results gallery spans instances, survives a reconnect and leaves with the room', options, async t => {
  const url = await redisUrl(t)
  const shared = prefix()
  const a = await startServer(t, url, shared)
  const b = await startServer(t, url, shared)
  const [host, guest] = [player(t, a.address), player(t, b.address)]
  const code = await seat([host, guest], { ...fast, roundCount: 1 })
  const redis = await createClient({ url }).connect()
  cleanup(t, () => redis.destroy())
  const key = `${shared}:drawings:${code}`
  const ink = (x: number): SharedStroke[] => [{ tool: 'pen', width: 10, color: '#111827', points: [x, 20, 90, 20] }]
  const word = (s: RoomStore) => s.getSnapshot().privateState!.selectedWord!.id
  const shown = (s: RoomStoreSnapshot) => s.drawings.map(d => [d.playerId, d.strokes[0].points[0]]).sort()

  assert.ok((await host.startMatch()).ok)
  await solve(host, 1)
  assert.ok((await host.submitDrawing(1, word(host), ink(10))).ok)
  const early = await guest.loadDrawings()
  assert.equal(!early.ok && early.code, 'INVALID_PHASE')
  assert.deepEqual(guest.getSnapshot().drawings, [])

  // Ending the round by hand: the guest solves, then sends a drawing after the host already looked.
  await solve(guest, 1)
  await until(host, 'the round is over', s => s.room?.phase === 'ROUND_RESULTS')
  assert.ok((await host.loadDrawings()).ok)
  assert.deepEqual(shown(host.getSnapshot()), [['p1', 10]])
  const stolen = await guest.submitDrawing(1, word(host), ink(50))
  assert.equal(!stolen.ok && stolen.code, 'INVALID_CHOICE')
  assert.ok((await guest.submitDrawing(1, word(guest), ink(50))).ok)
  const both = [['p1', 10], ['p2', 50]]
  assert.deepEqual(shown(await until(host, 'the late drawing arrives', s => s.drawings.length === 2)), both)

  await until(host, 'the match still ends on time', s => s.room?.phase === 'GAME_RESULTS')
  const back = player(t, a.address)
  assert.ok((await back.reconnect(guest.getSnapshot().storedSession!)).ok)
  assert.ok((await back.loadDrawings()).ok)
  assert.deepEqual(shown(back.getSnapshot()), both)

  const ttl = await redis.pTTL(key)
  assert.ok(ttl > 0 && ttl <= 2 * 60 * 60_000)
  assert.deepEqual((await redis.hKeys(key)).length, 3, 'one field per drawing and the round')

  // A new match replaces the last one's drawings instead of adding to them.
  assert.ok((await host.rematch()).ok)
  assert.ok((await host.startMatch()).ok)
  await solve(host, 1)
  assert.ok((await host.submitDrawing(1, word(host), ink(30))).ok)
  assert.equal((await redis.hKeys(key)).length, 2)
  await solve(back, 1)
  await until(host, 'the rematch round is over', s => s.room?.phase === 'ROUND_RESULTS')
  assert.ok((await host.loadDrawings()).ok)
  assert.deepEqual(shown(host.getSnapshot()), [['p1', 30]])

  assert.ok((await host.leaveRoom()).ok)
  assert.ok((await back.leaveRoom()).ok)
  assert.equal(await redis.exists([key, `${shared}:room:${code}`]), 0)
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

test('a Skribbl match runs across two instances, and ends with the drawings of every turn', options, async t => {
  const line = { ...stroke, points: [...stroke.points] }
  const url = await redisUrl(t)
  const shared = prefix()
  const stores = [
    player(t, (await startServer(t, url, shared)).address),
    player(t, (await startServer(t, url, shared)).address),
  ]
  const created = await stores[0].createRoom('Host', { ...fast, mode: 'skribbl' })
  assert.ok(created.ok)
  assert.ok((await stores[1].joinRoom(created.room.code, 'Guest')).ok)

  const playTurn = async (round: number, turn: number, hand: boolean) => {
    const [drawer, guesser] = turn === 1 ? stores : [...stores].reverse()
    const s = await until(drawer, `round ${round} turn ${turn} is drawing`, x =>
      x.room?.phase === 'DRAWING' && x.room.round === round && x.room.skribbl?.turn === turn && x.watched)
    const word = s.privateState!.selectedWord!
    assert.ok((await drawer.shareDrawing({ round, strokes: [line] })).ok)
    const seen = await until(guesser, 'the drawing arrives', x => x.liveDrawing?.strokes.length)
    assert.equal(seen.liveDrawing!.playerId, s.playerId)
    assert.equal(seen.privateState?.selectedWord, undefined)
    const guess = await guesser.sendChat(word.label)
    assert.equal(guess.ok && guess.outcome, 'correct')
    await until(drawer, 'the guess shows up', x => x.chatMessages.some(m => m.kind === 'correct' && m.round === round && m.turn === turn))
    if (hand) assert.ok((await drawer.submitDrawing(round, word.id, [line])).ok)
    return word.id
  }
  const final = async () => {
    await until(stores[1], 'the match is over', x => x.room?.phase === 'GAME_RESULTS')
    const res = await stores[1].loadDrawings()
    assert.ok(res.ok)
    return res.drawings.map(d => d.categoryId)
  }

  assert.ok((await stores[0].startMatch()).ok)
  const words = []
  for (const round of [1, 2]) for (const turn of [1, 2]) words.push(await playTurn(round, turn, true))
  assert.deepEqual(await final(), words)
  assert.deepEqual(stores[1].getSnapshot().drawings.map(d => d.categoryId), words)

  assert.ok((await stores[0].rematch()).ok)
  await until(stores[1], 'the lobby opens', x => x.room?.phase === 'LOBBY' && !x.chatMessages.length)
  assert.ok((await stores[0].startMatch()).ok)
  for (const round of [1, 2]) for (const turn of [1, 2]) await playTurn(round, turn, false)
  assert.deepEqual(await final(), [], 'the last match is not shown again')
})
