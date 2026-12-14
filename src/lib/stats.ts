import { useEffect, useRef } from 'react'
import type { Track } from '../types'
import { scrobble } from './lastfm'
import { mainArtist, slim, trackKey } from './store'

export interface Play { k: string; title: string; artist: string; art?: string; at: number; ms: number }

const KEY = 'vi.plays'
const TKEY = 'vi.playtracks'

export function findTrack(title: string, artist: string): Track | undefined {
  try { return (Object.values(JSON.parse(localStorage.getItem(TKEY) || '{}')) as Track[]).find((t) => t.title === title && t.artist === artist) } catch { return undefined }
}
const MAX = 30000
const MIN = 30_000

export const loadPlays = (): Play[] => { try { return JSON.parse(localStorage.getItem(KEY) || '[]') } catch { return [] } }
const savePlays = (p: Play[]) => { try { localStorage.setItem(KEY, JSON.stringify(p.slice(-MAX))) } catch { } }

export function logPlay(t: Track, ms: number, at = Date.now()) {
  scrobble(t, ms, at)
  if (ms < Math.min(MIN, (t.durationMs || MIN) / 2)) return
  const art = t.art && !t.art.startsWith('data:') && t.art.length < 400 ? t.art : undefined
  try { const m = JSON.parse(localStorage.getItem(TKEY) || '{}'); m[trackKey(t)] = slim(t); localStorage.setItem(TKEY, JSON.stringify(m)) } catch { }
  savePlays([...loadPlays(), { k: trackKey(t), title: t.title, artist: t.artist, art, at, ms: Math.round(ms) }])
}

export function useListenLog(now: Track | null, playing: boolean) {
  const cur = useRef<{ t: Track; ms: number } | null>(null)
  useEffect(() => {
    const flush = () => { if (cur.current) logPlay(cur.current.t, cur.current.ms); cur.current = null }
    if (now) cur.current = { t: now, ms: 0 }
    window.addEventListener('pagehide', flush)
    return () => { flush(); window.removeEventListener('pagehide', flush) }
  }, [now ? trackKey(now) : ''])
  useEffect(() => {
    if (!playing) return
    let last = performance.now()
    const id = window.setInterval(() => { const n = performance.now(); if (cur.current) cur.current.ms += n - last; last = n }, 1000)
    return () => { window.clearInterval(id); const n = performance.now(); if (cur.current) cur.current.ms += n - last }
  }, [playing, now ? trackKey(now) : ''])
}

export interface Recap {
  year: number; minutes: number; plays: number; songs: number; artists: number
  topSongs: { title: string; artist: string; art?: string; plays: number; minutes: number }[]
  topArtists: { name: string; plays: number; minutes: number; art?: string }[]
  hours: number[]; busiestHour: number | null; busiestDay: string | null; streak: number
  daysListened: number; busiestMonth: string | null; busiestWeekday: string | null; persona: string; topArtistShare: number
}

export const years = (p: Play[]) => [...new Set(p.map((x) => new Date(x.at).getFullYear()))].sort((a, b) => b - a)

export function recap(all: Play[], year: number): Recap {
  const p = all.filter((x) => new Date(x.at).getFullYear() === year)
  const songs = new Map<string, { title: string; artist: string; art?: string; plays: number; ms: number }>()
  const artists = new Map<string, { plays: number; ms: number; art?: string }>()
  const hours = new Array(24).fill(0); const days = new Map<string, number>()
  for (const x of p) {
    const s = songs.get(x.k) ?? { title: x.title, artist: x.artist, art: x.art, plays: 0, ms: 0 }; s.plays++; s.ms += x.ms; s.art ||= x.art; songs.set(x.k, s)
    const a = mainArtist(x.artist) || x.artist; const e = artists.get(a) ?? { plays: 0, ms: 0 }; e.plays++; e.ms += x.ms; e.art ||= x.art; artists.set(a, e)
    hours[new Date(x.at).getHours()] += x.ms
    const d = new Date(x.at).toDateString(); days.set(d, (days.get(d) ?? 0) + x.ms)
  }
  const top = <T extends { plays: number; ms: number }>(m: Map<string, T>) => [...m.entries()].sort((a, b) => b[1].plays - a[1].plays || b[1].ms - a[1].ms).slice(0, 5)
  const months = new Array(12).fill(0); const wd = new Array(7).fill(0)
  for (const x of p) { const d = new Date(x.at); months[d.getMonth()] += x.ms; wd[d.getDay()] += x.ms }
  const peak = (a: number[]) => (Math.max(...a) > 0 ? a.indexOf(Math.max(...a)) : -1)
  const sum = (a: number[], f: number, t: number) => a.slice(f, t).reduce((n, v) => n + v, 0)
  const night = sum(hours, 0, 5) + hours[23], morning = sum(hours, 5, 11), day = sum(hours, 11, 18), eve = sum(hours, 18, 23)
  const persona = p.length < 5 ? 'Just getting started' : night >= Math.max(morning, day, eve) ? 'Night owl' : morning >= Math.max(day, eve) ? 'Early bird' : day >= eve ? 'Daytime listener' : 'Evening listener'
  const bestHour = Math.max(...hours)
  const bestDay = [...days.entries()].sort((a, b) => b[1] - a[1])[0]
  const topA = top(artists)[0]
  let streak = 0, run = 0, prev = 0
  for (const d of [...days.keys()].map((x) => new Date(x).getTime()).sort((a, b) => a - b)) { run = prev && d - prev <= 86_400_000 * 1.5 ? run + 1 : 1; prev = d; streak = Math.max(streak, run) }
  return {
    year, plays: p.length, songs: songs.size, artists: artists.size,
    minutes: Math.round(p.reduce((n, x) => n + x.ms, 0) / 60000),
    topSongs: top(songs).map(([, s]) => ({ title: s.title, artist: s.artist, art: s.art, plays: s.plays, minutes: Math.round(s.ms / 60000) })),
    topArtists: top(artists).map(([name, a]) => ({ name, plays: a.plays, minutes: Math.round(a.ms / 60000), art: a.art })),
    hours, busiestHour: bestHour > 0 ? hours.indexOf(bestHour) : null,
    busiestDay: bestDay ? new Date(bestDay[0]).toLocaleDateString(undefined, { month: 'long', day: 'numeric' }) : null,
    streak, daysListened: days.size, persona,
    busiestMonth: peak(months) >= 0 ? new Date(2000, peak(months), 1).toLocaleDateString(undefined, { month: 'long' }) : null,
    busiestWeekday: peak(wd) >= 0 ? new Date(2000, 0, 2 + peak(wd)).toLocaleDateString(undefined, { weekday: 'long' }) : null,
    topArtistShare: p.length ? Math.round(((topA?.[1].plays ?? 0) / p.length) * 100) : 0,
  }
}
