import test from 'node:test'
import assert from 'node:assert/strict'
import type { AddressInfo } from 'node:net'
import { io as createClient, type Socket } from 'socket.io-client'
import { createApp } from '../apps/server/src/app.ts'
import type { Clock } from '../apps/server/src/clock.ts'
import { listDrawings, submitDrawing } from '../apps/server/src/drawings.ts'
import { MultiplayerEngine, type Audience, type RoomSnapshot } from '../apps/server/src/engine.ts'
import { LocalRooms } from '../apps/server/src/rooms.ts'
import { categories } from '../packages/shared/game.ts'
import {
  SOCKET_PATH,
  type AckResult,
  type ChatMessageEvent,
  type ChatSendAck,
  type ClientToServerEvents,
  type DrawingLiveEvent,
  type DrawingWatchedEvent,
  type PlayerSolvedEvent,
  type RoomSessionAck,
  type ServerToClientEvents,
} from '../packages/shared/protocol.ts'
import { maskWord, wordHintLengths } from '../packages/shared/skribbl.ts'
import type { PrivatePlayerState, PublicRoomState } from '../packages/shared/state.ts'
import type { SharedStroke } from '../packages/shared/strokes.ts'

const ink = (x = 10): SharedStroke[] => [{ tool: 'pen', width: 8, color: '#18213b', points: [x, 20, x + 60, 20] }]

function fakeClock(start = 1_000_000) {
  let now = start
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
  return { clock, advance, now: () => now }
}

function seededRng(seed = 12345): () => number {
  let s = seed >>> 0
  return () => {
    s = (1664525 * s + 1013904223) >>> 0
    return s / 0x100000000
  }
}

function setupSkribblEngine(
  names: string[],
  settings: Partial<{
    roundCount: number
    roundDurationSec: number
    wordSelectionMs: number
    countdownMs: number
    roundResultsMs: number
  }> = {},
  seed = 12345
) {
  const { clock, advance } = fakeClock()
  let room!: PublicRoomState
  const priv = new Map<string, PrivatePlayerState>()
  const publicChat: ChatMessageEvent[] = []
  const privateChat = new Map<string, ChatMessageEvent[]>()
  const solved: PlayerSolvedEvent[] = []
  const audiences: Array<{ drawerSocketId: string; audience: Audience }> = []

  const engine = new MultiplayerEngine({
    clock,
    rng: seededRng(seed),
    disconnectGraceMs: 10_000,
    hooks: {
      onRoomState: state => void (room = state),
      onPlayerPrivate: (socketId, state) => void priv.set(socketId, state),
      onPlayerSolved: event => void solved.push(event),
      onAudience: (drawerSocketId, audience) => void audiences.push({ drawerSocketId, audience }),
      onChatMessage: event => void publicChat.push(event),
      onPlayerChatMessage: (socketId, event) => {
        const list = privateChat.get(socketId) ?? []
        list.push(event)
        privateChat.set(socketId, list)
      },
    },
  })

  const sockets = names.map((_, i) => `s${i + 1}`)
  const created = engine.createRoom(sockets[0], names[0], {
    mode: 'skribbl',
    roundCount: 2,
    roundDurationSec: 60,
    wordSelectionMs: 10_000,
    countdownMs: 0,
    roundResultsMs: 5_000,
    ...settings,
  })
  assert.ok(created.ok)
  const code = created.room.code
  const ids = new Map<string, string>([[sockets[0], created.playerId]])
  for (let i = 1; i < names.length; i++) {
    const joined = engine.joinRoom(sockets[i], code, names[i])
    assert.ok(joined.ok)
    ids.set(sockets[i], joined.playerId)
  }

  const socketOf = (playerId: string) => [...ids.entries()].find(([, id]) => id === playerId)![0]
  return {
    engine,
    clock,
    advance,
    code,
    sockets,
    ids,
    socketOf,
    priv,
    publicChat,
    privateChat,
    solved,
    audiences,
    room: () => room,
  }
}

