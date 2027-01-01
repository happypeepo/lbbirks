import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createApp } from '../apps/server/src/app.ts'
import { MultiplayerEngine, type Audience } from '../apps/server/src/engine.ts'
import { RoomStore, type RoomStoreSnapshot } from '../apps/web/src/networking/roomStore.ts'
import { validateDrawingShare, validateDrawingWatch, type AckResult } from '../packages/shared/protocol.ts'
import type { GameMode } from '../packages/shared/state.ts'
import { MAX_STROKES, type SharedStroke } from '../packages/shared/strokes.ts'

const line = (y = 100): SharedStroke => ({ tool: 'pen', width: 10, color: '#111827', points: [50, y, 200, y] })
const codeOf = (res: AckResult<object>) => (res.ok ? 'ok' : res.code)

/** Players p1, p2… sit on sockets s1, s2… in round 1, which has just started. */
function startRound(count: number, mode: GameMode = 'classic') {
  let now = 1_000_000
  let timers: { at: number; fn: () => void }[] = []
  const heard: [string, Audience][] = []
  const words = new Map<string, number>()
  const engine = new MultiplayerEngine({
    clock: {
      now: () => now,
      setTimeout: (fn, ms) => {
        const timer = { at: now + ms, fn }
        timers.push(timer)
        return timer
      },
      clearTimeout: handle => void (timers = timers.filter(t => t !== handle)),
    },
    hooks: {
      onAudience: (socketId, audience) => heard.push([socketId, audience]),
      onPlayerPrivate: (socketId, s) => s.selectedWord && words.set(socketId, s.selectedWord.id),
    },
  })
  const advance = (ms: number) => {
    const end = now + ms
    for (;;) {
      const next = timers.filter(t => t.at <= end).sort((a, b) => a.at - b.at)[0]
      if (!next) break
      timers = timers.filter(t => t !== next)
      now = next.at
      next.fn()
    }
    now = end
  }
  const created = engine.createRoom('s1', 'P1', { mode, countdownMs: 0, wordSelectionMs: 1_000, roundDurationSec: 60 })
  assert.ok(created.ok)
  const code = created.room.code
  const tokens = [created.reconnectToken]
  for (let i = 2; i <= count; i++) {
    const joined = engine.joinRoom(`s${i}`, code, `P${i}`)
    assert.ok(joined.ok)
    tokens.push(joined.reconnectToken)
  }
  for (let i = 1; i <= count; i++) engine.setModelReady(`s${i}`, true)
  assert.ok(engine.startMatch('s1').ok)
  advance(1_000)
  assert.equal(engine.getRoomState(code)!.phase, 'DRAWING')
  const solve = (i: number, round = 1) =>
    assert.ok(engine.submitGuess(`s${i}`, { round, tick: 1, categoryId: words.get(`s${i}`)!, confidence: 1 }).ok)
  const watch = (i: number, target: number, round = 1) =>
    codeOf(engine.watchPlayer(`s${i}`, { round, playerId: `p${target}` }))
  /** What drawers have been told since the last call: "drawer's socket: watchers' sockets". */
  const news = () => heard.splice(0).map(([socketId, a]) => `${socketId}: ${a.watchers.join(' ')}`.trim())
  return { engine, code, tokens, advance, solve, watch, news }
}

test('only players who are done may watch, and only someone still drawing in this round', () => {
  const game = startRound(4)
  assert.equal(game.watch(1, 2), 'INVALID_PHASE', 'still drawing')
  game.solve(1)
  assert.equal(game.watch(1, 1), 'INVALID_CHOICE', 'oneself')
  assert.equal(game.watch(1, 9), 'INVALID_CHOICE', 'nobody in this room')
  assert.equal(game.watch(1, 2, 2), 'STALE_ROUND')
  assert.equal(codeOf(game.engine.watchPlayer('stranger', { round: 1, playerId: 'p2' })), 'NOT_IN_ROOM')
  game.solve(2)
  assert.equal(game.watch(1, 2), 'INVALID_CHOICE', 'already solved')
  game.engine.handleDisconnect('s3')
  assert.equal(game.watch(1, 3), 'INVALID_CHOICE', 'offline')
  assert.deepEqual(game.news(), [])
  assert.equal(game.watch(1, 4), 'ok')
  assert.deepEqual(game.news(), ['s4: s1'])

  game.solve(4)
  game.advance(30_000) // The offline player's seat is no longer waited for.
  assert.equal(game.engine.getRoomState(game.code)!.phase, 'ROUND_RESULTS')
  assert.equal(game.watch(1, 4), 'INVALID_PHASE', 'the round is over')
})

