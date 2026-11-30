import type { Track } from './types'
import type { Settings } from './settings'
import { mainArtist } from './store'
import { spotifyAccessToken } from './providers/spotify'
import { isTauri, rust } from './native'

export interface ImportedPlaylist { name: string; art?: string; tracks: Track[] }

function norm(s: string) {
  return s.normalize('NFKC').toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/\s*[(\[]\s*(feat|ft|with)\b[^)\]]*[)\]]/g, '')
    .replace(/\s-\s*topic$/, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

export function pickResolved(target: Track, candidates: Track[], providerId: string): Track | undefined {
  const title = norm(target.title)
  const artist = norm(mainArtist(target.artist))
  let best: Track | undefined
  let bestDiff = Infinity
  for (const c of candidates) {
    if (c.provider !== providerId) continue
    if (norm(c.title) !== title) continue
    if (artist && !norm(c.artist).includes(artist)) continue
    const diff = target.durationMs && c.durationMs ? Math.abs(target.durationMs - c.durationMs) : 0
    if (target.durationMs && diff > 2500) continue
    if (diff < bestDiff) { best = c; bestDiff = diff }
  }
  return best
}

export async function resolveTracks(tracks: Track[], target: string, providers: { id: string; search: (q: string) => Promise<Track[]> }[]): Promise<Track[]> {
  const provider = providers.find((p) => p.id === target)
  if (!provider) return tracks
  const out: (Track | undefined)[] = new Array(tracks.length)
  let i = 0
  const workers = Array.from({ length: Math.min(4, tracks.length || 1) }, async () => {
    while (true) {
      const idx = i++
      if (idx >= tracks.length) break
      const t = tracks[idx]
      if (t.provider === target) { out[idx] = t; continue }
      try {
        const candidates = await provider.search(`${mainArtist(t.artist)} ${t.title}`)
        const picked = pickResolved(t, candidates, target) ?? candidates.find((c) => c.provider === target) ?? candidates[0]
        out[idx] = picked ? { ...picked } : t
      } catch {
        out[idx] = t
      }
    }
  })
  await Promise.all(workers)
  return out.filter(Boolean) as Track[]
}

interface ImportBundle { name: string; cover?: string; tracks: any[] }

function webTracksToTracks(raw: any[], provider: string): Track[] {
  return (raw ?? []).map((t: any) => ({
    id: t.id, provider: t.provider ?? provider, uri: t.uri, title: t.title,
    artist: t.artist, album: t.album, art: t.art, durationMs: t.durationMs ?? 0,
  })).filter((t) => t.title)
}

function extractSpotifyPlaylistId(url: string): string {
  const m = url.match(/playlist\/([A-Za-z0-9]+)/) || url.match(/spotify:playlist:([A-Za-z0-9]+)/)
  if (!m) throw new Error('Not a Spotify playlist URL')
  return m[1]
}

async function importSpotify(url: string): Promise<ImportedPlaylist> {
  const id = extractSpotifyPlaylistId(url)
  const token = await spotifyAccessToken()
  if (token) {
    // signed in: the official Web API, paginated at 100/page with no cap
    const metaR = await fetch(`https://api.spotify.com/v1/playlists/${id}`, { headers: { Authorization: `Bearer ${token}` } })
    if (!metaR.ok) throw new Error('Spotify: ' + metaR.status)
    const meta = await metaR.json()
    const name = meta.name || 'Spotify playlist'
    const tracks: Track[] = []
    let offset = 0
    while (true) {
      const r = await fetch(`https://api.spotify.com/v1/playlists/${id}/tracks?limit=100&offset=${offset}`, { headers: { Authorization: `Bearer ${token}` } })
      if (!r.ok) throw new Error('Spotify: ' + r.status)
      const j = await r.json()
      const items = j.items ?? []
      for (const x of items) {
        const t = x.track ?? x.item
        if (!t || !t.id || t.type !== 'track' || !t.uri?.startsWith('spotify:track:')) continue
        tracks.push({
          id: t.id, provider: 'spotify', uri: t.uri, title: t.name,
          album: t.album?.name, artist: (t.artists ?? []).map((a: any) => a.name).join(', '),
          art: t.album?.images?.[1]?.url ?? t.album?.images?.[0]?.url, durationMs: t.duration_ms,
        })
      }
      if (!j.next || items.length === 0) break
      offset += items.length
      if (offset > 100000) break
    }
    return { name, tracks }
  }
  // no account required: the public embed page first, then its own GraphQL (like Riff)
  if (!isTauri) throw new Error('Connect Spotify first (Settings → Plugins), or use the desktop app')
  const bundle = await rust<ImportBundle>('spotify_embed_import', { playlistId: id })
  return { name: bundle.name, art: bundle.cover, tracks: webTracksToTracks(bundle.tracks, 'spotify') }
}

function parseDeezerUrl(url: string): { type: 'playlist' | 'album'; id: string } {
  const m = url.match(/deezer\.com\/(?:[a-z]{2}\/)?(playlist|album)\/(\d+)/i)
  if (!m) throw new Error('Not a Deezer playlist/album URL')
  return { type: m[1] as 'playlist' | 'album', id: m[2] }
}

async function importDeezer(url: string): Promise<ImportedPlaylist> {
  const { type, id } = parseDeezerUrl(url)
  const metaR = await fetch(`https://api.deezer.com/${type}/${id}`)
  if (!metaR.ok) throw new Error('Deezer: ' + metaR.status)
  const meta = await metaR.json()
  if (meta.error) throw new Error('Deezer: ' + meta.error.message)
  const name = meta.title || `Deezer ${type}`
  const tracks: Track[] = []
  let index = 0
  while (true) {
    const r = await fetch(`https://api.deezer.com/${type}/${id}/tracks?limit=100&index=${index}`)
    if (!r.ok) throw new Error('Deezer: ' + r.status)
    const j = await r.json()
    if (j.error) throw new Error('Deezer: ' + j.error.message)
    const items = j.data ?? []
    for (const t of items) {
      tracks.push({
        id: String(t.id), provider: 'deezer', uri: `deezer:track:${t.id}`, title: t.title,
        artist: t.artist?.name ?? '', album: t.album?.title,
        art: t.album?.cover_medium ?? t.album?.cover, durationMs: (t.duration ?? 0) * 1000,
      })
    }
    if (items.length < 100) break
    index += items.length
    if (index > 100000) break
  }
  return { name, tracks }
}

// no developer token: the public page's embedded JSON is walked in Rust (like Riff)
async function importApple(url: string): Promise<ImportedPlaylist> {
  if (!isTauri) throw new Error('Apple Music import works in the desktop app only')
  const bundle = await rust<ImportBundle>('apple_page_import', { url })
  return { name: bundle.name, art: bundle.cover, tracks: webTracksToTracks(bundle.tracks, 'apple') }
}

async function importSoundCloud(url: string): Promise<ImportedPlaylist> {
  if (!isTauri) throw new Error('SoundCloud import works in the desktop app only')
  const bundle = await rust<ImportBundle>('sc_playlist_tracks', { url })
  return { name: bundle.name ?? 'SoundCloud playlist', art: bundle.cover, tracks: webTracksToTracks(bundle.tracks, 'soundcloud') }
}

async function importYouTube(url: string): Promise<ImportedPlaylist> {
  const browseMatch = url.match(/(MPRE[A-Za-z0-9]+)/)
  if (browseMatch && isTauri) {
    const tracksRaw = await rust<any[]>('yt_album', { browseId: browseMatch[1] })
    return { name: 'YouTube Music album', tracks: webTracksToTracks(tracksRaw, 'youtube') }
  }
  if (!isTauri) throw new Error('YouTube import works in the desktop app only')
  const tracksRaw = await rust<any[]>('yt_playlist_tracks', { url })
  return { name: 'YouTube playlist', tracks: webTracksToTracks(tracksRaw, 'youtube') }
}

export async function importFromUrl(url: string, _settings: Settings): Promise<ImportedPlaylist> {
  const u = url.trim()
  if (/spotify\.com|spotify:playlist/i.test(u)) return importSpotify(u)
  if (/deezer\.com/i.test(u)) return importDeezer(u)
  if (/music\.apple\.com/i.test(u)) return importApple(u)
  if (/soundcloud\.com/i.test(u)) return importSoundCloud(u)
  if (/youtube\.com|youtu\.be|music\.youtube\.com/i.test(u)) return importYouTube(u)
  throw new Error('Unsupported URL. Paste a Spotify, Deezer, Apple Music, SoundCloud, or YouTube/YouTube Music playlist or album URL.')
}