test('skribbl does not require modelReady, while classic still does', () => {
  const { engine, sockets } = setupSkribblEngine(['Ari', 'Sam'])
  // Neither player sets modelReady — skribbl starts immediately.
  const started = engine.startMatch(sockets[0])
  assert.equal(started.ok, true)
  if (started.ok) {
    assert.equal(started.room.phase, 'WORD_SELECTION')
    assert.equal(started.room.skribbl?.drawerId, 'p1')
    assert.equal(started.room.skribbl?.turn, 1)
    assert.equal(started.room.skribbl?.totalTurns, 2)
  }

  // Classic still requires modelReady.
  const classic = new MultiplayerEngine()
  const c1 = classic.createRoom('c1', 'Ari', { mode: 'classic' })
  assert.ok(c1.ok)
  assert.ok(classic.joinRoom('c2', c1.room.code, 'Sam').ok)
  const blocked = classic.startMatch('c1')
  assert.equal(blocked.ok, false)
  if (!blocked.ok) assert.equal(blocked.code, 'MODELS_NOT_READY')

  // chat:send is rejected in classic mode.
  const badChat = classic.sendChat('c1', { text: 'hello' })
  assert.equal(badChat.ok, false)
  if (!badChat.ok) assert.equal(badChat.code, 'INVALID_PHASE')
})

test('full multi-turn, multi-round rotation, word selection rules, auto-pick, and non-skribbl action rejection', () => {
  const s = setupSkribblEngine(['Ari', 'Ben', 'Cara'], { roundCount: 2, countdownMs: 3_000 })
  assert.ok(s.engine.startMatch('s1').ok)

  const visitedTurns: Array<{ round: number; turn: number; totalTurns: number; drawerId: string | null }> = []

  for (let turnNum = 0; turnNum < 6; turnNum++) {
    const r = s.room()
    assert.equal(r.phase, 'WORD_SELECTION')
    const drawerId = r.skribbl!.drawerId!
    const drawerSocket = s.socketOf(drawerId)
    visitedTurns.push({
      round: r.round,
      turn: r.skribbl!.turn,
      totalTurns: r.skribbl!.totalTurns,
      drawerId,
    })

    // Only drawer receives 3 offers; guessers receive none.
    assert.equal(s.priv.get(drawerSocket)!.offers?.length, 3)
    assert.equal(s.priv.get(drawerSocket)!.turn, r.skribbl!.turn)
    for (const sock of s.sockets) {
      if (sock !== drawerSocket) {
        assert.equal(s.priv.get(sock)!.offers, undefined)
        assert.equal(s.priv.get(sock)!.selectedWord, undefined)
      }
    }

    // Guessers cannot pick a word.
    const guesserSocket = s.sockets.find(sock => sock !== drawerSocket)!
    const hijack = s.engine.selectWord(guesserSocket, {
      round: r.round,
      categoryId: s.priv.get(drawerSocket)!.offers![0].id,
    })
    assert.equal(hijack.ok, false)
    if (!hijack.ok) assert.equal(hijack.code, 'INVALID_CHOICE')

    if (turnNum === 0) {
      // Test auto-pick on WORD_SELECTION timeout.
      s.advance(10_000)
      assert.equal(s.room().phase, 'COUNTDOWN')
      assert.ok(s.priv.get(drawerSocket)!.selectedWord)
    } else {
      const choice = s.priv.get(drawerSocket)!.offers![0]
      assert.ok(s.engine.selectWord(drawerSocket, { round: r.round, categoryId: choice.id }).ok)
      assert.equal(s.room().phase, 'COUNTDOWN')
    }

    const chosenWord = s.priv.get(drawerSocket)!.selectedWord!
    // During COUNTDOWN, wordHint is masked (never leaks secret word).
    assert.equal(s.room().skribbl?.wordHint, maskWord(chosenWord.label))
    assert.deepEqual(s.room().skribbl?.wordLengths, wordHintLengths(chosenWord.label))

    s.advance(3_000)
    assert.equal(s.room().phase, 'DRAWING')

    // DoodleNet guess:submit and drawing:watch are rejected in skribbl.
    const badGuess = s.engine.submitGuess(guesserSocket, {
      round: r.round,
      tick: 1,
      categoryId: chosenWord.id,
      confidence: 1,
    })
    assert.equal(badGuess.ok, false)
    const badWatch = s.engine.watchPlayer(guesserSocket, { round: r.round, playerId: drawerId })
    assert.equal(badWatch.ok, false)

    // Let timer expire on even turns, all_solved on odd turns.
    if (turnNum % 2 === 1) {
      for (const sock of s.sockets) {
        if (sock === drawerSocket) continue
        const res = s.engine.sendChat(sock, { text: chosenWord.label })
        assert.ok(res.ok && res.outcome === 'correct')
      }
      assert.equal(s.room().phase, 'ROUND_RESULTS')
      assert.equal(s.room().roundSummary?.endedReason, 'all_solved')
    } else {
      s.advance(60_000)
      assert.equal(s.room().phase, 'ROUND_RESULTS')
      assert.equal(s.room().roundSummary?.endedReason, 'timeout')
    }

    assert.equal(s.room().roundSummary?.word?.id, chosenWord.id)
    assert.equal(s.room().roundSummary?.drawerId, drawerId)
    assert.equal(s.room().skribbl?.wordHint, chosenWord.label)

    // Check nextDrawerId preview.
    const expectedNext = turnNum === 5 ? null : `p${((turnNum + 1) % 3) + 1}`
    assert.equal(s.room().skribbl?.nextDrawerId, expectedNext)

    s.advance(5_000)
  }

  assert.equal(s.room().phase, 'GAME_RESULTS')
  assert.equal(s.room().skribbl?.drawerId, null)
  assert.deepEqual(visitedTurns, [
    { round: 1, turn: 1, totalTurns: 3, drawerId: 'p1' },
    { round: 1, turn: 2, totalTurns: 3, drawerId: 'p2' },
    { round: 1, turn: 3, totalTurns: 3, drawerId: 'p3' },
    { round: 2, turn: 1, totalTurns: 3, drawerId: 'p1' },
    { round: 2, turn: 2, totalTurns: 3, drawerId: 'p2' },
    { round: 2, turn: 3, totalTurns: 3, drawerId: 'p3' },
  ])
})

