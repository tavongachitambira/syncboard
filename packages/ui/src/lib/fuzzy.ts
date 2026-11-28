/**
 * Fuzzy SUBSEQUENCE matching (Command Palette): "stg" finds Settings, Storage and Staging.
 * Every query character must appear in order, not next to each other. The best alignment is
 * chosen by dynamic programming, so the highlighted letters are the ones that scored.
 *
 * Scoring favours: letters at the start of a word (after space - _ . / : or a camelCase
 * hump), letters that are consecutive, matches near the start, and shorter text.
 */
export type FuzzyMatch = { score: number; indices: number[] }

const NEG = -1e9

function isBoundary(text: string, index: number): boolean {
  if (index === 0) return true
  const prev = text.charAt(index - 1)
  const cur = text.charAt(index)
  if (/[\s\-_./:#]/.test(prev)) return true
  const prevIsLower = prev === prev.toLowerCase() && prev !== prev.toUpperCase()
  return prevIsLower && cur !== cur.toLowerCase()
}

export function fuzzyMatch(query: string, text: string): FuzzyMatch | null {
  const q = query.toLowerCase().replace(/\s+/g, "")
  if (q.length === 0) return { score: 0, indices: [] }
  const t = text.toLowerCase()
  const n = t.length
  const m = q.length
  if (m > n) return null

  // Cheap rejection first: is it a subsequence at all?
  let probe = 0
  for (let j = 0; j < n && probe < m; j++) {
    if (t.charAt(j) === q.charAt(probe)) probe += 1
  }
  if (probe < m) return null

  const score = new Float64Array(m * n).fill(NEG)
  const from = new Int32Array(m * n).fill(-1)

  for (let i = 0; i < m; i++) {
    for (let j = i; j < n; j++) {
      if (t.charAt(j) !== q.charAt(i)) continue
      const bonus = isBoundary(text, j) ? 8 : 0
      if (i === 0) {
        score[j] = 1 + bonus - Math.min(j, 8) * 0.5
        continue
      }
      let best = NEG
      let arg = -1
      for (let k = i - 1; k < j; k++) {
        const prev = score[(i - 1) * n + k] ?? NEG
        if (prev <= NEG) continue
        const next = prev + (k === j - 1 ? 6 : -Math.min(j - k - 1, 6) * 0.75)
        if (next > best) {
          best = next
          arg = k
        }
      }
      if (arg >= 0) {
        score[i * n + j] = best + 1 + bonus
        from[i * n + j] = arg
      }
    }
  }

  let end = -1
  let top = NEG
  for (let j = m - 1; j < n; j++) {
    const value = score[(m - 1) * n + j] ?? NEG
    if (value > top) {
      top = value
      end = j
    }
  }
  if (end < 0) return null

  const indices = new Array<number>(m).fill(0)
  let j = end
  for (let i = m - 1; i >= 0; i--) {
    indices[i] = j
    j = from[i * n + j] ?? -1
  }
  return { score: top - n * 0.05, indices }
}

/** Splits text into runs so matched letters can be wrapped (bold), not only coloured. */
export function highlightParts(
  text: string,
  indices: readonly number[]
): Array<{ text: string; match: boolean }> {
  if (indices.length === 0) return [{ text, match: false }]
  const hit = new Set(indices)
  const parts: Array<{ text: string; match: boolean }> = []
  let buffer = ""
  let mode = hit.has(0)
  for (let i = 0; i < text.length; i++) {
    const match = hit.has(i)
    if (match !== mode) {
      parts.push({ text: buffer, match: mode })
      buffer = ""
      mode = match
    }
    buffer += text.charAt(i)
  }
  parts.push({ text: buffer, match: mode })
  return parts
}
