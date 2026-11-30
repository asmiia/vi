import type { PlayerState, Provider, Track } from '../types'
import { isTauri, rust } from '../native'

/** Desktop: Rust scans a folder, reads tags/covers and plays through rodio. Browser: plain file picker + HTML audio. */
export function localProvider(): Provider {
  const files = new Map<string, Track>()
  let cb: (s: PlayerState) => void = () => {}
  let cur: Track | undefined
  const add = (t: Track) => files.set(t.id, t)
  const base = {
    id: 'local' as const, name: 'Local files',
    connected: () => files.size > 0,
    removeFile: (id: string) => { files.delete(id) },
    disconnect: async () => { files.clear(); cur = undefined },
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
      connect: async () => { (await rust<Track[]>('local_scan')).forEach(add) },
      addFiles: async () => { (await rust<Track[]>('local_scan', { files: true })).forEach(add) },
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
