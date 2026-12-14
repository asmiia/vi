import type { Track } from '../types'
import { mainArtist } from './store'

const PREFER = ['spotify', 'apple', 'local', 'youtube', 'soundcloud']

const norm = (s: string) => s.toLowerCase().replace(/[([]\s*(?:feat|ft|with)\b[^)\]]*[)\]]/g, '').replace(/\s-\s*topic$/, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

export function dedupe(tracks: Track[], first?: string): Track[] {
  const order = first ? [first, ...PREFER.filter((p) => p !== first)] : PREFER
  const rank = (t: Track) => { const i = order.indexOf(t.provider); return i < 0 ? order.length : i }
  const kept: Track[] = []
  for (const t of [...tracks].sort((a, b) => rank(a) - rank(b))) {
    const k = norm(t.title) + '|' + norm(mainArtist(t.artist))
    const dup = kept.some((x) => norm(x.title) + '|' + norm(mainArtist(x.artist)) === k && (!x.durationMs || !t.durationMs || Math.abs(x.durationMs - t.durationMs) <= 4000))
    if (!dup) kept.push(t)
  }
  const keep = new Set(kept)
  return tracks.filter((t) => keep.has(t))
}
