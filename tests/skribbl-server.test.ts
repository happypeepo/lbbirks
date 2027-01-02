import test from 'node:test'
import assert from 'node:assert/strict'
import { MultiplayerEngine, type Audience } from '../apps/server/src/engine.ts'
import type { AckResult, ChatMessageEvent } from '../packages/shared/protocol.ts'
import type { PrivatePlayerState } from '../packages/shared/state.ts'

const CHOOSE = 5_000
const DRAW = 60_000
const RESULTS = 7_000
const GRACE = 30_000
const codeOf = (res: AckResult<object>) => (res.ok ? 'ok' : res.code)

/** Players p1, p2… sit on sockets s1, s2… with no AI loaded, and p1 is choosing a word. */
function startMatch(count: number, roundCount = 1, countdownMs = 0) {
  let now = 1_000_000
  let timers: { at: number; fn: () => void }[] = []
  const chat: [string, ChatMessageEvent][] = []
  const audiences: [string, Audience][] = []
  const seats = new Map<string, PrivatePlayerState>()
  const engineOptions = {
    clock: {
      now: () => now,
      setTimeout: (fn: () => void, ms: number) => {
        const timer = { at: now + ms, fn }
        timers.push(timer)
        return timer
      },
      clearTimeout: (handle: unknown) => void (timers = timers.filter(t => t !== handle)),
    },
    disconnectGraceMs: GRACE,
    hooks: {
      onChatMessage: (event: ChatMessageEvent) => void chat.push(['all', event]),
      onPlayerChatMessage: (socketId: string, event: ChatMessageEvent) => void chat.push([socketId, event]),
      onAudience: (socketId: string, audience: Audience) => void audiences.push([socketId, audience]),
      onPlayerPrivate: (socketId: string, s: PrivatePlayerState) => void seats.set(socketId, s),
    },
  }
  const engine = new MultiplayerEngine(engineOptions)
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
  const created = engine.createRoom('s1', 'P1', {
    mode: 'skribbl', roundCount, countdownMs, wordSelectionMs: CHOOSE, roundDurationSec: DRAW / 1000, roundResultsMs: RESULTS,
  })
  assert.ok(created.ok)
  const code = created.room.code
  const tokens = [created.reconnectToken]
  for (let i = 2; i <= count; i++) {
    const joined = engine.joinRoom(`s${i}`, code, `P${i}`)
    assert.ok(joined.ok)
    tokens.push(joined.reconnectToken)
  }
  assert.ok(engine.startMatch('s1').ok, 'starts without anyone loading the AI')
  const room = () => engine.getRoomState(code)!
  /** The drawer picks their first word; returns it. */
  const pick = (socketId: string) => {
    const word = seats.get(socketId)!.offers![0]
    assert.ok(engine.selectWord(socketId, { round: room().round, categoryId: word.id }).ok)
    return word
  }
  const say = (socketId: string, text: string) => {
    const res = engine.sendChat(socketId, { text })
    assert.ok(res.ok)
    return res
  }
  const heard = () => chat.splice(0).map(([to, e]) => `${to} ${e.kind}: ${e.text}`)
  return { engine, engineOptions, code, tokens, advance, room, pick, say, heard, seats, audiences }
}

test('everyone draws once a round, only the drawer gets words, and the match ends after the last turn', () => {
  const game = startMatch(3, 2)
  const drew: string[] = []
  for (let turn = 1; turn <= 6; turn++) {
    const { phase, round, skribbl } = game.room()
    assert.equal(phase, 'WORD_SELECTION')
    assert.deepEqual([round, skribbl!.turn, skribbl!.totalTurns], [Math.ceil(turn / 3), ((turn - 1) % 3) + 1, 3])
    const drawer = skribbl!.drawerId!
    drew.push(drawer)
    for (const i of [1, 2, 3]) assert.equal(Boolean(game.seats.get(`s${i}`)!.offers), drawer === `p${i}`)
    game.advance(CHOOSE) // Nobody picks, so the server does.
    assert.equal(game.room().phase, 'DRAWING')
    game.advance(DRAW)
    assert.equal(game.room().skribbl!.nextDrawerId, turn === 6 ? null : `p${(turn % 3) + 1}`)
    game.advance(RESULTS)
  }
  assert.deepEqual(drew, ['p1', 'p2', 'p3', 'p1', 'p2', 'p3'])
  assert.equal(game.room().phase, 'GAME_RESULTS')
})

test('only the drawer may pick, and AI guesses are refused', () => {
  const game = startMatch(2)
  const word = game.seats.get('s1')!.offers![0]
  assert.equal(codeOf(game.engine.selectWord('s2', { round: 1, categoryId: word.id })), 'INVALID_CHOICE')
  game.pick('s1')
  assert.equal(codeOf(game.engine.submitGuess('s2', { round: 1, tick: 1, categoryId: word.id, confidence: 1 })), 'INVALID_PHASE')
})

test('a right guess scores guesser and drawer without telling anyone the word; the last one ends the turn', () => {
  const game = startMatch(3)
  const { label } = game.pick('s1')
  game.heard()
  assert.deepEqual(game.say('s2', ` ${label.toUpperCase()} `), { ok: true, outcome: 'correct', points: 500 })
  assert.deepEqual(game.heard(), ['all correct: P2 guessed the word!'])
  assert.equal(JSON.stringify(game.room()).includes(`"${label}"`), false, 'the word stays out of the public room')
  assert.equal(game.room().phase, 'DRAWING')
  game.advance(DRAW / 2)
  assert.equal(game.say('s3', label).points, 300)
  assert.deepEqual(game.room().players.map(p => p.score), [350, 500, 300])
  assert.deepEqual([game.room().phase, game.room().roundSummary!.endedReason], ['ROUND_RESULTS', 'all_solved'])
  assert.equal(game.room().roundSummary!.word!.label, label)
})