test('progressive hints reveal letters over time without ever revealing the full word', () => {
  const s = setupSkribblEngine(['Ari', 'Ben'], { roundCount: 1, roundDurationSec: 60 })
  assert.ok(s.engine.startMatch('s1').ok)
  // Pick the longest offered word so multiple hints schedule.
  const offers = s.priv.get('s1')!.offers!
  const chosen = [...offers].sort((a, b) => b.label.length - a.label.length)[0]
  assert.ok(s.engine.selectWord('s1', { round: 1, categoryId: chosen.id }).ok)

  const initialHint = s.room().skribbl!.wordHint!
  assert.equal(initialHint, maskWord(chosen.label))
  const initialUnderscores = [...initialHint].filter(ch => ch === '_').length

  // Advance to 90% of round — all scheduled hints should have fired, but >= 1 underscore must remain.
  s.advance(54_000)
  assert.equal(s.room().phase, 'DRAWING')
  const lateHint = s.room().skribbl!.wordHint!
  const lateUnderscores = [...lateHint].filter(ch => ch === '_').length
  assert.ok(lateUnderscores < initialUnderscores, `expected at least one hint reveal for "${chosen.label}"`)
  assert.ok(lateUnderscores >= 1, `full word must never be revealed before turn end: "${lateHint}"`)

  // Turn ends -> full word revealed in ROUND_RESULTS.
  s.advance(6_000)
  assert.equal(s.room().phase, 'ROUND_RESULTS')
  assert.equal(s.room().skribbl!.wordHint, chosen.label)
})

