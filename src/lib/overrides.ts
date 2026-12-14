import { useSyncExternalStore } from 'react'
import type { Track } from '../types'

type Ov = { art?: string; video?: string }
const KEY = 'vi-overrides'
let map: Record<string, Ov> = (() => { try { return JSON.parse(localStorage.getItem(KEY) || '{}') } catch { return {} } })()
const subs = new Set<() => void>()
const k = (t: Pick<Track, 'title' | 'artist'>) => (t.title + '|' + t.artist).toLowerCase()

export const override = (t: Pick<Track, 'title' | 'artist'>): Ov | undefined => map[k(t)]
export function setOverride(t: Pick<Track, 'title' | 'artist'>, patch: Ov | null) {
  const o = { ...map[k(t)], ...patch }
  if (!patch || (!o.art && !o.video)) { const { [k(t)]: _, ...rest } = map; map = rest } else map = { ...map, [k(t)]: o }
  try { localStorage.setItem(KEY, JSON.stringify(map)) } catch { }
  subs.forEach((f) => f())
}

export const useOverrides = () => useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f) }, () => map)

export const ytId = (s: string) => /(?:v=|youtu\.be\/|shorts\/|embed\/)([\w-]{11})/.exec(s)?.[1] ?? (/^[\w-]{11}$/.test(s.trim()) ? s.trim() : undefined)
