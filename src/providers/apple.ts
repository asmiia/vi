import type { PlayerState, Provider, Track } from '../types'

import { appleDevToken as devToken } from '../settings'
let music: any
let loading: Promise<any> | undefined

const load = () => (loading ??= new Promise<any>((resolve, reject) => {
  const done = async () => {
    music = await (window as any).MusicKit.configure({ developerToken: devToken(), app: { name: 'Vi', build: '0.0.1' } })
    resolve(music)
  }
  if ((window as any).MusicKit) return void done()
  document.addEventListener('musickitloaded', done, { once: true })
  document.head.append(Object.assign(document.createElement('script'), {
    src: 'https://js-cdn.music.apple.com/musickit/v3/musickit.js', onerror: reject,
  }))
}))

const toTrack = (s: any): Track => {
  const id = s.attributes.playParams?.id ?? s.id // library songs carry the catalog id in playParams
  return {
    id, provider: 'apple', uri: id, title: s.attributes.name, album: s.attributes.albumName,
    artist: s.attributes.artistName, durationMs: s.attributes.durationInMillis,
    art: s.attributes.artwork?.url.replace('{w}', '300').replace('{h}', '300'),
  }
}

export function appleProvider(): Provider {
  let cb: (s: PlayerState) => void = () => {}
  let duration = 0
  const emit = () => cb({ playing: music.isPlaying, positionMs: music.currentPlaybackTime * 1000, durationMs: duration })

  return {
    id: 'apple', name: 'Apple Music',
    connected: () => !!music?.isAuthorized,
    connect: async () => {
      if (!devToken()) throw new Error('Add your Apple Music developer token in Settings')
      await load()
      await music.authorize()
      music.addEventListener('playbackStateDidChange', emit)
      music.addEventListener('playbackTimeDidChange', emit)
    },
    disconnect: async () => { await music?.unauthorize() },
    search: async (q) => {
      const r = await music.api.music(`/v1/catalog/${music.storefrontId}/search`, { term: q, types: 'songs', limit: 20 })
      return (r.data.results.songs?.data ?? []).map(toTrack)
    },
    home: async () => {
      try {
        const r = await music.api.music('/v1/me/recent/played/tracks', { limit: 10 })
        const tracks = (r.data.data ?? []).map(toTrack)
        return tracks.length ? [{ title: 'Recently played on Apple Music', provider: 'apple' as const, tracks }] : []
      } catch { return [] }
    },
    setVolume: (v) => { if (music) music.volume = v },
    play: async (t, ok = () => true) => {
      duration = t.durationMs
      await music.setQueue({ song: t.uri })
      if (!ok()) return
      await music.play()
      if (!ok()) music.pause()
    },
    pause: async () => music.pause(),
    resume: async () => { await music.play() },
    seek: async (ms) => music.seekToTime(ms / 1000),
    onState: (f) => { cb = f },
  }
}
