/** Indices into the built-in hat, expression and colour sets. */
export type Look = [hat: number, face: number, color: number]
export const lookCounts = [4, 3, 6] as const

export function isLook(value: unknown): value is Look {
  return Array.isArray(value) && value.length === lookCounts.length &&
    lookCounts.every((count, i) => Number.isInteger(value[i]) && value[i] >= 0 && value[i] < count)
}
