import test from 'node:test'
import assert from 'node:assert/strict'
import type { Clock } from '../apps/server/src/clock.ts'
import { listDrawings, submitDrawing } from '../apps/server/src/drawings.ts'
import { MultiplayerEngine, type RoomSnapshot } from '../apps/server/src/engine.ts'
import { LocalRooms } from '../apps/server/src/rooms.ts'
import {
  DRAWING_GRACE_MS,
  MAX_SOLVED_DRAWINGS,
  validateDrawingSubmit,
  type RoundDrawing,
} from '../packages/shared/drawings.ts'
import type { GameMode, PrivatePlayerState, PublicRoomState } from '../packages/shared/state.ts'
import { MAX_DRAWING_CHARS, type SharedStroke } from '../packages/shared/strokes.ts'

const ink = (x = 10): SharedStroke[] => [{ tool: 'pen', width: 10, color: '#111827', points: [x, 20, x + 90, 20] }]

function fakeClock() {
  let now = 1_000_000
  const timers = new Map<object, { at: number; fn: () => void }>()
  const clock: Clock = {
    now: () => now,
    setTimeout(fn, ms) {
      const handle = {}
      timers.set(handle, { at: now + ms, fn })
      return handle
    },
    clearTimeout: handle => void timers.delete(handle as object),
  }
  function advance(ms: number) {
    const until = now + ms
    for (;;) {
      const [next] = [...timers].filter(([, t]) => t.at <= until).sort(([, a], [, b]) => a.at - b.at)
      if (!next) break
      timers.delete(next[0])
      now = next[1].at
      next[1].fn()
    }
    now = until
  }
  return { clock, advance }
}

/** Ari and Sam in a started match. `a` and `b` are their sockets. */
async function match(mode: GameMode, roundCount = 1) {
  const { clock, advance } = fakeClock()
  const mine: Record<string, PrivatePlayerState> = {}
  const announced: RoundDrawing[] = []
  let room!: PublicRoomState
  const rooms = new LocalRooms({
    clock,
    skipCooldownMs: 0,
    hooks: {
      onRoomState: state => void (room = state),
      onPlayerPrivate: (socket, state) => void (mine[socket] = state),
      onDrawing: (_, drawing) => void announced.push(drawing),
    },
  }, () => {})
  const settings = { mode, roundCount, roundDurationSec: 180, countdownMs: 0, roundResultsMs: 30_000 }
  const created = await rooms.enter('a', null, (engine, id) => engine.createRoom(id, 'Ari', settings))
  assert.ok(created.ok)
  const { code } = created.room
  await rooms.enter('b', code, (engine, id) => engine.joinRoom(id, code, 'Sam'))
  for (const s of ['a', 'b']) await rooms.act(s, (engine, id) => engine.setModelReady(id, true))
  const start = async () => {
    assert.ok((await rooms.act('a', (engine, id) => engine.startMatch(id))).ok)
    await pick()
  }
  async function pick() {
    for (const s of mode === 'time_attack' ? [] : ['a', 'b']) {
      const categoryId = mine[s].offers![0].id
      assert.ok((await rooms.act(s, (engine, id) => engine.selectWord(id, { round: room.round, categoryId }))).ok)
    }
    assert.equal(room.phase, 'DRAWING')
  }
  const word = (s: string) => mine[s].selectedWord!.id
  const submit = (s: string, categoryId = word(s), strokes = ink(), round = room.round) =>
    submitDrawing(rooms, s, { round, categoryId, strokes })
  const solve = (s: string, tick = 1) =>
    rooms.act(s, (engine, id) => engine.submitGuess(id, { round: room.round, tick, categoryId: word(s), confidence: 1 }))
  const shown = async (s = 'a') => {
    const res = await listDrawings(rooms, s)
    return res.ok ? res.drawings.map(d => [d.playerId, d.categoryId, d.strokes[0].points[0]]) : res.code
  }
  await start()
  return { rooms, code, advance, mine, announced, word, submit, solve, shown, start, pick, room: () => room }
}

const code = (res: { ok: boolean; code?: string }) => (res.ok ? 'ok' : res.code)

test('a submission is a round, a known word and a plain drawing, and nothing else', () => {
  const good = { round: 1, categoryId: 3, strokes: ink() }
  assert.deepEqual(validateDrawingSubmit(good), { ok: true, value: good })
  for (const bad of [
    undefined,
    null,
    'drawing',
    [],
    { ...good, round: 0 },
    { ...good, categoryId: 345 },
    { ...good, playerId: 'p2' },
    { round: 1, categoryId: 3 },
    { ...good, strokes: [{ ...ink()[0], image: 'data:' }] },
    { ...good, strokes: [{ ...ink()[0], points: Array(MAX_DRAWING_CHARS).fill(1) }] },
  ]) {
    assert.equal(validateDrawingSubmit(bad).ok, false)
  }
})

