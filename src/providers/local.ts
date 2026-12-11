import type { PlayerState, Provider, Track } from '../types'
import { isTauri, rust } from '../native'

/** Desktop: Rust scans a folder, reads tags/covers and plays through rodio. Browser: plain file picker + HTML audio. */
export function localProvider(): Provider {
  const files = new Map<string, Track>()
  let cb: (s: PlayerState) => void = () => {}
  let cur: Track | undefined
  const add = (t: Track) => files.set(t.id, t)
  // what was picked (folders and single files) and what the user removed, so the library survives a restart
  const read = (k: string): string[] => { try { return JSON.parse(localStorage.getItem(k) ?? '[]') } catch { return [] } }
  const roots = new Set(read('vi.local.roots'))
  const skip = new Set(read('vi.local.skip'))
  const keep = () => { localStorage.setItem('vi.local.roots', JSON.stringify([...roots])); localStorage.setItem('vi.local.skip', JSON.stringify([...skip])) }
  type Scan = { roots: string[]; tracks: Track[] }
  const take = (r: Scan) => { r.roots.forEach((x) => roots.add(x)); r.tracks.forEach((t) => { skip.delete(t.id); add(t) }); keep() }
  const base = {
    id: 'local' as const, name: 'Local files',
    connected: () => files.size > 0,
    removeFile: (id: string) => { files.delete(id); skip.add(id); keep() },
    disconnect: async () => { files.clear(); roots.clear(); skip.clear(); keep(); cur = undefined },
    home: async () => (files.size ? [{ title: 'Your local files', provider: 'local' as const, tracks: [...files.values()].slice(0, 20) }] : []),
    search: async (q: string) => [...files.values()].filter((t) => `${t.title} ${t.artist}`.toLowerCase().includes(q.toLowerCase())),
    onState: (f: (s: PlayerState) => void) => { cb = f },
  }

  if (isTauri) {
    setInterval(async () => {
      if (!cur) return
      const s = await rust<PlayerState>('local_state')
      cb({ ...s, durationMs: s.durationMs || cur.durationMs })
    }, 400)
    return {
      ...base,
      init: async () => {
        if (!roots.size) return
        const r = await rust<Scan>('local_scan', { paths: [...roots] }).catch(() => undefined)
        r?.tracks.forEach((t) => { if (!skip.has(t.id)) add(t) })
      },
      connect: async () => { take(await rust<Scan>('local_scan')) },
      addFiles: async () => { take(await rust<Scan>('local_scan', { files: true })) },
      setVolume: (v) => { rust('local_volume', { volume: v }).catch(() => {}) },
      play: async (t) => { cur = t; await rust('local_play', { path: t.uri }) },
      pause: () => rust('local_pause'),
      resume: () => rust('local_resume'),
      seek: (ms) => rust('local_seek', { ms: Math.round(ms) }),
    }
  }

  const audio = new Audio()
  const emit = () => cb({ playing: !audio.paused, positionMs: audio.currentTime * 1000, durationMs: (audio.duration || 0) * 1000 })
  ;['play', 'pause', 'timeupdate', 'loadedmetadata'].forEach((e) => audio.addEventListener(e, emit))
  return {
    ...base,
    connect: () => new Promise<void>((resolve) => {
      const input = Object.assign(document.createElement('input'), { type: 'file', accept: 'audio/*', multiple: true })
      input.onchange = () => {
        for (const f of Array.from(input.files ?? [])) {
          add({ id: `${f.name}:${f.size}`, provider: 'local', uri: URL.createObjectURL(f), durationMs: 0, artist: 'Local file', title: f.name.replace(/\.[^.]+$/, '') })
        }
        resolve()
      }
      input.click()
    }),
    setVolume: (v) => { audio.volume = v },
    play: async (t) => { audio.src = t.uri; await audio.play() },
    pause: async () => audio.pause(),
    resume: async () => { await audio.play() },
    seek: async (ms) => { audio.currentTime = ms / 1000 },
  }
}
