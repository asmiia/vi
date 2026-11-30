import type { PlayerState, Provider, Track } from '../types'
import { isTauri, rust } from '../native'

import { spotifyClientId as clientId } from '../settings'
const REDIRECT = location.origin + '/'
const SCOPE = 'streaming user-read-email user-read-private user-modify-playback-state user-read-playback-state user-top-read user-read-recently-played user-library-read user-library-modify playlist-read-private playlist-read-collaborative playlist-modify-public playlist-modify-private user-follow-read'

const toTrack = (t: any): Track => ({
  id: t.id, provider: 'spotify', uri: t.uri, title: t.name, album: t.album?.name,
  artist: (t.artists ?? []).map((a: any) => a.name).join(', '),
  art: t.album?.images?.[1]?.url ?? t.album?.images?.[0]?.url, durationMs: t.duration_ms,
})
const K = { tok: 'sp_token', exp: 'sp_exp', ver: 'sp_verifier' }

const b64 = (buf: ArrayBuffer) =>
  btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

type Tok = { accessToken: string; expiresIn: number }
let linked = false // desktop: a refresh token exists, so we can always mint a new access token

const store = (t: Tok) => {
  linked = true
  localStorage.setItem(K.tok, t.accessToken)
  localStorage.setItem(K.exp, String(Date.now() + t.expiresIn * 1000 - 30_000))
}

async function login() {
  if (isTauri) return store(await rust<Tok>('spotify_login', { clientId: clientId() })) // Rust: loopback listener on 127.0.0.1:8888
  const verifier = b64(crypto.getRandomValues(new Uint8Array(32)).buffer)
  localStorage.setItem(K.ver, verifier)
  const challenge = b64(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)))
  location.href = 'https://accounts.spotify.com/authorize?' + new URLSearchParams({
    client_id: clientId(), response_type: 'code', redirect_uri: REDIRECT, scope: SCOPE,
    code_challenge_method: 'S256', code_challenge: challenge,
  })
}

/** Call once on page load: finishes the PKCE redirect if ?code= is present. */
export async function finishSpotifyLogin() {
  if (isTauri) {
    if (!clientId()) return
    try { const t = await rust<Tok | null>('spotify_refresh', { clientId: clientId() }); if (t) store(t) } catch { /* not logged in yet */ }
    return
  }
  const code = new URLSearchParams(location.search).get('code')
  if (!code) return
  const r = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: clientId(), grant_type: 'authorization_code', code, redirect_uri: REDIRECT,
      code_verifier: localStorage.getItem(K.ver) ?? '',
    }),
  })
  const j = await r.json()
  if (j.access_token) {
    localStorage.setItem(K.tok, j.access_token)
    localStorage.setItem(K.exp, String(Date.now() + j.expires_in * 1000))
  }
  history.replaceState({}, '', '/')
}

const token = () => (Number(localStorage.getItem(K.exp)) > Date.now() ? localStorage.getItem(K.tok) : null)
// ponytail: the browser build has no refresh flow (token lasts 1h); the desktop build refreshes through Rust.
async function ensureToken() {
  if (!token() && isTauri && linked) store((await rust<Tok | null>('spotify_refresh', { clientId: clientId() }))!)
  return token()
}

/** The current Spotify access token, for one-shot imports (public playlist URLs). */
export async function spotifyAccessToken() {
  return ensureToken()
}

async function explain(r: Response) {
  const j = await r.json().catch(() => null)
  const m = j?.error?.message ?? r.status
  return r.status === 403 && /scope/i.test(String(m)) ? 'Spotify needs new permissions: Disconnect and Connect Spotify again (Plugins page)' : 'Spotify: ' + m
}