test('One Stroke can be watched, Time Attack cannot, and knocked-out players watch later rounds', () => {
  const stroke = startRound(2, 'one_stroke')
  stroke.solve(1)
  assert.equal(stroke.watch(1, 2), 'ok')

  const attack = startRound(2, 'time_attack')
  attack.solve(1)
  assert.equal(attack.watch(1, 2), 'INVALID_PHASE')

  const royale = startRound(3, 'battle_royale')
  royale.solve(1)
  royale.solve(2)
  royale.advance(60_000 + 7_000 + 1_000)
  const room = royale.engine.getRoomState(royale.code)!
  assert.deepEqual([room.phase, room.round, room.players[2].eliminated], ['DRAWING', 2, true])
  assert.equal(royale.watch(3, 1, 2), 'ok')
  assert.equal(royale.watch(1, 2, 2), 'INVALID_PHASE', 'a survivor has to draw')
})

test('a drawer hears who watches, and hears when nobody does any more, however that came about', () => {
  const game = startRound(6)
  for (const i of [1, 2]) game.solve(i)
  game.watch(1, 3)
  game.watch(2, 3)
  assert.deepEqual(game.news(), ['s3: s1', 's3: s1 s2'])
  game.watch(1, 4)
  assert.deepEqual(game.news(), ['s3: s2', 's4: s1'], 'switching')
  game.engine.handleDisconnect('s2')
  assert.deepEqual(game.news(), ['s3:'], 'the watcher drops out')
  game.engine.leaveRoom('s1')
  assert.deepEqual(game.news(), ['s4:'], 'the watcher leaves')

  assert.ok(game.engine.reconnectPlayer('s2b', game.code, 'p2', game.tokens[1]).ok)
  const watch = (target: number) => game.engine.watchPlayer('s2b', { round: 1, playerId: `p${target}` })
  watch(3)
  game.solve(3)
  assert.deepEqual(game.news(), ['s3: s2b', 's3:'], 'the drawer solves')
  watch(4)
  game.engine.leaveRoom('s4')
  assert.deepEqual(game.news(), ['s4: s2b', 's4:'], 'the drawer leaves')
  watch(5)
  game.advance(60_000)
  assert.deepEqual(game.news(), ['s5: s2b', 's5:'], 'the round ends')
  game.advance(7_000 + 1_000)
  assert.equal(game.engine.getRoomState(game.code)!.round, 2)
  assert.deepEqual(game.news(), [], 'nobody is watched at the start of the next round')
})

test('reconnecting keeps a drawer watched and frees a watcher to ask again', () => {
  const game = startRound(3)
  game.solve(1)
  game.watch(1, 2)
  game.news()
  game.engine.handleDisconnect('s2')
  assert.ok(game.engine.reconnectPlayer('s2b', game.code, 'p2', game.tokens[1]).ok)
  assert.deepEqual(game.news(), ['s2b: s1'])
  // A new socket can show up before the server has noticed that the old one is gone.
  assert.ok(game.engine.reconnectPlayer('s2c', game.code, 'p2', game.tokens[1]).ok)
  assert.deepEqual(game.news(), ['s2c: s1'])
  assert.ok(game.engine.reconnectPlayer('s1b', game.code, 'p1', game.tokens[0]).ok)
  assert.deepEqual(game.news(), ['s2c:'])
})

test('who watches whom never shows in the public room', () => {
  const game = startRound(2)
  game.solve(1)
  const before = game.engine.getRoomState(game.code)
  assert.equal(game.watch(1, 2), 'ok')
  assert.deepEqual(game.engine.getRoomState(game.code), before)
})