test('close guesses and spoilers stay private; wrong guesses are for everyone', () => {
  const game = startMatch(4)
  // Close guesses need a word of four letters or more.
  const offers = game.seats.get('s1')!.offers!
  const word = offers.find(o => o.label.length >= 4)!
  assert.ok(game.engine.selectWord('s1', { round: 1, categoryId: word.id }).ok)
  game.heard()
  assert.equal(game.say('s2', 'zzzzzz').outcome, 'chat')
  assert.equal(game.say('s2', `${word.label}x`).outcome, 'close')
  assert.equal(game.say('s1', `it is ${word.label}`).outcome, 'blocked')
  assert.equal(game.say('s3', word.label).outcome, 'correct')
  assert.equal(game.say('s3', word.label).outcome, 'blocked')
  assert.equal(game.say('s3', 'nice one').outcome, 'chat')
  assert.deepEqual(game.heard(), [
    'all chat: zzzzzz',
    `s2 close: '${word.label}x' is close!`,
    "s1 system: You can't share the secret word in chat.",
    'all correct: P3 guessed the word!',
    "s3 system: You can't share the secret word in chat.",
    's1 chat: nice one',
    's3 chat: nice one',
  ])
})

test('before the drawing starts, a guesser who types the word is not told so', () => {
  const game = startMatch(2, 1, 3_000)
  const { label } = game.pick('s1')
  assert.equal(game.room().phase, 'COUNTDOWN')
  assert.equal(game.say('s2', label).outcome, 'chat')
  assert.equal(game.say('s1', label).outcome, 'blocked')
})

test('letters appear over time and never the whole word', () => {
  const game = startMatch(2)
  const { label } = game.pick('s1')
  const blanks = () => [...game.room().skribbl!.wordHint!].filter(c => c === '_').length
  const before = blanks()
  assert.equal(before, label.replace(/[ -]/g, '').length)
  game.advance(DRAW - 1)
  assert.ok(blanks() >= before / 2)
  if (label.length >= 3) assert.ok(blanks() < before)
  game.advance(1)
  assert.equal(game.room().skribbl!.wordHint, label)
})

test('a dropped connection costs nobody their turn or the match', () => {
  const game = startMatch(2)
  game.pick('s1')
  game.advance(DRAW)
  game.engine.handleDisconnect('s2') // p2 draws next, and is back two seconds later.
  assert.equal(game.room().skribbl!.nextDrawerId, 'p2')
  game.advance(RESULTS)
  assert.deepEqual([game.room().phase, game.room().skribbl!.drawerId], ['WORD_SELECTION', 'p2'])
  assert.ok(game.engine.reconnectPlayer('s2b', game.code, 'p2', game.tokens[1]).ok)
  assert.ok(game.seats.get('s2b')!.offers, 'the words are waiting')
  game.pick('s2b')
  game.engine.handleDisconnect('s1') // The only guesser drops out for a moment.
  game.advance(2_000)
  assert.equal(game.room().phase, 'DRAWING')
  assert.ok(game.engine.reconnectPlayer('s1b', game.code, 'p1', game.tokens[0]).ok)
  assert.deepEqual(game.audiences.at(-1), ['s2b', { playerId: 'p2', round: 1, watchers: ['s1b'] }])
})

test('a drawer who leaves or stays away ends the turn, and a lone player ends the match', () => {
  const game = startMatch(4)
  game.pick('s1')
  game.engine.leaveRoom('s1')
  assert.deepEqual([game.room().phase, game.room().roundSummary!.endedReason], ['ROUND_RESULTS', 'drawer_left'])
  game.advance(RESULTS)
  game.pick('s2')
  game.engine.handleDisconnect('s2')
  game.advance(GRACE - 1)
  assert.equal(game.room().phase, 'DRAWING')
  game.advance(1)
  assert.deepEqual([game.room().phase, game.room().roundSummary!.endedReason], ['ROUND_RESULTS', 'drawer_left'])
  game.advance(RESULTS)
  assert.equal(game.room().skribbl!.drawerId, 'p3')
  game.engine.leaveRoom('s4')
  assert.equal(game.room().phase, 'GAME_RESULTS')
})

test('a room carried over as JSON goes on revealing letters and taking guesses', () => {
  const game = startMatch(2)
  const word = game.pick('s1')
  const saved = JSON.parse(JSON.stringify(game.engine.exportRooms()[0]))
  game.engine.dispose()
  const other = new MultiplayerEngine(game.engineOptions)
  other.importRoom(saved)
  game.advance(DRAW - 1)
  const { wordHint } = other.getRoomState(game.code)!.skribbl!
  assert.notEqual(wordHint!.replace(/[ _-]/g, ''), word.label.length >= 3 ? '' : 'letters')
  const res = other.sendChat('s2', { text: word.label })
  assert.equal(res.ok && res.outcome, 'correct')
  assert.equal(other.getRoomState(game.code)!.phase, 'ROUND_RESULTS')
})
