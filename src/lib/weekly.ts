import { useEffect, useState } from 'react'
import type { ArtistPage, Card, Track } from '../types'
import { isTauri, rust } from './native'
import { mainArtist, slim, trackKey } from './store'

export interface Mix { title: string; sub: string; tracks: Track[] }
export interface Made { v?: number; at: number; radar: Track[]; weekly: Track[]; mixes?: Mix[] }
const KEY = 'vi.madefor'
const WEEK = 7 * 864e5

const saved = (): Made | null => { try { return JSON.parse(localStorage.getItem(KEY) || 'null') } catch { return null } }
export const norm = (s: string) => s.toLowerCase().replace(/\(.*?\)|\[.*?\]|feat\.?.*|ft\.?.*|[^a-z0-9]+/g, '')
const shuffle = <T,>(a: T[]) => { const r = [...a]; for (let i = r.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [r[i], r[j]] = [r[j], r[i]] } return r }

function seeds(history: Track[], liked: Track[]) {
  const n = new Map<string, { t: Track; c: number }>()
  history.forEach((t) => { const k = trackKey(t); const e = n.get(k); if (e) e.c++; else n.set(k, { t, c: 1 }) })
  const top = [...n.values()].sort((a, b) => b.c - a.c).map((x) => x.t)
  return [...top.slice(0, 6), ...liked.slice(0, 6)].filter((t) => t.provider === 'youtube').slice(0, 6)
}

async function buildRadar(artists: string[]): Promise<Track[]> {
  const yr = (x: Card) => Number(/(19|20)\d{2}/.exec(x.sub)?.[0] ?? 0)
  const now = new Date(), min = now.getMonth() < 2 ? now.getFullYear() - 1 : now.getFullYear()
  const out: Track[] = []
  for (const name of artists.slice(0, 8)) {
    const p = await rust<ArtistPage>('yt_artist', { name }).catch(() => null)
    if (!p) continue
    const rel = [...p.albums, ...p.singles].filter((c) => yr(c) >= min).sort((a, b) => yr(b) - yr(a)).slice(0, 2)
    for (const r of rel) {
      const ts = await rust<Track[]>('yt_album', { browseId: r.id }).catch(() => [] as Track[])
      out.push(...ts.slice(0, 2))
    }
  }
  const seen = new Set<string>()
  return out.filter((t) => { const k = norm(t.title + t.artist); if (seen.has(k)) return false; seen.add(k); return true }).slice(0, 30)
}

async function buildWeekly(history: Track[], liked: Track[]): Promise<Track[]> {
  const known = new Set([...history, ...liked].map((t) => norm(t.title + mainArtist(t.artist))))
  const pool: Track[] = []
  for (const s of seeds(history, liked)) pool.push(...(await rust<Track[]>('yt_radio', { videoId: s.id }).catch(() => [] as Track[])))
  const per = new Map<string, number>(), seen = new Set<string>()
  return shuffle(pool).filter((t) => {
    const k = norm(t.title + mainArtist(t.artist)), a = mainArtist(t.artist)
    if (known.has(k) || seen.has(k) || (per.get(a) ?? 0) >= 2) return false
    seen.add(k); per.set(a, (per.get(a) ?? 0) + 1); return true
  }).slice(0, 30)
}

function topArtists(history: Track[], liked: Track[], n: number) {
  const c = new Map<string, number>()
  ;[...history, ...liked].forEach((t) => { const a = mainArtist(t.artist); if (a && a !== 'Unknown artist') c.set(a, (c.get(a) ?? 0) + 1) })
  return [...c.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(([a]) => a)
}

async function buildMixes(history: Track[], liked: Track[]): Promise<Mix[]> {
  const own = [...liked, ...history]
  const out: Mix[] = []
  const counts = new Map<string, { t: Track; c: number }>()
  history.forEach((t) => { const k = trackKey(t); const e = counts.get(k); if (e) e.c++; else counts.set(k, { t, c: 1 }) })
  const repeat = [...counts.values()].filter((x) => x.c > 1).sort((a, b) => b.c - a.c).slice(0, 30).map((x) => x.t)
  if (repeat.length >= 8) out.push({ title: 'On Repeat', sub: 'Songs you keep coming back to', tracks: repeat })
  const artists = topArtists(history, liked, 18)
  for (let g = 0; g < 6; g++) {
    const names = artists.slice(g * 3, g * 3 + 3)
    if (names.length < 2) break
    const mine = own.filter((t) => names.includes(mainArtist(t.artist)))
    const seen = new Set<string>()
    const uniq = (ts: Track[]) => ts.filter((t) => { const k = norm(t.title + mainArtist(t.artist)); if (seen.has(k)) return false; seen.add(k); return true })
    const base = uniq(shuffle(mine)).slice(0, 18)
    const seed = mine.find((t) => t.provider === 'youtube')
    const more = seed ? uniq(await rust<Track[]>('yt_radio', { videoId: seed.id }).catch(() => [] as Track[])).slice(0, 14) : []
    const tracks = shuffle([...base, ...more])
    if (tracks.length >= 8) out.push({ title: `Daily Mix ${out.filter((m) => m.title.startsWith('Daily Mix')).length + 1}`, sub: names.join(', ') + ' and more', tracks })
  }
  const old = liked.filter((t) => t.added).sort((a, b) => (a.added ?? 0) - (b.added ?? 0)).slice(0, 30)
  if (old.length >= 8) out.push({ title: 'Time Capsule', sub: 'The first songs you liked', tracks: old })
  return out
}

export function useMadeForYou(history: Track[], liked: Track[], artists: string[]): Made | null {
  const [made, setMade] = useState<Made | null>(saved)
  useEffect(() => {
    const m = saved()
    if (!isTauri || (m && m.v === 3 && Date.now() - m.at < WEEK && (m.radar.length || m.weekly.length || (m.mixes?.length ?? 0)))) return
    if (!history.length && !liked.length) return
    let stop = false
    void (async () => {
      const [radar, weekly, mixes] = await Promise.all([buildRadar(artists), buildWeekly(history, liked), buildMixes(history, liked)])
      if (stop || (!radar.length && !weekly.length && !mixes.length)) return
      const next: Made = { v: 3, at: Date.now(), radar: radar.map(slim), weekly: weekly.map(slim), mixes: mixes.map((x) => ({ ...x, tracks: x.tracks.map(slim) })) }
      try { localStorage.setItem(KEY, JSON.stringify(next)) } catch { }
      setMade(next)
    })()
    return () => { stop = true }
  }, [history.length > 0 || liked.length > 0, artists.length > 0])
  return made
}

export function allMusic(...lists: Track[][]): Track[] {
  const seen = new Map<string, Track>()
  for (const t of lists.flat()) {
    const k = norm(t.title + mainArtist(t.artist))
    const e = seen.get(k)
    if (!e) seen.set(k, t)
    else if (!e.art && t.art) seen.set(k, { ...e, art: t.art })
  }
  return [...seen.values()]
}