test('chat guessing handles exact match, speed/drawer scoring, private close guess, misses, and spoiler protection', () => {
  // Find a seed whose first offer is >= 5 letters so we can reliably test Levenshtein-1 close guess.
  let s = setupSkribblEngine(['Ari', 'Ben', 'Cara'], { roundCount: 1, roundDurationSec: 60 }, 42)
  assert.ok(s.engine.startMatch('s1').ok)
  const offers = s.priv.get('s1')!.offers!
  const chosen = offers.find(o => o.label.length >= 5) ?? offers[0]
  assert.ok(chosen.label.length >= 4)
  assert.ok(s.engine.selectWord('s1', { round: 1, categoryId: chosen.id }).ok)
  assert.equal(s.room().phase, 'DRAWING')

  // 1. Miss broadcasts publicly as 'chat'.
  const miss = s.engine.sendChat('s2', { text: 'totally wrong guess' })
  assert.deepEqual(miss, { ok: true, outcome: 'chat' })
  assert.equal(s.publicChat.at(-1)?.kind, 'chat')
  assert.equal(s.publicChat.at(-1)?.text, 'totally wrong guess')

  // 2. Close guess (drop last char on 4+ char word) goes privately ONLY to s2, never public.
  const closeWord = chosen.label.slice(0, -1)
  const publicBeforeClose = s.publicChat.length
  const closeRes = s.engine.sendChat('s2', { text: closeWord })
  assert.deepEqual(closeRes, { ok: true, outcome: 'close' })
  assert.equal(s.publicChat.length, publicBeforeClose, 'close guess must never leak publicly')
  assert.equal(s.privateChat.get('s3')?.length ?? 0, 0, 'other guessers must not receive close hint')
  assert.equal(s.privateChat.get('s1')?.length ?? 0, 0, 'drawer must not receive close hint')
  const closeNotice = s.privateChat.get('s2')!.at(-1)!
  assert.equal(closeNotice.kind, 'close')
  assert.equal(closeNotice.private, true)

  // 3. Drawer cannot spoil the secret word.
  const pubBeforeSpoiler = s.publicChat.length
  const drawerSpoiler = s.engine.sendChat('s1', { text: `it is ${chosen.label}!` })
  assert.deepEqual(drawerSpoiler, { ok: true, outcome: 'blocked' })
  assert.equal(s.publicChat.length, pubBeforeSpoiler)
  assert.equal(s.privateChat.get('s1')!.at(-1)?.kind, 'system')

  // 4. First guesser (Ben) solves early -> fast score + drawer partial bonus + public correct msg without word.
  s.advance(10_000) // 50s / 60s left
  const benSolve = s.engine.sendChat('s2', { text: `  ${chosen.label.toUpperCase()}  ` })
  assert.ok(benSolve.ok && benSolve.outcome === 'correct')
  assert.ok((benSolve.points ?? 0) > 400 && (benSolve.points ?? 0) <= 500)
  const correctMsg = s.publicChat.at(-1)!
  assert.equal(correctMsg.kind, 'correct')
  assert.equal(correctMsg.text, 'Ben guessed the word!')
  assert.ok(!correctMsg.text.toLowerCase().includes(chosen.label.toLowerCase()), 'correct msg must not reveal word')
  assert.equal(s.solved.at(-1)?.playerId, 'p2')
  // Drawer earned 1/2 of 350 = 175 so far.
  assert.equal(s.room().players.find(p => p.id === 'p1')!.score, 175)
  assert.equal(s.room().phase, 'DRAWING')

  // 5. Solved player (Ben) cannot spoil word, and non-spoiler chat from Ben only goes to drawer+solved (never Cara).
  const pubBeforeBen = s.publicChat.length
  const benSpoiler = s.engine.sendChat('s2', { text: chosen.label })
  assert.deepEqual(benSpoiler, { ok: true, outcome: 'blocked' })
  assert.equal(s.publicChat.length, pubBeforeBen)

  const caraPrivBefore = s.privateChat.get('s3')?.length ?? 0
  const ariPrivBefore = s.privateChat.get('s1')?.length ?? 0
  const benSafe = s.engine.sendChat('s2', { text: 'nice sketch!' })
  assert.deepEqual(benSafe, { ok: true, outcome: 'chat' })
  assert.equal(s.publicChat.length, pubBeforeBen, 'solved player chat must not leak to unsolved guessers')
  assert.equal(s.privateChat.get('s3')?.length ?? 0, caraPrivBefore, 'unsolved Cara must not see solved chat')
  assert.equal((s.privateChat.get('s1')?.length ?? 0) - ariPrivBefore, 1, 'drawer Ari sees solved chat')

  // 6. Second guesser (Cara) solves later -> smaller score than Ben, drawer hits full 350, turn ends all_solved!
  s.advance(30_000) // 20s / 60s left
  const caraSolve = s.engine.sendChat('s3', { text: chosen.label })
  assert.ok(caraSolve.ok && caraSolve.outcome === 'correct')
  assert.ok((caraSolve.points ?? 0) < (benSolve.points ?? 0), 'later guess should score fewer points')
  assert.equal(s.room().phase, 'ROUND_RESULTS')
  assert.equal(s.room().roundSummary?.endedReason, 'all_solved')
  assert.equal(s.room().players.find(p => p.id === 'p1')!.score, 350)
})

