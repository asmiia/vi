import type { Track } from '../types'

export const fold = (s: string) => s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

const MOD = /\b(slowed|reverb|sped ?up|speed ?up|nightcore|8d|type ?beat|karaoke|instrumental|tribute|cover|bass ?boosted|1 ?hour|10 ?hours?)\b/i
const JUNK = /\b\d+\s*(hours?|hrs?)\b|\b(playlist|compilation|mix) of\b/i
const artists = (a: string) => a.split(/\s*(?:,|&|\bx\b|\bfeat\.?|\bft\.?|\bwith\b)\s*/i).map(fold).filter(Boolean)

export function rank(tracks: Track[], query: string): Track[] {
  const q = fold(query)
  if (!q) return tracks
  const words = q.split(' ').filter((w) => w.length > 1)
  const askedMod = MOD.test(query)
  const byArtist = (t: Track) => artists(t.artist).some((a) => a === q)

  const artistQuery = tracks.filter(byArtist).length >= 3
  const scored = tracks
    .filter((t) => JUNK.test(query) || !JUNK.test(t.title))
    .map((t, i) => {
      const title = fold(t.title), all = `${fold(t.artist)} ${title}`
      const mine = byArtist(t) || artists(t.artist).some((a) => a.length > 2 && q.includes(a))
      let s = 0
      if (artistQuery) s += byArtist(t) ? 160 : mine ? 60 : -130
      else {
        if (title === q) s += 170
        else if (title.includes(q)) s += 110
        if (mine) s += 100
        s += words.length ? (words.filter((w) => all.includes(w)).length / words.length) * 90 : 0
      }
      if (!askedMod && MOD.test(t.title)) s -= 110
      if (t.art) s += 10
      return { t, s: s - Math.min(i, 40) * 1.5 }
    })
  return scored.sort((a, b) => b.s - a.s).map((x) => x.t)
}