test('drawings stay hidden until the round is over, then everyone sees them, solved or not', async () => {
  const m = await match('classic')
  assert.ok((await m.solve('a')).ok)
  assert.equal(code(await m.submit('a')), 'ok')
  assert.deepEqual(await m.shown('b'), 'INVALID_PHASE')
  assert.equal(m.announced.length, 0)

  m.advance(180_000)
  assert.equal(m.room().phase, 'ROUND_RESULTS')
  assert.deepEqual(await m.shown('b'), [['p1', m.word('a'), 10]])
  // Sam never solved, so the drawing only comes now, and whoever already looked must hear of it.
  assert.equal(code(await m.submit('b', m.word('b'), ink(50))), 'ok')
  assert.deepEqual(m.announced.map(d => d.playerId), ['p2'])
  assert.deepEqual(await m.shown(), [['p1', m.word('a'), 10], ['p2', m.word('b'), 50]])

  m.advance(30_000)
  assert.equal(m.room().phase, 'GAME_RESULTS')
  assert.equal((await m.shown()).length, 2, 'the final results keep the last round')
})

test('only your own word counts, for the current round, until shortly after it ends', async () => {
  const m = await match('one_stroke', 2)
  assert.equal(code(await submitDrawing(m.rooms, 'stranger', { round: 1, categoryId: 1, strokes: ink() })), 'NOT_IN_ROOM')
  assert.equal(await listDrawings(m.rooms, 'stranger').then(code), 'NOT_IN_ROOM')
  assert.equal(code(await m.submit('a', m.word('b'))), 'INVALID_CHOICE')
  assert.equal(code(await m.submit('a', m.word('a'), ink(), 2)), 'STALE_ROUND')

  m.advance(180_000 + DRAWING_GRACE_MS)
  assert.equal(code(await m.submit('a')), 'ok')
  m.advance(1)
  assert.equal(code(await m.submit('b')), 'STALE_ROUND')
  assert.equal((await m.shown()).length, 1)

  const late = m.word('a')
  m.advance(30_000)
  assert.equal(m.room().phase, 'WORD_SELECTION')
  assert.equal(code(await m.submit('a', late, ink(), 1)), 'INVALID_PHASE')
  await m.pick()
  assert.equal(code(await m.submit('a', late, ink(), 1)), 'STALE_ROUND')
  assert.equal(code(await m.submit('b')), 'ok')
  m.advance(180_000)
  assert.deepEqual((await m.shown() as unknown[][]).map(d => d[0]), ['p2'], 'round one is gone')
})

test('Time Attack takes every solved drawing and no skipped or unfinished one, up to a limit', async () => {
  const m = await match('time_attack')
  const skipped = m.word('a')
  assert.ok((await m.rooms.act('a', (engine, id) => engine.skipWord(id, { round: 1 }))).ok)
  assert.equal(code(await m.submit('a', skipped)), 'INVALID_CHOICE')
  assert.equal(code(await m.submit('a')), 'INVALID_CHOICE')

  const solved: number[] = []
  for (let n = 0; n <= MAX_SOLVED_DRAWINGS; n++) {
    solved.push(m.word('a'))
    assert.ok((await m.solve('a', n + 1)).ok)
    assert.equal(code(await m.submit('a', solved[n])), n < MAX_SOLVED_DRAWINGS ? 'ok' : 'INVALID_CHOICE')
    m.advance(500)
  }
  assert.equal(code(await m.submit('b', solved[0])), 'INVALID_CHOICE')
  m.advance(180_000)
  assert.deepEqual((await m.shown('b') as unknown[][]).map(d => d[1]), solved.slice(0, MAX_SOLVED_DRAWINGS))
})

test('sending a drawing twice keeps one, a rematch starts empty, and a closed room keeps nothing', async () => {
  const m = await match('battle_royale')
  await m.submit('a')
  await m.submit('a', m.word('a'), ink(70))
  m.advance(180_000)
  assert.equal(m.room().phase, 'GAME_RESULTS')
  assert.deepEqual(await m.shown(), [['p1', m.word('a'), 70]])
  const first = m.room().roundStartAt!

  assert.ok((await m.rooms.act('a', (engine, id) => engine.rematch(id))).ok)
  assert.equal(await m.shown(), 'INVALID_PHASE')
  await m.start()
  m.advance(180_000)
  assert.deepEqual(await m.shown(), [])

  await m.submit('b')
  const second = m.room().roundStartAt!
  assert.equal((await m.rooms.drawings(m.code, d => d.roundStartAt === first)).length, 0)
  assert.equal((await m.rooms.drawings(m.code, d => d.roundStartAt === second)).length, 1)
  for (const s of ['a', 'b']) await m.rooms.act(s, (engine, id) => engine.leaveRoom(id))
  assert.equal((await m.rooms.drawings(m.code, d => d.roundStartAt === second)).length, 0)
})

test('a Time Attack match saved before galleries existed can still be played', () => {
  const { clock, advance } = fakeClock()
  const old = new MultiplayerEngine({ clock })
  const created = old.createRoom('a', 'Ari', { mode: 'time_attack', countdownMs: 0 })
  assert.ok(created.ok)
  old.joinRoom('b', created.room.code, 'Sam')
  for (const s of ['a', 'b']) old.setModelReady(s, true)
  assert.ok(old.startMatch('a').ok)
  const { roundEndedAt, players, ...room } = old.exportRooms()[0]
  const saved = { ...room, players: players.map(({ solvedWordIds, ...p }) => p) } as unknown as RoomSnapshot

  const engine = new MultiplayerEngine({ clock })
  engine.importRoom(saved)
  const categoryId = players[0].selectedWord!.id
  advance(500)
  assert.ok(engine.submitGuess('a', { round: 1, tick: 1, categoryId, confidence: 1 }).ok)
  assert.ok(engine.acceptDrawing('a', { round: 1, categoryId }).ok)
})