test('drawer leave, drawer grace expiry, skipping disconnected players, and < MIN_PLAYERS termination', () => {
  // Case A: Drawer explicitly leaves mid-turn -> endedReason: 'drawer_left', advances to next drawer.
  const a = setupSkribblEngine(['Ari', 'Ben', 'Cara'], { roundCount: 1 })
  assert.ok(a.engine.startMatch('s1').ok)
  const word1 = a.priv.get('s1')!.offers![0]
  assert.ok(a.engine.selectWord('s1', { round: 1, categoryId: word1.id }).ok)
  assert.equal(a.room().phase, 'DRAWING')

  assert.ok(a.engine.leaveRoom('s1').ok)
  assert.equal(a.room().phase, 'ROUND_RESULTS')
  assert.equal(a.room().roundSummary?.endedReason, 'drawer_left')
  assert.equal(a.room().roundSummary?.word?.id, word1.id)
  assert.equal(a.room().skribbl?.nextDrawerId, 'p2')

  // Next turn starts with Ben as drawer.
  a.advance(5_000)
  assert.equal(a.room().phase, 'WORD_SELECTION')
  assert.equal(a.room().skribbl?.drawerId, 'p2')

  // Case B: Drawer disconnects and grace expires -> 'drawer_left'; dropping to 1 player ends in GAME_RESULTS.
  const word2 = a.priv.get('s2')!.offers![0]
  assert.ok(a.engine.selectWord('s2', { round: 1, categoryId: word2.id }).ok)
  a.engine.handleDisconnect('s2')
  a.advance(10_000)
  assert.equal(a.room().phase, 'GAME_RESULTS')
  assert.equal(a.room().roundSummary?.endedReason, 'drawer_left')

  // Case C: Disconnected player is cleanly skipped when advancing turns.
  const c = setupSkribblEngine(['Ari', 'Ben', 'Cara'], { roundCount: 1 })
  assert.ok(c.engine.startMatch('s1').ok)
  assert.ok(c.engine.selectWord('s1', { round: 1, categoryId: c.priv.get('s1')!.offers![0].id }).ok)
  // Ben disconnects temporarily during Ari's turn.
  c.engine.handleDisconnect('s2')
  c.advance(60_000)
  assert.equal(c.room().phase, 'ROUND_RESULTS')
  assert.equal(c.room().skribbl?.nextDrawerId, 'p3', 'disconnected Ben should be skipped in nextDrawerId')
  c.advance(5_000)
  assert.equal(c.room().phase, 'WORD_SELECTION')
  assert.equal(c.room().skribbl?.drawerId, 'p3', 'disconnected Ben should be skipped when starting next turn')
})

