import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  checkName, checkCode, startBlocker, rankRound, rankFinal, lobbySlots, isValidChoice,
} from '../apps/web/src/pages/logic.ts'
import { sampleRoom, sampleOffers } from '../apps/web/src/networking/fixtures.ts'

test('names are trimmed and limited to 1–24 visible characters', () => {
  assert.deepEqual(checkName('  Ari  '), { ok: true, value: 'Ari' })
  assert.equal(checkName('').ok, false)
  assert.equal(checkName('   ').ok, false)
  assert.equal(checkName('a'.repeat(24)).ok, true)
  assert.equal(checkName('a'.repeat(25)).ok, false)
  assert.equal(checkName('bad\u0007name').ok, false)
})

test('room codes are trimmed, uppercased and must be 4–8 letters or numbers', () => {
  assert.deepEqual(checkCode(' ink4 '), { ok: true, value: 'INK4' })
  assert.equal(checkCode('').ok, false)
  assert.equal(checkCode('ab1').ok, false)
  assert.equal(checkCode('abcd1234').ok, true)
  assert.equal(checkCode('abcd12345').ok, false)
  assert.equal(checkCode('IN-K4').ok, false)
})

test('start is blocked for guests, fewer than two players and loading players', () => {
  const ready = (id: string) => ({ id, name: id, ready: true, loading: false })
  assert.equal(startBlocker({ isHost: true, players: [ready('a'), ready('b')] }), null)
  assert.match(startBlocker({ isHost: false, players: [ready('a'), ready('b')] })!, /host/i)
  assert.match(startBlocker({ isHost: true, players: [ready('a')] })!, /2 players/)
  assert.match(startBlocker({ isHost: true, players: [] })!, /2 players/)
  assert.match(startBlocker({ isHost: true,
    players: [ready('a'), { ...ready('b'), loading: true }] })!, /b is still loading/)
  assert.match(startBlocker({ isHost: true,
    players: [ready('a'), { ...ready('b'), ready: false }] })!, /b is not ready/)
})

test('lobby shows at least 8 slots and never hides extra players', () => {
  assert.equal(lobbySlots(2), 8)
  assert.equal(lobbySlots(0), 8)
  assert.equal(lobbySlots(11), 11)
})

test('round ranking sorts a copy, keeps ties and zero scores', () => {
  const players = [
    { playerId: 'z', name: 'Zed', roundPoints: 0, totalScore: 0 },
    { playerId: 'a', name: 'Ari', roundPoints: 300, totalScore: 450 },
    { playerId: 's', name: 'Sam', roundPoints: 450, totalScore: 450 },
  ]
  const before = structuredClone(players)
  const ranked = rankRound(players)
  assert.deepEqual(players, before)
  assert.deepEqual(ranked.map(p => [p.name, p.rank]), [['Ari', 1], ['Sam', 1], ['Zed', 3]])
  assert.deepEqual(rankRound([]), [])
})

test('final ranking keeps equal ranks for ties', () => {
  const ranked = rankFinal(sampleRoom.players)
  assert.deepEqual(ranked.map(p => p.rank), [1, 1])
  assert.notEqual(ranked, sampleRoom.players)
})

test('only bundled labels with matching ids are valid choices', () => {
  for (const choice of sampleOffers) assert.equal(isValidChoice(choice), true)
  assert.equal(isValidChoice({ id: 0, label: 'belt' }), false)
  assert.equal(isValidChoice({ id: 344, label: 'nope' }), false)
  assert.equal(isValidChoice({ id: 345, label: 'x' }), false)
  assert.equal(isValidChoice({ id: -1, label: 'x' }), false)
})
