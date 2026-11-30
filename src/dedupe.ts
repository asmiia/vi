import type { Track } from './types'
import { mainArtist } from './store'

const PREFER = ['spotify', 'apple', 'local', 'youtube', 'soundcloud'] // when several sources have the same song, keep the first of these

const norm = (s: string) => s.toLowerCase().replace(/[([]\s*(?:feat|ft|with)\b[^)\]]*[)\]]/g, '').replace(/\s-\s*topic$/, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

/** Same song from different sources = same title, same main artist and (nearly) the same length. "Sped up" or "slowed" versions differ in title and length, so they stay. */
export function dedupe(tracks: Track[]): Track[] {
  const rank = (t: Track) => { const i = PREFER.indexOf(t.provider); return i < 0 ? PREFER.length : i }
  const kept: Track[] = []
  for (const t of [...tracks].sort((a, b) => rank(a) - rank(b))) {
    const k = norm(t.title) + '|' + norm(mainArtist(t.artist))
    const dup = kept.some((x) => norm(x.title) + '|' + norm(mainArtist(x.artist)) === k && (!x.durationMs || !t.durationMs || Math.abs(x.durationMs - t.durationMs) <= 4000))
    if (!dup) kept.push(t)
  }
  const keep = new Set(kept)
  return tracks.filter((t) => keep.has(t)) // original order (relevance) preserved
}
