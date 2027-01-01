import test from 'node:test'
import assert from 'node:assert/strict'
import { categories } from '../packages/shared/game.ts'
import {
  validateChatSend,
  validatePartialSettings,
  validateRoomCreate,
} from '../packages/shared/protocol.ts'
import { sortLeaderboard } from '../packages/shared/scoring.ts'
import {
  buildHintSchedule,
  containsSpoiler,
  evaluateSkribblGuess,
  formatWordHint,
  levenshtein,
  maskWord,
  MAX_CHAT_LENGTH,
  maxHintReveals,
  normalizeGuess,
  revealableIndices,
  skribblDrawerBonusDelta,
  skribblDrawerPoints,
  skribblGuesserPoints,
  wordHintLengths,
} from '../packages/shared/skribbl.ts'
import {
  GAME_MODE_LABELS,
  GAME_MODES,
  modeRequiresAi,
  roundDurationForRound,
  DEFAULT_MATCH_SETTINGS,
} from '../packages/shared/state.ts'

function seededRng(seed = 42): () => number {
  let state = seed >>> 0
  return () => {
    state = (1664525 * state + 1013904223) >>> 0
    return state / 0x100000000
  }
}

test('skribbl mode registration, labels, AI requirement, and settings validation', () => {
  assert.ok(GAME_MODES.includes('skribbl'))
  assert.equal(GAME_MODE_LABELS.skribbl, 'Skribbl')
  assert.equal(modeRequiresAi('skribbl'), false)
  assert.equal(modeRequiresAi('classic'), true)
  assert.equal(modeRequiresAi('time_attack'), true)
  assert.equal(modeRequiresAi('one_stroke'), true)
  assert.equal(modeRequiresAi('battle_royale'), true)

  assert.equal(validatePartialSettings({ mode: 'skribbl' }).ok, true)
  assert.equal(validateRoomCreate({ name: 'Ari', settings: { mode: 'skribbl', roundCount: 3 } }).ok, true)
  assert.equal(
    roundDurationForRound({ ...DEFAULT_MATCH_SETTINGS, mode: 'skribbl', roundDurationSec: 80 }, 3),
    80
  )
})

test('validateChatSend enforces length, visible chars, and strict payload shape', () => {
  assert.deepEqual(validateChatSend({ text: '  hot dog  ' }), { ok: true, value: { text: 'hot dog' } })
  assert.equal(validateChatSend({ text: '' }).ok, false)
  assert.equal(validateChatSend({ text: '   ' }).ok, false)
  assert.equal(validateChatSend({ text: 'a'.repeat(MAX_CHAT_LENGTH) }).ok, true)
  assert.equal(validateChatSend({ text: 'a'.repeat(MAX_CHAT_LENGTH + 1) }).ok, false)
  assert.equal(validateChatSend({ text: 'line1\nline2' }).ok, false)
  assert.equal(validateChatSend({ text: 'hello\u0000world' }).ok, false)
  assert.equal(validateChatSend({ text: 'hi', extra: 1 }).ok, false)
  assert.equal(validateChatSend(null).ok, false)
  assert.equal(validateChatSend({ text: 123 }).ok, false)
})