test('validators refuse anything but a round with a player, or a round with plain strokes', () => {
  assert.ok(validateDrawingWatch({ round: 1, playerId: 'p1' }).ok)
  for (const bad of [null, {}, { round: 0, playerId: 'p1' }, { round: 1, playerId: 5 }, { round: 1, playerId: '' }, { round: 1, playerId: 'p1', word: 'cat' }]) {
    assert.equal(validateDrawingWatch(bad).ok, false)
  }
  assert.ok(validateDrawingShare({ round: 1, strokes: [] }).ok)
  assert.ok(validateDrawingShare({ round: 1, strokes: [line()] }).ok)
  for (const bad of [
    null,
    { round: 1 },
    { round: 1.5, strokes: [] },
    { round: 1, strokes: [], playerId: 'p2' },
    { round: 1, strokes: [{ ...line(), image: 'data:' }] },
    { round: 1, strokes: Array(MAX_STROKES + 1).fill(line()) },
  ]) {
    assert.equal(validateDrawingShare(bad).ok, false)
  }
})

function until(store: RoomStore, what: string, check: (s: RoomStoreSnapshot) => unknown) {
  return new Promise<RoomStoreSnapshot>((resolve, reject) => {
    const timer = setTimeout(() => {
      stop()
      reject(new Error(`Timed out waiting until ${what}`))
    }, 5_000)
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

const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

test('strokes reach watchers and nobody else, and only while they watch', { timeout: 20_000 }, async t => {
  const server = createApp()
  const url = await server.listen({ port: 0, host: '127.0.0.1' })
  const stores = Array.from({ length: 3 }, () => new RoomStore({ url, storage: null, socketOptions: { forceNew: true } }))
  t.after(async () => {
    for (const store of stores) store.dispose()
    await server.close()
  })
  const [drawer, watcher, other] = stores
  const created = await drawer.createRoom('Ana', { countdownMs: 0, wordSelectionMs: 1_000, roundDurationSec: 15 })
  assert.ok(created.ok)
  for (const store of [watcher, other]) assert.ok((await store.joinRoom(created.room.code, 'Ben')).ok)
  for (const store of stores) await store.setModelReady(true)
  assert.ok((await drawer.startMatch()).ok)
  const playing = await until(watcher, 'the round starts', s => s.room?.phase === 'DRAWING')
  const playerId = drawer.getSnapshot().playerId!

  assert.equal(codeOf(await drawer.shareDrawing({ round: 1, strokes: [line()] })), 'INVALID_PHASE', 'nobody watches')
  const categoryId = playing.privateState!.selectedWord!.id
  assert.ok((await watcher.submitGuess({ round: 1, tick: 1, categoryId, confidence: 1 })).ok)
  assert.ok((await watcher.watchPlayer({ round: 1, playerId })).ok)
  assert.equal(codeOf(await watcher.watchPlayer({ round: 1, playerId })), 'RATE_LIMITED')
  await until(drawer, 'the drawer is told', s => s.watched)
  assert.equal(other.getSnapshot().watched, null)

  await pause(300)
  assert.ok((await drawer.shareDrawing({ round: 1, strokes: [line()] })).ok)
  assert.equal(codeOf(await drawer.shareDrawing({ round: 1, strokes: [] })), 'RATE_LIMITED')
  const seen = await until(watcher, 'the drawing arrives', s => s.liveDrawing)
  assert.deepEqual(seen.liveDrawing, { round: 1, playerId, strokes: [line()] }, 'the word stays secret')
  assert.equal(other.getSnapshot().liveDrawing, null)
  assert.equal(codeOf(await other.shareDrawing({ round: 1, strokes: [line()] })), 'INVALID_PHASE')
  await pause(300)
  assert.equal(codeOf(await drawer.shareDrawing({ round: 2, strokes: [] })), 'STALE_ROUND')

  watcher.dispose()
  await until(drawer, 'the drawer is told to stop', s => s.watched === null)
  await pause(300)
  assert.equal(codeOf(await drawer.shareDrawing({ round: 1, strokes: [] })), 'INVALID_PHASE')
})
