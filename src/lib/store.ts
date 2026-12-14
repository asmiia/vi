import { useSyncExternalStore } from 'react'
import type { Track } from '../types'

export interface Pos { positionMs: number; durationMs: number }
let pos: Pos = { positionMs: 0, durationMs: 0 }
const subs = new Set<() => void>()
export const posStore = {
  get: () => pos,
  set(p: Pos) {
    if (p.positionMs === pos.positionMs && p.durationMs === pos.durationMs) return
    pos = p
    subs.forEach((f) => f())
  },
  subscribe(f: () => void) {
    subs.add(f)
    return () => { subs.delete(f) }
  },
}
export const usePos = () => useSyncExternalStore(posStore.subscribe, posStore.get)

export interface Playlist { id: string; name: string; tracks: Track[]; remote?: 'spotify'; editable?: boolean; count?: number; art?: string; loaded?: boolean }

export const trackKey = (t: Track) => t.provider + t.id
export const uid = () => Math.random().toString(36).slice(2, 10)

export const slim = (t: Track): Track => {
  const { via: _via, ...rest } = t
  return rest.provider === 'local' ? { ...rest, art: undefined } : rest
}

export function load<T>(key: string, fallback: T): T {
  if (pending.has(key)) return pending.get(key) as T
  try { const v = localStorage.getItem(key); return v ? (JSON.parse(v) as T) : fallback } catch { return fallback }
}

const pending = new Map<string, unknown>()
let saveTimer: ReturnType<typeof setTimeout> | undefined
function flushSaves() {
  clearTimeout(saveTimer)
  saveTimer = undefined
  for (const [k, v] of pending) { try { localStorage.setItem(k, JSON.stringify(v)) } catch { } }
  pending.clear()
}
export function save(key: string, v: unknown) {
  pending.set(key, v)
  saveTimer ??= setTimeout(flushSaves, 400)
}
addEventListener('beforeunload', flushSaves)
addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushSaves() })

export const mainArtist = (a: string) => a.split(/\s*(?:,|&| feat\.? | ft\.? | x )\s*/i)[0].trim()

export interface SavedAlbum { id: string; title: string; artist: string; art?: string; browse?: string; from?: 'spotify' }
export const albumKey = (title: string, artist: string) => `${title}|${mainArtist(artist)}`.toLowerCase()
