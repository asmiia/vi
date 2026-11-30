import type { Track } from './types'

/** Songs saved as files (Settings -> Downloads). The list is remembered; the files stay where they were saved. */
export interface Saved { path: string; title: string; artist: string; album?: string; art?: string; durationMs: number; uri: string; at: number }
const KEY = 'vinyl.downloads'
export const loadSaved = (): Saved[] => { try { return JSON.parse(localStorage.getItem(KEY) ?? '[]') } catch { return [] } }
export const storeSaved = (l: Saved[]) => { try { localStorage.setItem(KEY, JSON.stringify(l.slice(0, 5000))) } catch { /* storage blocked */ } }
/** A saved file as a track Vi's own player plays (the Local files player). */
export const savedTrack = (s: Saved): Track => ({ id: s.path, provider: 'local', title: s.title, artist: s.artist, album: s.album, art: s.art, durationMs: s.durationMs, uri: s.path, added: s.at })
