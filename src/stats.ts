import { useEffect, useRef } from 'react'
import type { Track } from './types'
import { mainArtist, trackKey } from './store'

/** One listen: kept only on this computer (localStorage), never sent anywhere. */
export interface Play { k: string; title: string; artist: string; art?: string; at: number; ms: number }

const KEY = 'vi.plays'
const MAX = 30000 // roughly years of listening; the oldest go first
const MIN = 30_000 // a song counts once you have heard 30 s of it

export const loadPlays = (): Play[] => { try { return JSON.parse(localStorage.getItem(KEY) || '[]') } catch { return [] } }
const savePlays = (p: Play[]) => { try { localStorage.setItem(KEY, JSON.stringify(p.slice(-MAX))) } catch { /* storage full: skip */ } }

export function logPlay(t: Track, ms: number, at = Date.now()) {
  if (ms < Math.min(MIN, (t.durationMs || MIN) / 2)) return
  const art = t.art && !t.art.startsWith('data:') && t.art.length < 400 ? t.art : undefined // covers that need no storage
  savePlays([...loadPlays(), { k: trackKey(t), title: t.title, artist: t.artist, art, at, ms: Math.round(ms) }])
}

/** Counts the seconds a song is actually playing and writes one entry when it changes (or the window closes). */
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
  topArtists: { name: string; plays: number; minutes: number }[]
  busiestHour: number | null; busiestDay: string | null; streak: number
}

export const years = (p: Play[]) => [...new Set(p.map((x) => new Date(x.at).getFullYear()))].sort((a, b) => b - a)

export function recap(all: Play[], year: number): Recap {
  const p = all.filter((x) => new Date(x.at).getFullYear() === year)
  const songs = new Map<string, { title: string; artist: string; art?: string; plays: number; ms: number }>()
  const artists = new Map<string, { plays: number; ms: number }>()
  const hours = new Array(24).fill(0); const days = new Map<string, number>()
  for (const x of p) {
    const s = songs.get(x.k) ?? { title: x.title, artist: x.artist, art: x.art, plays: 0, ms: 0 }; s.plays++; s.ms += x.ms; s.art ||= x.art; songs.set(x.k, s)
    const a = mainArtist(x.artist) || x.artist; const e = artists.get(a) ?? { plays: 0, ms: 0 }; e.plays++; e.ms += x.ms; artists.set(a, e)
    hours[new Date(x.at).getHours()] += x.ms
    const d = new Date(x.at).toDateString(); days.set(d, (days.get(d) ?? 0) + x.ms)
  }
  const top = <T extends { plays: number; ms: number }>(m: Map<string, T>) => [...m.entries()].sort((a, b) => b[1].plays - a[1].plays || b[1].ms - a[1].ms).slice(0, 5)
  const bestHour = Math.max(...hours)
  const bestDay = [...days.entries()].sort((a, b) => b[1] - a[1])[0]
  let streak = 0, run = 0, prev = 0 // longest run of days in a row with listening
  for (const d of [...days.keys()].map((x) => new Date(x).getTime()).sort((a, b) => a - b)) { run = prev && d - prev <= 86_400_000 * 1.5 ? run + 1 : 1; prev = d; streak = Math.max(streak, run) }
  return {
    year, plays: p.length, songs: songs.size, artists: artists.size,
    minutes: Math.round(p.reduce((n, x) => n + x.ms, 0) / 60000),
    topSongs: top(songs).map(([, s]) => ({ title: s.title, artist: s.artist, art: s.art, plays: s.plays, minutes: Math.round(s.ms / 60000) })),
    topArtists: top(artists).map(([name, a]) => ({ name, plays: a.plays, minutes: Math.round(a.ms / 60000) })),
    busiestHour: bestHour > 0 ? hours.indexOf(bestHour) : null,
    busiestDay: bestDay ? new Date(bestDay[0]).toLocaleDateString(undefined, { month: 'long', day: 'numeric' }) : null,
    streak,
  }
}
