import { loadSettings } from './settings'
import { isTauri, rust } from './native'
import type { Track } from '../types'

const call = async (p: Record<string, string>, post = false) => {
  const s = loadSettings()
  const r = JSON.parse(await rust<string>('lastfm_call', { params: { ...p, api_key: s.lastfmKey.trim() }, secret: s.lastfmSecret.trim(), post }))
  if (r.error) throw new Error(r.message || 'Last.fm error ' + r.error)
  return r
}

export const lastfmOn = () => { const s = loadSettings(); return isTauri && !!(s.lastfmKey && s.lastfmSecret && s.lastfmSession) }

export async function startLogin(): Promise<string> {
  const { token } = await call({ method: 'auth.getToken' })
  await rust('lastfm_open', { url: `https://www.last.fm/api/auth/?api_key=${loadSettings().lastfmKey.trim()}&token=${token}` })
  return token
}

export async function finishLogin(token: string): Promise<{ key: string; name: string }> {
  const { session } = await call({ method: 'auth.getSession', token })
  return { key: session.key, name: session.name }
}

const base = (t: Track) => ({ artist: t.artist, track: t.title, ...(t.album ? { album: t.album } : {}), ...(t.durationMs ? { duration: String(Math.round(t.durationMs / 1000)) } : {}), sk: loadSettings().lastfmSession })

export const nowPlaying = (t: Track) => { if (lastfmOn()) call({ method: 'track.updateNowPlaying', ...base(t) }, true).catch(() => {}) }

export function scrobble(t: Track, ms: number, at: number) {
  if (!lastfmOn()) return
  const len = t.durationMs || 0
  if ((len && len < 30_000) || ms < Math.min(240_000, (len || 60_000) / 2)) return
  const p = { method: 'track.scrobble', ...base(t), timestamp: String(Math.floor((at - ms) / 1000)) }
  call(p, true).then(flush).catch(() => queue([...queued(), p]))
}

const QK = 'vi.scrobbleQueue'
const queued = (): Record<string, string>[] => { try { return JSON.parse(localStorage.getItem(QK) || '[]') } catch { return [] } }
const queue = (q: Record<string, string>[]) => localStorage.setItem(QK, JSON.stringify(q.slice(-500)))
export async function flush() {
  const q = queued()
  if (!q.length || !lastfmOn()) return
  const left: Record<string, string>[] = []
  for (const p of q) { try { await call({ ...p, sk: loadSettings().lastfmSession }, true) } catch (e) { if (String((e as Error).message).match(/invalid|ignored/i)) continue; left.push(p) } }
  queue(left)
}