test('multi-turn drawings within the same round are isolated in ROUND_RESULTS and all preserved in GAME_RESULTS', async () => {
  const { clock, advance } = fakeClock()
  let room!: PublicRoomState
  const priv = new Map<string, PrivatePlayerState>()
  const rooms = new LocalRooms(
    {
      clock,
      rng: seededRng(99),
      hooks: {
        onRoomState: state => void (room = state),
        onPlayerPrivate: (socketId, state) => void priv.set(socketId, state),
      },
    },
    () => {}
  )

  const created = await rooms.enter('a', null, (e, id) =>
    e.createRoom(id, 'Ari', {
      mode: 'skribbl',
      roundCount: 1,
      roundDurationSec: 30,
      countdownMs: 0,
      roundResultsMs: 5_000,
    })
  )
  assert.ok(created.ok)
  const code = created.room.code
  await rooms.enter('b', code, (e, id) => e.joinRoom(id, code, 'Sam'))
  assert.ok((await rooms.act('a', (e, id) => e.startMatch(id))).ok)

  // Turn 1: Ari draws.
  const wordA = priv.get('a')!.offers![0]
  assert.ok((await rooms.act('a', (e, id) => e.selectWord(id, { round: 1, categoryId: wordA.id }))).ok)
  // Guesser Sam cannot submit drawing.
  const badSub = await submitDrawing(rooms, 'b', { round: 1, categoryId: wordA.id, strokes: ink(99) })
  assert.equal(badSub.ok, false)
  // Ari submits drawing, Sam guesses right -> ROUND_RESULTS.
  assert.ok((await submitDrawing(rooms, 'a', { round: 1, categoryId: wordA.id, strokes: ink(10) })).ok)
  assert.ok((await rooms.act('b', (e, id) => e.sendChat(id, { text: wordA.label }))).ok)
  assert.equal(room.phase, 'ROUND_RESULTS')
  const turn1List = await listDrawings(rooms, 'b')
  assert.ok(turn1List.ok)
  assert.deepEqual(
    turn1List.drawings.map(d => [d.playerId, d.categoryId]),
    [['p1', wordA.id]]
  )

  // Turn 2 (same round = 1!): Sam draws.
  advance(5_000)
  assert.equal(room.phase, 'WORD_SELECTION')
  assert.equal(room.round, 1)
  assert.equal(room.skribbl?.turn, 2)
  const wordB = priv.get('b')!.offers![0]
  assert.ok((await rooms.act('b', (e, id) => e.selectWord(id, { round: 1, categoryId: wordB.id }))).ok)
  assert.ok((await submitDrawing(rooms, 'b', { round: 1, categoryId: wordB.id, strokes: ink(40) })).ok)
  assert.ok((await rooms.act('a', (e, id) => e.sendChat(id, { text: wordB.label }))).ok)
  assert.equal(room.phase, 'ROUND_RESULTS')
  const turn2List = await listDrawings(rooms, 'a')
  assert.ok(turn2List.ok)
  assert.deepEqual(
    turn2List.drawings.map(d => [d.playerId, d.categoryId]),
    [['p2', wordB.id]],
    'ROUND_RESULTS shows only the just-finished turn drawing'
  )

  // GAME_RESULTS: both turns' drawings are preserved in chronological order!
  advance(5_000)
  assert.equal(room.phase, 'GAME_RESULTS')
  const finalList = await listDrawings(rooms, 'a')
  assert.ok(finalList.ok)
  assert.deepEqual(
    finalList.drawings.map(d => [d.playerId, d.categoryId]),
    [
      ['p1', wordA.id],
      ['p2', wordB.id],
    ],
    'GAME_RESULTS preserves all turns within the same round without overwriting'
  )

  // Rematch clears previous match drawings.
  assert.ok((await rooms.act('a', (e, id) => e.rematch(id))).ok)
  assert.equal((await rooms.drawings(code, () => true)).length, 0)
})

test('exportRooms / importRoom JSON round-trip preserves skribbl hints, turn state, and legacy snapshot compatibility', () => {
  const s = setupSkribblEngine(['Ari', 'Ben', 'Cara'], { roundCount: 2, roundDurationSec: 60 }, 7)
  assert.ok(s.engine.startMatch('s1').ok)
  const chosen = [...s.priv.get('s1')!.offers!].sort((a, b) => b.label.length - a.label.length)[0]
  assert.ok(s.engine.selectWord('s1', { round: 1, categoryId: chosen.id }).ok)

  // Advance halfway so 1 hint has revealed, and Ben solves.
  s.advance(30_000)
  const hintBefore = s.room().skribbl!.wordHint!
  assert.ok(s.engine.sendChat('s2', { text: chosen.label }).ok)

  // Serialize to JSON and restore into a brand new MultiplayerEngine at the same clock time.
  const rawJson = JSON.stringify(s.engine.exportRooms()[0])
  const parsed: RoomSnapshot = JSON.parse(rawJson)

  const { clock: clock2, advance: advance2 } = fakeClock(s.clock.now())
  let restoredRoom!: PublicRoomState
  const restored = new MultiplayerEngine({
    clock: clock2,
    rng: seededRng(7),
    hooks: { onRoomState: r => void (restoredRoom = r) },
  })
  restored.importRoom(parsed)

  const state = restored.getRoomState(s.code)!
  assert.equal(state.phase, 'DRAWING')
  assert.equal(state.skribbl?.drawerId, 'p1')
  assert.equal(state.skribbl?.turn, 1)
  assert.equal(state.skribbl?.wordHint, hintBefore)
  assert.equal(state.players.find(p => p.id === 'p2')!.solved, true)

  // Remaining hints and turn timer continue to fire after restore!
  advance2(25_000)
  assert.equal(restoredRoom.phase, 'DRAWING')
  // Cara solves after restore -> ends turn cleanly.
  const caraRes = restored.sendChat('s3', { text: chosen.label })
  assert.ok(caraRes.ok && caraRes.outcome === 'correct')
  assert.equal(restoredRoom.phase, 'ROUND_RESULTS')
  assert.equal(restoredRoom.roundSummary?.endedReason, 'all_solved')

  // Legacy snapshot (without skribbl fields) still imports safely.
  const legacy = new MultiplayerEngine({ clock: clock2 })
  const c = legacy.createRoom('x1', 'Old', { mode: 'classic' })
  assert.ok(c.ok)
  const { turnOrder, turnIndex, drawerId, revealedIndices, hintSchedule, chatSeq, matchStartAt, ...oldSnap } =
    legacy.exportRooms()[0]
  const restoredLegacy = new MultiplayerEngine({ clock: clock2 })
  restoredLegacy.importRoom(oldSnap as unknown as RoomSnapshot)
  assert.equal(restoredLegacy.getRoomState(c.room.code)?.phase, 'LOBBY')
})