test('word masking, formatting, and letter counts preserve spaces and hyphens across all 345 categories', () => {
  assert.equal(maskWord('apple'), '_____')
  assert.equal(maskWord('apple', [0, 3]), 'a__l_')
  assert.equal(maskWord('hot dog'), '___ ___')
  assert.equal(maskWord('hot dog', [4]), '___ d__')
  assert.equal(maskWord('teddy-bear', [0, 6]), 't____-b___')
  assert.equal(maskWord('The Mona Lisa', [4]), '___ M___ ____')
  assert.equal(maskWord(''), '')

  assert.equal(formatWordHint('___ ___'), '_ _ _   _ _ _')
  assert.equal(formatWordHint('h__ d__'), 'h _ _   d _ _')
  assert.equal(formatWordHint('t____-____'), 't _ _ _ _ - _ _ _ _')
  assert.equal(formatWordHint(''), '')

  assert.deepEqual(wordHintLengths('apple'), [5])
  assert.deepEqual(wordHintLengths('hot dog'), [3, 3])
  assert.deepEqual(wordHintLengths('___ ___'), [3, 3])
  assert.deepEqual(wordHintLengths('t-shirt'), [6])
  assert.deepEqual(wordHintLengths('teddy-bear'), [9])
  assert.deepEqual(wordHintLengths('The Great Wall of China'), [3, 5, 4, 2, 5])
  assert.deepEqual(wordHintLengths(''), [])

  // Every bundled category must mask to same length and never reveal all letters.
  for (const word of categories) {
    const masked = maskWord(word)
    assert.equal(masked.length, word.length)
    assert.equal(wordHintLengths(masked).reduce((a, b) => a + b, 0), revealableIndices(word).length)
    assert.ok(maxHintReveals(word) < revealableIndices(word).length, `maxHintReveals must stay below letter count for ${word}`)
  }
})

test('buildHintSchedule produces deterministic, valid, strictly increasing reveals and never reveals full word', () => {
  assert.deepEqual(buildHintSchedule('', 1000, 60_000), [])
  assert.deepEqual(buildHintSchedule('a', 1000, 60_000), [])
  assert.deepEqual(buildHintSchedule('hi', 1000, 60_000), [])
  assert.deepEqual(buildHintSchedule('apple', 1000, 0), [])

  const short = buildHintSchedule('cat', 1000, 60_000, seededRng(1))
  assert.equal(short.length, 1)
  assert.equal(short[0].at, 31_000)

  for (const word of categories) {
    const start = 10_000
    const duration = 60_000
    const schedule = buildHintSchedule(word, start, duration, seededRng(7))
    const letterCount = revealableIndices(word).length
    assert.ok(schedule.length <= maxHintReveals(word))
    assert.ok(schedule.length < letterCount)

    const seen = new Set<number>()
    let prevAt = start
    for (const reveal of schedule) {
      assert.ok(reveal.at > prevAt && reveal.at < start + duration)
      assert.ok(!seen.has(reveal.index))
      assert.notEqual(word[reveal.index], ' ')
      assert.notEqual(word[reveal.index], '-')
      seen.add(reveal.index)
      prevAt = reveal.at
    }

    // Even after all scheduled hints fire, at least one underscore remains.
    const finalMask = maskWord(word, [...seen])
    assert.ok(finalMask.includes('_'), `full word leaked for ${word}: ${finalMask}`)
  }
})

test('normalizeGuess, levenshtein, and evaluateSkribblGuess handle exact, close, and short-word boundaries', () => {
  assert.equal(normalizeGuess('  The   Mona  Lisa '), 'the mona lisa')
  assert.equal(levenshtein('', ''), 0)
  assert.equal(levenshtein('cat', ''), 3)
  assert.equal(levenshtein('apple', 'apple'), 0)
  assert.equal(levenshtein('apple', 'aple'), 1)
  assert.equal(levenshtein('apple', 'apples'), 1)
  assert.equal(levenshtein('apple', 'apble'), 1)
  assert.equal(levenshtein('apple', 'aplep'), 2)

  // Exact match (case & whitespace insensitive)
  assert.equal(evaluateSkribblGuess('The Mona Lisa', 'The Mona Lisa'), 'exact')
  assert.equal(evaluateSkribblGuess('  the   mona lisa ', 'The Mona Lisa'), 'exact')
  assert.equal(evaluateSkribblGuess('T-SHIRT', 't-shirt'), 'exact')
  assert.equal(evaluateSkribblGuess('CAT', 'cat'), 'exact')

  // Close guess (Levenshtein 1 for words >= 4 chars)
  assert.equal(evaluateSkribblGuess('aple', 'apple'), 'close')
  assert.equal(evaluateSkribblGuess('apples', 'apple'), 'close')
  assert.equal(evaluateSkribblGuess('apble', 'apple'), 'close')
  assert.equal(evaluateSkribblGuess('teddy bear', 'teddy-bear'), 'close')
  assert.equal(evaluateSkribblGuess('pon', 'pond'), 'close')

  // Short words (< 4 chars) never trigger close guess
  assert.equal(evaluateSkribblGuess('car', 'cat'), 'miss')
  assert.equal(evaluateSkribblGuess('cats', 'cat'), 'miss')
  assert.equal(evaluateSkribblGuess('at', 'cat'), 'miss')
  assert.equal(evaluateSkribblGuess('bog', 'dog'), 'miss')

  // Distance >= 2 and empty inputs miss
  assert.equal(evaluateSkribblGuess('aplp', 'apple'), 'miss')
  assert.equal(evaluateSkribblGuess('', 'apple'), 'miss')
  assert.equal(evaluateSkribblGuess('   ', 'apple'), 'miss')
})

