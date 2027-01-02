export const MAX_CHAT_LENGTH = 100
export const SKRIBBL_MAX_DRAWER_POINTS = 350

export type HintReveal = {
  /** Absolute server timestamp (ms) when this letter reveals. */
  at: number
  /** Character index inside the target word. */
  index: number
}

export type SkribblGuessResult = 'exact' | 'close' | 'miss'

export function isHintLetter(char: string): boolean {
  return char !== ' ' && char !== '-'
}

export function revealableIndices(word: string): number[] {
  const indices: number[] = []
  for (let i = 0; i < word.length; i++) {
    if (isHintLetter(word[i])) indices.push(i)
  }
  return indices
}

/** Never reveals half or more of a word's letters, so the full word is never given away. */
export function maxHintReveals(word: string): number {
  const count = revealableIndices(word).length
  return Math.max(0, Math.floor((count - 1) / 2))
}

/**
 * 1-to-1 character mask preserving spaces and hyphens, e.g. "hot dog" -> "___ ___".
 * Use `formatWordHint` when rendering spaced plain text.
 */
export function maskWord(word: string, revealedIndices: ReadonlySet<number> | readonly number[] = []): string {
  const revealed = revealedIndices instanceof Set ? revealedIndices : new Set(revealedIndices)
  let out = ''
  for (let i = 0; i < word.length; i++) {
    const ch = word[i]
    out += !isHintLetter(ch) || revealed.has(i) ? ch : '_'
  }
  return out
}

/** Formats a 1-to-1 mask like "___ d__" into spaced blanks "_ _ _   d _ _". */
export function formatWordHint(mask: string): string {
  if (!mask) return ''
  return mask
    .split(' ')
    .map(part => part.split('').join(' '))
    .join('   ')
}

/** Letter count per space-separated word segment (ignoring hyphens), matching `mask.split(' ')`. */
export function wordHintLengths(wordOrMask: string): number[] {
  if (!wordOrMask) return []
  return wordOrMask
    .split(' ')
    .map(part => {
      let count = 0
      for (let i = 0; i < part.length; i++) {
        if (isHintLetter(part[i])) count++
      }
      return count
    })
    .filter(count => count > 0)
}

/** Builds a JSON-serializable, strictly increasing schedule of progressive letter reveals. */
export function buildHintSchedule(
  word: string,
  roundStartAt: number,
  durationMs: number,
  rng: () => number = Math.random
): HintReveal[] {
  if (!Number.isFinite(roundStartAt) || !Number.isFinite(durationMs) || durationMs <= 0) return []
  const candidates = revealableIndices(word)
  const cap = maxHintReveals(word)
  const steps = Math.min(cap, Math.ceil(candidates.length / 4))
  if (steps <= 0) return []

  for (let i = 0; i < steps; i++) {
    const swap = i + Math.floor(rng() * (candidates.length - i))
    const chosen = candidates[swap]
    candidates[swap] = candidates[i]
    candidates[i] = chosen
  }

  const startFrac = steps === 1 ? 0.5 : steps === 2 ? 0.4 : 0.35
  const endFrac = steps === 2 ? 0.75 : 0.8
  const schedule: HintReveal[] = []
  for (let i = 0; i < steps; i++) {
    const frac = steps === 1 ? startFrac : startFrac + (i / (steps - 1)) * (endFrac - startFrac)
    schedule.push({
      at: roundStartAt + Math.round(durationMs * frac),
      index: candidates[i],
    })
  }
  return schedule
}

export function normalizeGuess(text: string): string {
  return text.trim().toLowerCase().replace(/\s+/g, ' ')
}

export function levenshtein(a: string, b: string): number {
  if (a === b) return 0
  if (a.length === 0) return b.length
  if (b.length === 0) return a.length
  const [short, long] = a.length <= b.length ? [a, b] : [b, a]
  let prev = new Array<number>(short.length + 1)
  let curr = new Array<number>(short.length + 1)
  for (let j = 0; j <= short.length; j++) prev[j] = j

  for (let i = 1; i <= long.length; i++) {
    curr[0] = i
    const li = long.charCodeAt(i - 1)
    for (let j = 1; j <= short.length; j++) {
      const cost = li === short.charCodeAt(j - 1) ? 0 : 1
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost)
    }
    const tmp = prev
    prev = curr
    curr = tmp
  }
  return prev[short.length]
}

export function evaluateSkribblGuess(guess: string, target: string): SkribblGuessResult {
  const g = normalizeGuess(guess)
  const t = normalizeGuess(target)
  if (!g || !t) return 'miss'
  if (g === t) return 'exact'
  if (t.length >= 4 && Math.abs(g.length - t.length) <= 1 && levenshtein(g, t) === 1) return 'close'
  return 'miss'
}

/** True if a drawer or already-solved player's chat message would spoil the secret word. */
export function containsSpoiler(text: string, target: string): boolean {
  const g = normalizeGuess(text)
  const t = normalizeGuess(target)
  if (!g || !t) return false
  if (evaluateSkribblGuess(g, t) !== 'miss') return true

  const escaped = t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  if (new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, 'i').test(g)) return true

  // Catches spaced/punctuated/unhyphenated spellings like "a-p-p-l-e", "hotdog", "tshirt".
  const compactGuess = g.replace(/[^a-z0-9]/g, '')
  const compactTarget = t.replace(/[^a-z0-9]/g, '')
  return compactTarget.length > 0 && compactGuess === compactTarget
}

/** Speed-based guesser score matching Classic's 100..500 point range. */
export function skribblGuesserPoints(remainingMs: number, durationMs: number): number {
  if (!Number.isFinite(remainingMs) || !Number.isFinite(durationMs) || durationMs <= 0) return 0
  const ratio = Math.min(1, Math.max(0, remainingMs / durationMs))
  return 100 + Math.round(400 * ratio)
}

/** Cumulative drawer score scaled by fraction of guessers who solved (0..350 across 2–32 players). */
export function skribblDrawerPoints(solvedGuessers: number, totalGuessers: number): number {
  if (!Number.isFinite(solvedGuessers) || !Number.isFinite(totalGuessers) || totalGuessers <= 0 || solvedGuessers <= 0) {
    return 0
  }
  const solved = Math.min(solvedGuessers, totalGuessers)
  return Math.round(SKRIBBL_MAX_DRAWER_POINTS * (solved / totalGuessers))
}

/** Incremental drawer bonus awarded when another guesser solves the word. */
export function skribblDrawerBonusDelta(prevSolved: number, nextSolved: number, totalGuessers: number): number {
  return Math.max(0, skribblDrawerPoints(nextSolved, totalGuessers) - skribblDrawerPoints(prevSolved, totalGuessers))
}