export function spotifyProvider(): Provider {
  let cb: (s: PlayerState) => void = () => {}
  let player: any
  let deviceId = ''
  let vol = 0.8
  let ghosting = false // playing silently while another source is what you hear
  let ready: Promise<void> | undefined

  const api = async (path: string, init: RequestInit = {}) =>
    fetch('https://api.spotify.com/v1' + path, {
      ...init, headers: { Authorization: `Bearer ${await ensureToken()}`, 'Content-Type': 'application/json' },
    })

  const getJ = async (path: string) => {
    const r = await api(path)
    if (!r.ok) throw new Error(await explain(r))
    return r.json()
  }
  /** Follows Spotify's "next" links (at most `max` pages). */
  const pages = async (path: string, max: number) => {
    const out: any[] = []
    let next: string | null = path
    for (let i = 0; i < max && next; i++) {
      const j: any = await getJ(next)
      out.push(...(j.items ?? []))
      next = j.next ? String(j.next).replace('https://api.spotify.com/v1', '') : null
    }
    return out
  }
  const ok = async (r: Response) => { if (!r.ok) throw new Error(await explain(r)) }

  const init = () => (ready ??= new Promise<void>((resolve) => {
    const start = () => {
      player = new (window as any).Spotify.Player({ name: 'Vi', getOAuthToken: (f: (t: string) => void) => ensureToken().then((t) => f(t ?? '')) })
      player.addListener('ready', (e: any) => { deviceId = e.device_id; player.setVolume(vol); resolve() })
      player.addListener('player_state_changed', (s: any) =>
        s && cb({ playing: !s.paused, positionMs: s.position, durationMs: s.duration }))
      player.connect()
    }
    // after a disconnect the SDK script is already loaded, so its ready callback won't fire again
    if ((window as any).Spotify) return start()
    ;(window as any).onSpotifyWebPlaybackSDKReady = start
    document.head.append(Object.assign(document.createElement('script'), { src: 'https://sdk.scdn.co/spotify-player.js' }))
  }))

  return {
    id: 'spotify', name: 'Spotify',
    connected: () => !!token() || linked,
    connect: async () => {
      if (!clientId()) throw new Error('Add your Spotify client ID in Settings → Plugins → Advanced')
      await login()
    },
    disconnect: async () => {
      player?.disconnect()
      player = undefined
      ready = undefined
      linked = false
      localStorage.removeItem(K.tok)
      localStorage.removeItem(K.exp)
      if (isTauri) await rust('spotify_logout')
    },
    // your Spotify library: playlists, liked songs, followed artists (needs the library / playlist / follow scopes: reconnect once after an update)
    library: {
      playlists: async () => {
        const me = await getJ('/me')
        const items = await pages('/me/playlists?limit=50', 4)
        return items.filter(Boolean).map((p: any) => ({
          id: p.id as string, name: p.name as string, count: (p.tracks?.total ?? p.items?.total ?? 0) as number,
          editable: p.owner?.id === me.id || !!p.collaborative, art: p.images?.[0]?.url as string | undefined,
        }))
      },
      playlistTracks: async (id) => {
        let items: any[]
        try { items = await pages(`/playlists/${id}/items?limit=50`, 6) } catch { items = await pages(`/playlists/${id}/tracks?limit=50`, 6) } // Spotify is renaming this endpoint
        return items.map((x) => x.item ?? x.track).filter((t) => t && t.id && t.type !== 'episode' && t.uri?.startsWith('spotify:track:')).map(toTrack)
      },
      liked: async () => (await pages('/me/tracks?limit=50', 6)).filter((x) => x.track?.id).map((x) => ({ ...toTrack(x.track), added: Date.parse(x.added_at) || undefined })),
      setLiked: async (t, on) => { await ok(await api(`/me/tracks?ids=${t.id}`, { method: on ? 'PUT' : 'DELETE' })) },
      setInPlaylist: async (id, t, on) => {
        const body = JSON.stringify(on ? { uris: [t.uri] } : { tracks: [{ uri: t.uri }] })
        const method = on ? 'POST' : 'DELETE'
        let r = await api(`/playlists/${id}/items`, { method, body })
        if (r.status === 404) r = await api(`/playlists/${id}/tracks`, { method, body })
        await ok(r)
      },
      following: async () => {
        const out: string[] = []
        let after = ''
        for (let i = 0; i < 6; i++) { // 50 per page, cursor based
          const j = await getJ(`/me/following?type=artist&limit=50${after ? '&after=' + after : ''}`)
          out.push(...((j.artists?.items ?? []) as any[]).map((a) => a.name as string))
          after = j.artists?.cursors?.after ?? ''
          if (!after) break
        }
        return out
      },
      albums: async () => (await pages('/me/albums?limit=50', 6)).filter((x) => x.album?.name).map((x) => ({ title: x.album.name as string, artist: (x.album.artists?.[0]?.name ?? '') as string, art: x.album.images?.[0]?.url as string | undefined })),
    },
    search: async (q) => {
      // limit 10: newer Spotify apps in development mode reject anything higher ("Invalid limit")
      const r = await api(`/search?type=track&limit=10&q=${encodeURIComponent(q)}`)
      const j = await r.json()
      if (!r.ok) throw new Error('Spotify search: ' + (j?.error?.message ?? r.status))
      return (j.tracks?.items ?? []).map(toTrack)
    },
    // needs the user-top-read / user-read-recently-played scopes; sessions created before they were added just get no rows until reconnect
    home: async () => {
      const get = async (p: string) => { try { const r = await api(p); return r.ok ? await r.json() : null } catch { return null } }
      const [top, recent] = await Promise.all([get('/me/top/tracks?limit=12&time_range=short_term'), get('/me/player/recently-played?limit=30')])
      const seen = new Set<string>()
      const recents: Track[] = (recent?.items ?? []).map((i: any) => toTrack(i.track)).filter((t: Track) => !seen.has(t.id) && seen.add(t.id))
      return [
        { title: 'Recently played on Spotify', provider: 'spotify' as const, tracks: recents.slice(0, 12) },
        { title: 'Your top tracks', provider: 'spotify' as const, tracks: (top?.items ?? []).map(toTrack) },
      ].filter((s) => s.tracks.length)
    },
    play: async (t, ok = () => true) => {
      await init()
      if (ghosting) { ghosting = false; await player?.setVolume(vol) } // a normal play: the sound is back
      if (!ok()) return
      await api(`/me/player/play?device_id=${deviceId}`, { method: 'PUT', body: JSON.stringify({ uris: [t.uri] }) })
      if (!ok()) await player?.pause() // replaced while the request was in flight
    },
    setVolume: (v) => { vol = v; if (!ghosting) player?.setVolume(v) },
    // Silent play: Spotify counts it as a listen (history, Wrapped) while you hear the same song from elsewhere with effects.
    ghost: async (t) => {
      if (!t) { if (ghosting) { ghosting = false; await player?.pause(); await player?.setVolume(vol) } return }
      await init()
      ghosting = true
      await player?.setVolume(0)
      await api(`/me/player/play?device_id=${deviceId}`, { method: 'PUT', body: JSON.stringify({ uris: [t.uri] }) })
    },
    ghostSync: async ({ paused, seek }) => {
      if (!ghosting) return
      if (seek != null) await player?.seek(seek)
      if (paused === true) await player?.pause()
      else if (paused === false) await player?.resume()
    },
    pause: async () => { await player?.pause() },
    resume: async () => { await player?.resume() },
    seek: async (ms) => { await player?.seek(ms) },
    onState: (f) => { cb = f },
  }
}
