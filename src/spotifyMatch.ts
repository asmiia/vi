import type { Track } from './types'
import { mainArtist } from './store'

const norm = (s: string) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/\s*[(\[]\s*(feat|ft|with)\b[^)\]]*[)\]]/g, '')
    .replace(/\s-\s*topic$/, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()

/**
 * The YouTube copy of a Spotify song, or undefined. Strict on purpose: same title (after dropping "(feat. ...)"), the same main artist
 * and a length within 2.5 s. A remix, a sped-up upload or a live cut differs in title or length and is never picked.
 */
export function pickMatch(t: Track, candidates: Track[]): Track | undefined {
  const title = norm(t.title)
  const artist = norm(mainArtist(t.artist))
  let best: Track | undefined
  let bestDiff = Infinity
  for (const c of candidates) {
    if (c.provider !== 'youtube' || norm(c.title) !== title) continue
    if (!artist || !norm(c.artist).includes(artist)) continue
    const diff = t.durationMs && c.durationMs ? Math.abs(t.durationMs - c.durationMs) : 0
    if (diff > 2500) continue
    if (diff < bestDiff) { best = c; bestDiff = diff }
  }
  return best
}

const KEY = 'vinyl.spmatch'
const memo = new Map<string, Track | null>()
try { for (const [k, v] of Object.entries(JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, Track>)) memo.set(k, v) } catch { /* no saved matches */ }
const saveMemo = () => {
  const hits = [...memo.entries()].filter(([, v]) => v).slice(-600)
  try { localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(hits))) } catch { /* storage blocked */ }
}

/** Looks the song up on YouTube Music once, remembers the answer (also across restarts). Misses are remembered for this session only. */
export async function matchOnYouTube(t: Track, search: (q: string) => Promise<Track[]>): Promise<Track | null> {
  const k = t.id
  if (memo.has(k)) return memo.get(k)!
  let found: Track | undefined
  try { found = pickMatch(t, await search(`${mainArtist(t.artist)} ${t.title}`)) } catch { return null } // offline / blocked: try again next time
  memo.set(k, found ?? null)
  if (found) saveMemo()
  return found ?? null
}