test('containsSpoiler blocks direct, embedded, close, and obfuscated spoilers without false positives', () => {
  assert.equal(containsSpoiler('apple', 'apple'), true)
  assert.equal(containsSpoiler('It is an APPLE!', 'apple'), true)
  assert.equal(containsSpoiler('aple', 'apple'), true)
  assert.equal(containsSpoiler('a-p-p-l-e', 'apple'), true)
  assert.equal(containsSpoiler('hotdog', 'hot dog'), true)
  assert.equal(containsSpoiler('tshirt', 't-shirt'), true)
  assert.equal(containsSpoiler('draw the mona lisa', 'The Mona Lisa'), true)

  // Normal chat containing short target as a substring of another word must NOT be flagged
  assert.equal(containsSpoiler('be careful!', 'car'), false)
  assert.equal(containsSpoiler('can you hear me?', 'ear'), false)
  assert.equal(containsSpoiler('scatter the dots', 'cat'), false)
  assert.equal(containsSpoiler('great drawing!', 'apple'), false)
  assert.equal(containsSpoiler('', 'apple'), false)
})

test('skribbl scoring rewards faster guessers and scales drawer bonuses across room sizes', () => {
  // Guesser scoring: 100..500
  assert.equal(skribblGuesserPoints(60_000, 60_000), 500)
  assert.equal(skribblGuesserPoints(30_000, 60_000), 300)
  assert.equal(skribblGuesserPoints(0, 60_000), 100)
  assert.equal(skribblGuesserPoints(-500, 60_000), 100)
  assert.equal(skribblGuesserPoints(70_000, 60_000), 500)
  assert.equal(skribblGuesserPoints(10_000, 0), 0)

  // Drawer scoring: 0..350 proportional to solved guessers
  assert.equal(skribblDrawerPoints(0, 3), 0)
  assert.equal(skribblDrawerPoints(1, 1), 350)
  assert.equal(skribblDrawerPoints(3, 3), 350)
  assert.equal(skribblDrawerPoints(31, 31), 350)
  assert.equal(skribblDrawerPoints(1, 0), 0)

  // Incremental drawer bonuses always sum to full 350 when all guessers solve
  for (const totalGuessers of [1, 2, 3, 7, 31]) {
    let sum = 0
    for (let s = 1; s <= totalGuessers; s++) {
      const delta = skribblDrawerBonusDelta(s - 1, s, totalGuessers)
      assert.ok(delta > 0)
      sum += delta
    }
    assert.equal(sum, 350)
  }

  // Leaderboard sorting in skribbl ranks by score with ties
  const ranked = sortLeaderboard(
    [
      { id: 'p1', name: 'Zed', score: 350 },
      { id: 'p2', name: 'Ari', score: 500 },
      { id: 'p3', name: 'Ben', score: 350 },
    ],
    'skribbl'
  )
  assert.deepEqual(
    ranked.map(p => [p.name, p.rank]),
    [
      ['Ari', 1],
      ['Ben', 2],
      ['Zed', 2],
    ]
  )
})
