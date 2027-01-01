export type BoardGuess = {
  label: string
  confidence: number
  tick: number
}

export type BoardRoundStatus = 'waiting' | 'drawing' | 'finished'

export function formatRemainingTime(remainingMs: number | null | undefined): string {
  if (remainingMs == null || !Number.isFinite(remainingMs)) return '—'
  const totalSeconds = Math.ceil(Math.max(0, remainingMs) / 1000)
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
}

export function removeConsecutiveGuessDuplicates(
  guesses: readonly BoardGuess[],
): BoardGuess[] {
  const visible: BoardGuess[] = []
  let previousLabel: string | null = null

  for (const guess of guesses) {
    const label = guess.label.trim()
    if (!label) continue
    const normalizedLabel = label.toLowerCase()
    if (normalizedLabel === previousLabel) continue
    visible.push({ ...guess, label })
    previousLabel = normalizedLabel
  }

  return visible
}
