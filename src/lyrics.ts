import type { Track } from './types'
import { trackKey } from './store'

// Lyrics from LRCLIB (https://lrclib.net): free, no key, synced (.lrc) when available.
export interface Line { t: number; text: string } // t in ms, -1 when the lyrics are not synced
export interface Lyrics { synced: boolean; lines: Line[] }

const API = 'https://lrclib.net/api'

/** "Song (Official Video) [HD] - Remastered 2011" -> "Song" */
export const cleanTitle = (t: string) =>
  t
    .replace(/[([][^)\]]*(official|video|audio|lyric|visuali[sz]er|remaster|hd|4k|explicit|feat|ft\.)[^)\]]*[)\]]/gi, '')
    .replace(/\s+-\s+(remaster(ed)?.*|\d{4}.*|official.*|lyrics?.*)$/i, '')
    .replace(/\s+(feat\.?|ft\.?)\s.*$/i, '')
    .replace(/\s{2,}/g, ' ')
    .trim()

export function parseLrc(lrc: string): Line[] {
  const out: Line[] = []
  for (const raw of lrc.split('\n')) {
    const stamps = [...raw.matchAll(/\[(\d+):(\d+(?:\.\d+)?)\]/g)]
    if (!stamps.length) continue
    const text = raw.replace(/\[[^\]]*\]/g, '').trim()
    for (const s of stamps) out.push({ t: Math.round((Number(s[1]) * 60 + Number(s[2])) * 1000), text })
  }
  return out.sort((a, b) => a.t - b.t)
}

interface Hit { trackName: string; artistName: string; duration: number; instrumental?: boolean; syncedLyrics?: string | null; plainLyrics?: string | null }

function toLyrics(h: Hit): Lyrics | null {
  if (h.syncedLyrics) {
    const lines = parseLrc(h.syncedLyrics)
    if (lines.length) return { synced: true, lines }
  }
  if (h.plainLyrics) return { synced: false, lines: h.plainLyrics.split('\n').map((text) => ({ t: -1, text })) }
  if (h.instrumental) return { synced: false, lines: [{ t: -1, text: '♪ Instrumental' }] }
  return null
}

async function fetchLyrics(t: Track): Promise<Lyrics | null> {
  const name = cleanTitle(t.title)
  const artist = t.artist.split(/,|&/)[0].trim()
  const secs = Math.round(t.durationMs / 1000)
  const q = (o: Record<string, string>) => new URLSearchParams(o).toString()
  try {
    const exact = await fetch(`${API}/get?${q({ track_name: name, artist_name: artist, ...(t.album ? { album_name: t.album } : {}), ...(secs ? { duration: String(secs) } : {}) })}`)
    if (exact.ok) {
      const l = toLyrics((await exact.json()) as Hit)
      if (l) return l
    }
    const res = await fetch(`${API}/search?${q({ track_name: name, artist_name: artist })}`)
    if (!res.ok) return null
    const hits = ((await res.json()) as Hit[]).filter((h) => h.syncedLyrics || h.plainLyrics || h.instrumental)
    // closest length wins (covers/live versions have different durations); synced beats plain
    const near = (h: Hit) => (secs ? Math.abs(h.duration - secs) : 0)
    const best = hits.filter((h) => !secs || near(h) <= 5).sort((a, b) => Number(!!b.syncedLyrics) - Number(!!a.syncedLyrics) || near(a) - near(b))[0]
    return best ? toLyrics(best) : null
  } catch {
    return null
  }
}

const cache = new Map<string, Promise<Lyrics | null>>()
export function getLyrics(t: Track): Promise<Lyrics | null> {
  const k = trackKey(t)
  let p = cache.get(k)
  if (!p) {
    p = fetchLyrics(t)
    cache.set(k, p)
    if (cache.size > 60) cache.delete(cache.keys().next().value as string)
  }
  return p
}

/** Index of the line being sung at `ms` (-1 before the first line). Lines are sorted by time. */
export function activeIndex(lines: Line[], ms: number): number {
  let lo = 0, hi = lines.length - 1, ans = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (lines[mid].t <= ms + 120) { ans = mid; lo = mid + 1 } else hi = mid - 1
  }
  return ans
}