test('Socket.IO e2e: auto live-stroke streaming, solved guesser keeps watching, guesser reconnect gets strokes + hints, turn handoff clears audience, and chat validation', async t => {
  const app = createApp({ engine: { rng: seededRng(55) } })
  t.after(() => app.close())
  await app.listen({ port: 0, host: '127.0.0.1' })
  const { port } = app.server.address() as AddressInfo
  const url = `http://127.0.0.1:${port}`

  type Client = Socket<ServerToClientEvents, ClientToServerEvents>
  const clients: Client[] = []
  const connect = async (): Promise<Client> => {
    const sock: Client = createClient(url, {
      path: SOCKET_PATH,
      transports: ['websocket'],
      reconnection: false,
    })
    clients.push(sock)
    await new Promise<void>(resolve => sock.once('connect', () => resolve()))
    return sock
  }
  t.after(() => {
    for (const c of clients) c.disconnect()
  })

  const emitAck = <T extends object>(sock: Client, event: keyof ClientToServerEvents, ...args: unknown[]) =>
    new Promise<AckResult<T>>(resolve => {
      ;(sock.emit as (...a: unknown[]) => void)(event, ...args, resolve)
    })

  const waitFor = <T>(sock: Client, event: keyof ServerToClientEvents, pred: (val: T) => boolean = () => true) =>
    new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${String(event)}`)), 4_000)
      const handler = (val: T) => {
        if (!pred(val)) return
        clearTimeout(timer)
        sock.off(event, handler as never)
        resolve(val)
      }
      sock.on(event, handler as never)
    })

  const [ari, ben, cara] = await Promise.all([connect(), connect(), connect()])
  let ariPriv: PrivatePlayerState | null = null
  let benPriv: PrivatePlayerState | null = null
  ari.on('player:private', p => void (ariPriv = p))
  ben.on('player:private', p => void (benPriv = p))

  const ariWatched: DrawingWatchedEvent[] = []
  ari.on('drawing:watched', e => void ariWatched.push(e))
  const benWatched: DrawingWatchedEvent[] = []
  ben.on('drawing:watched', e => void benWatched.push(e))

  const created = await emitAck<RoomSessionAck>(ari, 'room:create', {
    name: 'Ari',
    settings: {
      mode: 'skribbl',
      roundCount: 1,
      roundDurationSec: 60,
      countdownMs: 0,
      roundResultsMs: 500,
    },
  })
  assert.ok(created.ok)
  const code = created.room.code

  const benJoined = await emitAck<RoomSessionAck>(ben, 'room:join', { code, name: 'Ben' })
  const caraJoined = await emitAck<RoomSessionAck>(cara, 'room:join', { code, name: 'Cara' })
  assert.ok(benJoined.ok && caraJoined.ok)

  // Start without setting modelReady.
  const ariOffersReady = waitFor<PrivatePlayerState>(ari, 'player:private', p => Boolean(p.offers))
  assert.ok((await emitAck(ari, 'match:start')).ok)
  await ariOffersReady

  // Pick a word; Ari should automatically receive drawing:watched { watched: true } without anyone calling drawing:watch.
  const chosen = ariPriv!.offers![0]
  const watchedPromise = waitFor<DrawingWatchedEvent>(ari, 'drawing:watched', e => e.watched)
  assert.ok((await emitAck(ari, 'word:select', { round: 1, categoryId: chosen.id })).ok)
  const watchedEvent = await watchedPromise
  assert.equal(watchedEvent.round, 1)
  assert.equal(watchedEvent.watched, true)

  // Ari shares strokes -> both Ben and Cara receive drawing:live.
  const benLive1 = waitFor<DrawingLiveEvent>(ben, 'drawing:live')
  const caraLive1 = waitFor<DrawingLiveEvent>(cara, 'drawing:live')
  assert.ok((await emitAck(ari, 'drawing:share', { round: 1, strokes: ink(15) })).ok)
  assert.equal((await benLive1).playerId, created.playerId)
  assert.equal((await caraLive1).strokes[0].points[0], 15)

  // Invalid chat payload rejected cleanly without consuming the rate-limit slot.
  const badPayload = await emitAck<ChatSendAck>(ben, 'chat:send', { text: '   ' })
  assert.equal(badPayload.ok, false)
  if (!badPayload.ok) assert.equal(badPayload.code, 'INVALID_PAYLOAD')

  // Ben solves -> still receives subsequent live strokes from Ari!
  const benSolvedAck = await emitAck<ChatSendAck>(ben, 'chat:send', { text: chosen.label })
  assert.ok(benSolvedAck.ok && benSolvedAck.outcome === 'correct')

  // Immediate second valid chat from Ben is rate-limited cleanly.
  const tooFast = await emitAck<ChatSendAck>(ben, 'chat:send', { text: 'spam' })
  assert.equal(tooFast.ok, false)
  if (!tooFast.ok) assert.equal(tooFast.code, 'RATE_LIMITED')

  // Wait > 250ms so drawing:share rate limiter allows next share.
  await new Promise(r => setTimeout(r, 270))
  const benLiveAfterSolve = waitFor<DrawingLiveEvent>(ben, 'drawing:live', d => d.strokes[0].points[0] === 25)
  assert.ok((await emitAck(ari, 'drawing:share', { round: 1, strokes: ink(25) })).ok)
  assert.equal((await benLiveAfterSolve).strokes[0].points[0], 25)

  // Cara disconnects and reconnects mid-turn -> Ari gets re-notified (drawing:watched) and Cara gets fresh strokes + wordHint!
  cara.disconnect()
  await new Promise(r => setTimeout(r, 50))
  const cara2 = await connect()
  const reWatch = waitFor<DrawingWatchedEvent>(ari, 'drawing:watched', e => e.watched)
  const reconnected = await emitAck<RoomSessionAck>(cara2, 'room:reconnect', {
    code,
    playerId: caraJoined.playerId,
    reconnectToken: caraJoined.reconnectToken,
  })
  assert.ok(reconnected.ok)
  assert.equal(reconnected.room.skribbl?.wordHint, maskWord(chosen.label))
  await reWatch

  await new Promise(r => setTimeout(r, 270))
  const cara2Live = waitFor<DrawingLiveEvent>(cara2, 'drawing:live', d => d.strokes[0].points[0] === 35)
  assert.ok((await emitAck(ari, 'drawing:share', { round: 1, strokes: ink(35) })).ok)
  assert.equal((await cara2Live).strokes[0].points[0], 35)

  // Cara solves -> Turn 1 ends, Ari receives drawing:watched { watched: false }, then Turn 2 starts with Ben!
  const ariStopWatch = waitFor<DrawingWatchedEvent>(ari, 'drawing:watched', e => !e.watched)
  const benOffersReady = waitFor<PrivatePlayerState>(ben, 'player:private', p => Boolean(p.offers))
  const caraSolvedAck = await emitAck<ChatSendAck>(cara2, 'chat:send', { text: chosen.label })
  assert.ok(caraSolvedAck.ok && caraSolvedAck.outcome === 'correct')
  await ariStopWatch
  assert.equal(ariWatched.at(-1)?.watched, false)

  // Turn 2 starts (still round 1) -> Ben selects word -> Ben receives drawing:watched { watched: true }!
  await benOffersReady
  const benWatchStart = waitFor<DrawingWatchedEvent>(ben, 'drawing:watched', e => e.watched)
  assert.ok((await emitAck(ben, 'word:select', { round: 1, categoryId: benPriv!.offers![0].id })).ok)
  await benWatchStart
  assert.equal(benWatched.at(-1)?.watched, true)

  // Verify category label integrity wasn't disturbed.
  assert.equal(categories.length, 345)
})
