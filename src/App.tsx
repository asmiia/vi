import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Lenis from 'lenis'
import type { CSSProperties } from 'react'
import type { ArtistPage, Card, Provider, ProviderId, SearchExtra, Section, Track } from './types'
import { appleProvider } from './providers/apple'
import { localProvider } from './providers/local'
import { spotifyFree, spotifyProvider } from './providers/spotify'
import { webProvider } from './providers/web'
import { emit as emitPlugin, pluginSources } from './lib/plugins'
import { demoSections, demoTracks } from './lib/demo'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { LogicalSize } from '@tauri-apps/api/dpi'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import { listen } from '@tauri-apps/api/event'
import { isTauri, rust } from './lib/native'
import { checkForUpdate } from './lib/updater'
import { setEq, setFx } from './lib/eq'
import { override, setOverride, ytId } from './lib/overrides'
import MadeForYou, { MadeGrid } from './pages/MadeForYou'
import { allMusic, useMadeForYou } from './lib/weekly'
import { findTrack, loadPlays, useListenLog } from './lib/stats'
import { useRgb } from './lib/rgb'
import { flush as flushScrobbles, nowPlaying } from './lib/lastfm'
import Library from './pages/Library'
import PlaylistMenu from './components/PlaylistMenu'
import Recommended from './components/Recommended'
import VideoHost from './components/VideoHost'
import Brand from './components/Brand'
import PanelCards from './components/PanelCards'
import VirtualRows from './components/VirtualRows'
import ContextMenu, { type CtxItem } from './components/ContextMenu'
import Select from './components/Select'
import { loadSaved, savedTrack, storeSaved, type Saved } from './lib/downloads'
import { applyTheme } from './lib/theme'
import { aiIntro, aiReady, choose, intro, prepareSay, say, stopSay, type DjCtx } from './lib/dj'
import { setArtistImage, useArtistBanner, useArtistImages } from './lib/artistImages'
import { img } from './lib/imgcache'
import { rank } from './lib/rank'
import { dedupe } from './lib/dedupe'
import { matchOnYouTube } from './lib/spotifyMatch'
import PlayerBar, { MiniSeek, type Repeat } from './components/PlayerBar'
import { LyricsPreview, LyricsView, MiniLyric } from './pages/LyricsPage'
import { defaults, loadSettings, saveSettings, type Settings } from './lib/settings'
import { albumKey, load, mainArtist, posStore, save, slim, trackKey as key, uid, type Playlist, type SavedAlbum } from './lib/store'
import { I, IC } from './components/icons'
import { Anon, Art, CardShelf, DjLogo, COLORS, ProvIcon, Danger, Shelf, dominant, fmt, hue, total, Ex } from './components/ui'
import { lazyPage, whenIdle } from './lib/lazy'

const SettingsPage = lazyPage(() => import('./pages/SettingsPage'))
const Recap = lazyPage(() => import('./pages/Recap'))
const Onboarding = lazyPage(() => import('./pages/Onboarding'))
const PluginDirectory = lazyPage(() => import('./components/PluginDirectory'))
const ImportDialog = lazyPage(() => import('./components/ImportDialog'))
const Discography = lazyPage(() => import('./pages/Discography'))
const NowFull = lazyPage(() => import('./pages/NowFull'))
const AudioEditor = lazyPage(() => import('./components/AudioEditor'))
const ProfilePage = lazyPage(() => import('./pages/ProfilePage'))

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e))

interface View { searched: boolean; q: string; listTitle: string | null; results: Track[]; sources: boolean; settings: boolean; profile?: boolean; plId: string | null; artist: string | null; disco: boolean }

const HISTORY = 'vinyl.history'
const LIKED = 'vinyl.liked'
const PLAYLISTS = 'vinyl.playlists'
const FOLLOWED = 'vinyl.followed'
const SPFOL = 'vinyl.sp.followed'
const SPPL = 'vinyl.sp.playlists'
const HOME = 'vinyl.home'

const engineId = (t: Track | null | undefined) => t?.via?.provider ?? t?.provider

const sameSong = (a: Track, b: Track) => { const n = (x: Track) => (x.title.replace(/[\(\[].*?[\)\]]/g, '') + '|' + x.artist.split(/,|&/)[0]).toLowerCase().replace(/[^\p{L}\p{N}|]+/gu, ''); return n(a) === n(b) }
const MADE_ALL = 'Made for you · all'
const asClip = (t: Track): Track => ({ ...t, clip: true })

export default function App() {
  const providers = useMemo<Provider[]>(
    () => [webProvider('youtube', 'YouTube'), webProvider('soundcloud', 'SoundCloud'), spotifyProvider(), appleProvider(), localProvider(), ...pluginSources], [])
  const byId = (id: ProviderId) => providers.find((p) => p.id === id)!

  const warm = (x: Track, urgent?: boolean) => {
    if (x.provider === 'spotify' && (settings.spotifyFx || spotifyFree())) { void matchOnYouTube(x, (q) => byId('youtube').search(q)).then((m) => m && byId('youtube').prefetch?.(m, urgent)); return }
    providers.find((p) => p.id === x.provider)?.prefetch?.(x, urgent)
  }
  const demo = import.meta.env.DEV && new URLSearchParams(location.search).has('demo')

  const [, bump] = useState(0)
  const [filter, setFilter] = useState<ProviderId | 'all'>('all')
  const [q, setQ] = useState('')
  const [results, setResults] = useState<Track[]>(demo ? demoTracks : [])
  const [searched, setSearched] = useState(false)
  const [history, setHistory] = useState<Track[]>(() => (demo ? demoTracks.slice(0, 6) : load<Track[]>(HISTORY, [])))
  const [liked, setLiked] = useState<Track[]>(() => load<Track[]>(LIKED, []))
  const [playlists, setPlaylists] = useState<Playlist[]>(() => load<Playlist[]>(PLAYLISTS, []))
  const [remotePl, setRemotePl] = useState<Playlist[]>(() => load<Playlist[]>(SPPL, []).map((p) => ({ ...p, tracks: [], loaded: false })))
  const last = useRef(demo ? null : load<{ track: Track; queue: Track[]; pos: number } | null>('vinyl.last', null))
  const pendingResume = useRef(!!last.current)
  const [now, setNow] = useState<Track | null>(demo ? demoTracks[0] : last.current?.track ?? null)
  const [tint, setTint] = useState<string | null>(null)
  const [playing, setPlaying] = useState(false)

  const coverTried = useRef(new Set<string>())
  useEffect(() => {
    if (!now?.clip || coverTried.current.has(now.id)) return
    coverTried.current.add(now.id)
    const cur = now
    byId('youtube').search(`${cur.artist} ${cur.title}`).then((r) => {
      const hit = r.find((x) => !x.clip && x.art && sameSong(x, cur))
      if (hit?.art) { setNow((n) => (n && n.id === cur.id ? { ...n, art: hit.art } : n)); setHistory((h) => h.map((x) => (x.id === cur.id ? { ...x, art: hit.art } : x))) }
    }).catch(() => {})
  }, [now])
  const [priv, setPriv] = useState(false)
  const playingRef = useRef(false)
  const [panel, setPanel] = useState(true)
  const [playFrom, setPlayFrom] = useState<{ name: string; plId: string | null; tracks: Track[] } | null>(null)
  const ctxRefs = useRef<{ lists: Track[][]; title: string; plId: string | null }>({ lists: [], title: '', plId: null })
  const ctxName = useRef<string | null>(null)
  const [panelShown, setPanelShown] = useState(true)
  useEffect(() => { if (panel) { setPanelShown(true); return } const id = window.setTimeout(() => setPanelShown(false), 320); return () => window.clearTimeout(id) }, [panel])
  const [sources, setSources] = useState(false)
  const [err, setErr] = useState('')
  const [settings, setSettings] = useState<Settings>(loadSettings)
  const [showSettings, setShowSettings] = useState(false)
  const [moreProfile, setMoreProfile] = useState(false)
  const [showProfile, setShowProfile] = useState(false)
  const [showImport, setShowImport] = useState(false)
  const [onboard, setOnboard] = useState(() => !demo && !localStorage.getItem('vi.onboarded'))
  useEffect(() => { const f = () => setOnboard(true); addEventListener('vi-onboard', f); return () => removeEventListener('vi-onboard', f) }, [])
  const [sections, setSections] = useState<Section[]>(demo ? demoSections : load<Section[]>(HOME, []))
  const [listTitle, setListTitle] = useState<string | null>(null)
  const [plId, setPlId] = useState<string | null>(null)
  const [artist, setArtist] = useState<string | null>(null)
  const [pinned, setPinned] = useState<string[]>(() => load<string[]>('vinyl.pinned', []))
  useEffect(() => { save('vinyl.pinned', pinned) }, [pinned])
  const [followed, setFollowed] = useState<string[]>(() => load<string[]>(FOLLOWED, []))
  const [toast, setToast] = useState('')
  useEffect(() => {
    const made = new Map<Element, Lenis>()
    const hook = () => document.querySelectorAll('.main, .right').forEach((el) => {
      if (made.has(el)) return
      made.set(el, new Lenis({ wrapper: el as HTMLElement, content: el as HTMLElement, autoRaf: true, lerp: 0.12, allowNestedScroll: true }))
    })
    hook()
    const mo = new MutationObserver(() => { made.forEach((l, el) => { if (!el.isConnected) { l.destroy(); made.delete(el) } }); hook() })
    mo.observe(document.body, { childList: true, subtree: true })
    return () => { mo.disconnect(); made.forEach((l) => l.destroy()) }
  }, [])
  const [chart, setChart] = useState<Track[]>(() => { try { const c = JSON.parse(localStorage.getItem('vi-billboard') || 'null'); return c?.tracks ?? [] } catch { return [] } })
  useEffect(() => {
    if (!isTauri) return
    try { const c = JSON.parse(localStorage.getItem('vi-billboard') || 'null'); if (c && Date.now() - c.at < 6 * 3600e3 && c.tracks.length) return } catch { void 0 }
    rust<Track[]>('billboard_hot100', { limit: 30 }).then((tracks) => { if (!tracks.length) return; setChart(tracks); localStorage.setItem('vi-billboard', JSON.stringify({ at: Date.now(), tracks })) }).catch(() => {})
  }, [])

  const [notes, setNotes] = useState<{ text: string; bad: boolean; at: number }[]>([])
  const [bellOpen, setBellOpen] = useState(false)
  const [unread, setUnread] = useState(0)
  const logNote = (text: string, bad: boolean) => { if (!text) return; setNotes((l) => [{ text, bad, at: Date.now() }, ...l.filter((n) => n.text !== text)].slice(0, 40)); setUnread((n) => n + 1) }
  const [searching, setSearching] = useState(false)
  const [sf, setSf] = useState<ProviderId | 'all'>('all')
  const [back, setBack] = useState<View[]>([])
  const [fwd, setFwd] = useState<View[]>([])
  const [menu, setMenu] = useState<{ track: Track; x: number; y: number } | null>(null)
  const [lyricsOpen, setLyricsOpen] = useState(false)
  const [picture, setPicture] = useState(false)
  const [vFull, setVFull] = useState(false)
  const [ctx, setCtx] = useState<{ x: number; y: number; items: CtxItem[] } | null>(null)
  const [lq, setLq] = useState('')

  const artistCache = useRef(new Map<string, ArtistPage | null>())
  const artistIds = useRef(new Map<string, string>())
  const [aData, setAData] = useState<ArtistPage | null>(null)
  const [moreSongs, setMoreSongs] = useState(false)
  const artistPending = useRef(new Map<string, Promise<ArtistPage | null>>())

  const loadArtist = (name: string): Promise<ArtistPage | null> => {
    const id = artistIds.current.get(name)

    const known = id ? undefined : [nowRef.current, ...history, ...liked, ...results].find((t) => t && mainArtist(t.artist).toLowerCase() === name.toLowerCase())
    const key = id ? `${name}${id}` : known ? `${name}\u0002${known.title}` : name
    if (artistCache.current.has(key)) return Promise.resolve(artistCache.current.get(key) ?? null)
    const run = artistPending.current.get(key) ?? (() => {
      const first = (id && /^\d+$/.test(id)) || (!id && known?.provider === 'soundcloud') ? 'sc_artist' : 'yt_artist'
      const norm = (x: string) => x.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
      const has = (p: ArtistPage) => !!known && p.songs.some((x) => norm(x.title).includes(norm(known.title)) || norm(known.title).includes(norm(x.title)))
      const pr = rust<ArtistPage>(first, { name: key })

        .then(async (p) => (known && !id && !has(p) ? await rust<ArtistPage>(first === 'sc_artist' ? 'yt_artist' : 'sc_artist', { name }).then((o) => (has(o) ? o : p)).catch(() => p) : p))
        .catch(() => rust<ArtistPage>(first === 'sc_artist' ? 'yt_artist' : 'sc_artist', { name: id ? key : name }))
        .then((p0) => { const p = { ...p0, videos: p0.videos.map(asClip), live: p0.live.map(asClip) }; artistCache.current.set(key, p); setArtistImage(name, p.image); return p as ArtistPage | null })
        .catch(() => { artistCache.current.set(key, null); return null })
        .finally(() => artistPending.current.delete(key))
      artistPending.current.set(key, pr)
      return pr
    })()
    return run
  }
  const artistHover = useRef<ReturnType<typeof setTimeout>>()
  const prefetchArtist = (name: string) => { if (!isTauri || demo) return; clearTimeout(artistHover.current); artistHover.current = setTimeout(() => { void loadArtist(name) }, 140) }
  useEffect(() => {
    setAData(null)
    setMoreSongs(false)
    if (!artist || !isTauri || demo) return
    let alive = true
    void loadArtist(artist).then((p) => { if (alive) setAData(p) })
    return () => { alive = false }
  }, [artist])
  const [starting, setStarting] = useState(false)
  const [sort, setSort] = useState<'added' | 'title' | 'artist' | 'duration'>('added')
  useEffect(() => { setLq('') }, [plId, listTitle])
  const [lyFull, setLyFull] = useState(false)
  const [shuffle, setShuffle] = useState(() => load<boolean>('vinyl.shuffle', false))
  const [repeat, setRepeat] = useState<Repeat>(() => load<Repeat>('vinyl.repeat', 'off'))
  useEffect(() => { save('vinyl.shuffle', shuffle) }, [shuffle])
  useEffect(() => { save('vinyl.repeat', repeat) }, [repeat])
  const [savedAlbums, setSavedAlbums] = useState<SavedAlbum[]>(() => load<SavedAlbum[]>('vinyl.albums', []))
  useEffect(() => { save('vinyl.albums', savedAlbums) }, [savedAlbums])
  const albumMeta = useRef(new Map<string, SavedAlbum>())
  const savedIds = useMemo(() => new Set(savedAlbums.map((a) => a.id)), [savedAlbums])
  const toggleAlbum = (a: SavedAlbum) => { setSavedAlbums((l) => (l.some((x) => x.id === a.id) ? l.filter((x) => x.id !== a.id) : [a, ...l])); setToast(savedIds.has(a.id) ? `Removed "${a.title}" from your library` : `Saved "${a.title}" to your library`) }
  const [extra, setExtra] = useState<SearchExtra | null>(null)
  const [st, setSt] = useState<'all' | 'songs' | 'artists' | 'albums' | 'playlists' | 'videos' | 'profiles'>('all')
  const [qmode, setQmode] = useState<'now' | 'queue'>('now')
  const [qtab, setQtab] = useState<'queue' | 'recent'>('queue')
  const [qv, setQv] = useState<Track[]>([])
  const userQ = useRef<Track[]>([])
  const [uqv, setUqv] = useState<Track[]>([])
  const lastCtx = useRef<Track | null>(null)
  const [downloads, setDownloads] = useState<Saved[]>(loadSaved)
  const [editing, setEditing] = useState<{ path: string; title: string } | null>(null)
  const [dlPct, setDlPct] = useState<Record<string, number>>({})
  useEffect(() => { storeSaved(downloads) }, [downloads])
  const [disco, setDisco] = useState(false)
  const [discoTab, setDiscoTab] = useState<'popular' | 'albums' | 'singles'>('popular')
  const [fullscreen, setFullscreen] = useState(false)

  const nowRef = useRef<Track | null>(null)
  const xfRef = useRef({ sec: 0, on: false })
  const xfDone = useRef('')
  const aheadDone = useRef('')
  const queueRef = useRef<Track[]>([])
  const endedRef = useRef(false)
  const onEndRef = useRef<() => void>(() => {})

  useEffect(() => {
    if (demo || !settings.prefetch) return
    const t = setTimeout(() => {
      const n = new Map<string, number>()
      loadPlays().forEach((p) => n.set(p.k, (n.get(p.k) ?? 0) + 1))
      const top = [...n.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k]) => loadPlays().find((p) => p.k === k)).map((p) => p && findTrack(p.title, p.artist)).filter((x): x is Track => !!x)
      const resume = last.current ? [last.current.track, ...last.current.queue.slice(0, 2)] : []
      ;[...resume, ...top].slice(0, 7).forEach((x) => warm(x))
    }, 7000)
    return () => clearTimeout(t)
  }, [])

  useEffect(() => {
    if (!shuffle || !now || demo) { shufNext.current = null; return }
    const q2 = queueRef.current
    if (q2.length < 2 || !q2.some((t) => key(t) === key(now))) return
    if (shufNext.current?.from === key(now)) return
    let n: Track
    do { n = q2[Math.floor(Math.random() * q2.length)] } while (key(n) === key(now))
    shufNext.current = { from: key(now), track: n }
    if (settingsRef.current.prefetch) warm(n)
  }, [shuffle, now ? key(now) : ''])
  useEffect(() => { const t = setTimeout(flushScrobbles, 10000); return () => clearTimeout(t) }, [])
  const toggleRef = useRef<() => void>(() => {})
  const [sleepAt, setSleepAt] = useState<number | 'song' | null>(null)
  const sleepAtRef = useRef<number | 'song' | null>(null)
  const hot = useRef<Record<string, () => void>>({})
  const shuffleRef = useRef(false)
  const shufNext = useRef<{ from: string; track: Track } | null>(null)
  const repeatRef = useRef<Repeat>('off')
  const searchRef = useRef<HTMLInputElement>(null)
  const prevQ = useRef('')
  const searchId = useRef(0)
  const [rpcTick, setRpcTick] = useState(0)
  const playSeq = useRef(0)
  shuffleRef.current = shuffle
  const settingsRef = useRef(settings)
  settingsRef.current = settings
  repeatRef.current = repeat

  const set = (p: Partial<Settings>) => setSettings((s) => { const n = { ...s, ...p }; saveSettings(n); return n })
  const likedSet = useMemo(() => new Set(liked.map(key)), [liked])
  const userPl = plId && plId !== 'liked' ? playlists.find((p) => p.id === plId) ?? null : null
  const remoteOpen = plId?.startsWith('sp:') ? remotePl.find((p) => p.id === plId) ?? null : null
  const plTracks = plId === 'liked' ? liked : userPl ? userPl.tracks : remoteOpen ? remoteOpen.tracks : null
  const list = plTracks ?? (searched ? results : history)

  useEffect(() => {
    const l = last.current
    if (!l) return
    nowRef.current = l.track
    queueRef.current = l.queue
    setQv(l.queue)
    posStore.set({ positionMs: l.pos, durationMs: l.track.durationMs })
  }, [])
  useEffect(() => {
    if (demo) return
    let savedQueue: Track[] | null = null
    let queueJson = ''
    const persist = () => {
      const t = nowRef.current
      if (!t) return
      if (savedQueue !== queueRef.current) { savedQueue = queueRef.current; queueJson = JSON.stringify(queueRef.current.slice(0, 150).map(slim)) }
      try { localStorage.setItem('vinyl.last', `{"track":${JSON.stringify(slim(t))},"queue":${queueJson},"pos":${Math.round(pendingResume.current ? last.current?.pos ?? 0 : posStore.get().positionMs)}}`) } catch { }
    }
    persist()
    const iv = setInterval(persist, 4000)
    addEventListener('beforeunload', persist)
    document.addEventListener('visibilitychange', persist)
    return () => { clearInterval(iv); removeEventListener('beforeunload', persist); document.removeEventListener('visibilitychange', persist) }
  }, [now, playing])

  useEffect(() => {
    providers.forEach((p) => p.onState((s) => {
      if (engineId(nowRef.current) !== p.id) { if (s.playing && !(p.id === 'spotify' && nowRef.current?.via)) p.pause().catch(() => {}); return }

      const xf = xfRef.current
      const curT = nowRef.current

      if (curT && s.playing && s.durationMs > 60000 && s.positionMs >= s.durationMs - 40000 && aheadDone.current !== key(curT) && settingsRef.current.prefetch) {
        aheadDone.current = key(curT)
        const q = queueRef.current, i = q.findIndex((x) => key(x) === key(curT))
        const nx = userQ.current[0] ?? (shuffleRef.current ? (shufNext.current?.from === key(curT) ? shufNext.current.track : undefined) : repeatRef.current !== 'one' ? q[i + 1] : undefined)
        const pr = nx && providers.find((x) => x.id === engineId(nx))
        if (nx && pr?.keep) void pr.keep(nx).catch(() => {})
      }
      if (xf.on && xf.sec > 0 && sleepAtRef.current !== 'song' && s.playing && s.durationMs > xf.sec * 2000 + 5000 && s.positionMs >= s.durationMs - xf.sec * 1000 && curT && xfDone.current !== key(curT) && repeatRef.current !== 'one') {
        xfDone.current = key(curT)
        providers.forEach((q) => q.xfade?.(xf.sec))
        onEndRef.current()
        return
      }
      setPlaying(s.playing)
      if (s.playing && s.positionMs > 50) setStarting(false)
      posStore.set({ positionMs: s.positionMs, durationMs: s.durationMs })
      if (s.playing) endedRef.current = false
      else if (s.durationMs > 0 && s.positionMs >= s.durationMs - 700 && !endedRef.current) {
        endedRef.current = true
        onEndRef.current()
      }
    }))
    if (demo) posStore.set({ positionMs: 96000, durationMs: demoTracks[0].durationMs })
  }, [providers, demo])

  useEffect(() => {
    if (!isTauri) return
    const un = listen<{ uri: string; pct: number }>('dl-progress', (e) => setDlPct((m) => (e.payload.uri in m ? { ...m, [e.payload.uri]: e.payload.pct } : m)))
    return () => { un.then((f) => f()) }
  }, [])
  useEffect(() => { whenIdle(() => [SettingsPage, Recap, PluginDirectory, ImportDialog, Discography, NowFull, ProfilePage, AudioEditor].forEach((x) => x.warm())) }, [])
  useEffect(() => { if (!demo && !import.meta.env.DEV) { const t = setTimeout(() => checkForUpdate(), 8000); return () => clearTimeout(t) } }, [])
  const [upd, setUpd] = useState<{ version: string; install: () => Promise<void> } | null>(null)
  const [updBusy, setUpdBusy] = useState(false)
  useEffect(() => {
    const h = (e: Event) => setUpd((e as CustomEvent).detail)
    addEventListener('vi-update', h)
    return () => removeEventListener('vi-update', h)
  }, [])
  useEffect(() => {
    const note = (e: Event) => { setToast((e as CustomEvent<string>).detail); setTimeout(() => setToast(''), 6000) }
    addEventListener('vi-note', note)
    return () => removeEventListener('vi-note', note)
  }, [])
  useEffect(() => {
    const on = (e: Event) => setPicture((e as CustomEvent<boolean>).detail)
    addEventListener('vi-picture', on)
    return () => removeEventListener('vi-picture', on)
  }, [])
  const [quiet, setQuiet] = useState(false)
  useEffect(() => { const f = (e: Event) => setQuiet((e as CustomEvent<boolean>).detail); addEventListener('vi-quiet', f); return () => removeEventListener('vi-quiet', f) }, [])
  useEffect(() => { providers.forEach((p) => p.setVideo?.(settings.video && !quiet)) }, [providers, settings.video, quiet])
  useEffect(() => { if (!picture || engineId(now) !== 'youtube') setVFull(false) }, [picture, now])
  useEffect(() => {
    const onCtx = (e: MouseEvent) => {
      if (e.defaultPrevented) return
      const el = e.target as HTMLElement
      const field = el.closest('input, textarea') as HTMLInputElement | HTMLTextAreaElement | null
      if (field && !['range', 'checkbox', 'color', 'button'].includes((field as HTMLInputElement).type)) {
        e.preventDefault()
        const sel = field.selectionStart !== field.selectionEnd
        const ro = field.readOnly || field.disabled
        field.focus()
        setCtx({ x: e.clientX, y: e.clientY, items: [
          { label: 'Cut', disabled: !sel || ro, onClick: () => { document.execCommand('cut') } },
          { label: 'Copy', disabled: !sel, onClick: () => { document.execCommand('copy') } },
          { label: 'Paste', disabled: ro, onClick: () => { navigator.clipboard?.readText().then((t) => { field.focus(); document.execCommand('insertText', false, t) }).catch(() => {}) } },
          { line: true, label: '', onClick: () => {} },
          { label: 'Select all', onClick: () => field.select() },
        ] })
      } else e.preventDefault()
    }
    addEventListener('contextmenu', onCtx)
    return () => removeEventListener('contextmenu', onCtx)
  }, [])
  useEffect(() => logNote(toast, false), [toast])
  useEffect(() => logNote(err, true), [err])
  useEffect(() => { if (!err) return; const t = setTimeout(() => setErr(''), 9000); return () => clearTimeout(t) }, [err])
  const yt = providers.find((p) => p.id === 'youtube')
  const showVideo = picture && engineId(now) === 'youtube' && !!yt?.videoEl
  useEffect(() => { emitPlugin('track', now) }, [now])
  useEffect(() => { emitPlugin('state', { playing }) }, [playing])
  playingRef.current = playing
  sleepAtRef.current = sleepAt
  useEffect(() => {
    if (sleepAt === null || typeof sleepAt === 'string') return
    const id = window.setInterval(() => { if (Date.now() >= sleepAt) { setSleepAt(null); if (playingRef.current) toggleRef.current() } }, 1000)
    return () => window.clearInterval(id)
  }, [sleepAt])

  useEffect(() => {
    if (!isTauri || demo || !settings.discord || !/^\d{17,20}$/.test(settings.discordId)) { if (isTauri) rust('discord_clear').catch(() => {}); return }
    if (!now || !playing || priv) { rust('discord_clear').catch(() => {}); return }
    let stop = false, timer = 0, tries = 0
    const send = () => {
      const start = Date.now() - posStore.get().positionMs
      rust('discord_set', {
        clientId: settings.discordId, title: now.title, artist: now.artist, album: now.album ?? '', art: now.art ?? '',
        startMs: start, endMs: now.durationMs > 0 ? start + now.durationMs : 0,
      }).catch(() => { if (!stop && tries++ < 40) timer = window.setTimeout(send, 15000) })
    }
    send()
    return () => { stop = true; window.clearTimeout(timer) }
  }, [now, playing, rpcTick, settings.discord, settings.discordId, demo, priv])

  useEffect(() => { save(HISTORY, history.map(slim)) }, [history])
  useEffect(() => { save(FOLLOWED, followed) }, [followed])
  useEffect(() => { save(SPPL, remotePl.map((p) => ({ ...p, tracks: [], loaded: false }))) }, [remotePl.length])

  const followedRef = useRef<string[]>([])
  followedRef.current = followed
  const syncSpotify = async () => {
    const sp = providers.find((p) => p.id === 'spotify')
    const lib = sp?.library
    if (demo || !sp || !lib || !sp.connected()) return
    const report = (e: unknown) => setErr(msg(e))
    lib.playlists().then((ps) => setRemotePl((old) => ps.map((p) => {
      const id = 'sp:' + p.id
      const prev = old.find((o) => o.id === id)
      return { id, name: p.name, tracks: prev?.tracks ?? [], remote: 'spotify' as const, editable: p.editable, count: p.count, art: p.art, loaded: prev?.loaded }
    }))).catch(report)
    lib.liked().then((rows) => setLiked((l) => [...rows, ...l.filter((t) => t.provider !== 'spotify')].sort((a, b) => (b.added ?? 0) - (a.added ?? 0)))).catch(report)
    lib.albums?.().then((rows) => setSavedAlbums((old) => [...rows.map((r) => ({ id: albumKey(r.title, r.artist), title: r.title, artist: r.artist, art: r.art, from: 'spotify' as const })).filter((r) => !old.some((o) => o.id === r.id)), ...old])).catch(() => {})
    lib.following().then((names) => {
      const had = new Set(followedRef.current)
      save(SPFOL, names.filter((x) => !had.has(x) || load<string[]>(SPFOL, []).includes(x)))
      setFollowed((f) => [...new Set([...f, ...names])])
    }).catch(() => {})
  }
  useEffect(() => {
    if (!plId?.startsWith('sp:')) return
    const pl = remotePl.find((p) => p.id === plId)
    if (!pl || pl.loaded) return
    providers.find((p) => p.id === 'spotify')?.library?.playlistTracks(plId.slice(3))
      .then((ts) => setRemotePl((ps) => ps.map((p) => (p.id === plId ? { ...p, tracks: ts, loaded: true } : p))))
      .catch((e) => setErr(msg(e)))
  }, [plId, remotePl.length])
  useEffect(() => { save(LIKED, liked.map(slim)) }, [liked])
  useEffect(() => { save(PLAYLISTS, playlists.map((p) => ({ ...p, tracks: p.tracks.map(slim) }))) }, [playlists])

  useEffect(() => {
    const e = settings.eq
    setEq(e)
    if (isTauri) rust('eq_set', { on: e.on, preamp: e.preamp, gains: e.gains }).catch(() => {})
  }, [settings.eq])

  useEffect(() => { setFx(settings.fx) }, [settings.fx])
  useEffect(() => { applyTheme(settings) }, [settings.themeFont, settings.themeFontCustom, settings.themeOpacity, settings.themeBlur, settings.themeMesh, settings.panelTint, settings.customCss])

  useEffect(() => { providers.forEach((p) => p.setVolume?.(settings.volume ** 2)) }, [providers, settings.volume])

  useEffect(() => {
    if (!isTauri) return
    const un = listen<string>('vinyl-status', (e) => setToast(e.payload))
    return () => { un.then((f) => f()) }
  }, [])

  useEffect(() => {
    if (settings.accent) return setTint(settings.accent)
    if (!now) return setTint(null)
    let alive = true
    ;(now.art ? dominant(now.art) : Promise.resolve(null)).then((c) => alive && setTint(c ?? `hsl(${hue(now.title)} 55% 62%)`))
    return () => { alive = false }
  }, [now, settings.accent])
  useEffect(() => {
    tint ? document.documentElement.style.setProperty('--tint', tint) : document.documentElement.style.removeProperty('--tint')
  }, [tint])

  useEffect(() => {
    const el = document.documentElement
    const mq = matchMedia('(prefers-color-scheme: dark)')
    const apply = () => { el.dataset.theme = settings.theme === 'auto' ? (mq.matches ? 'dark' : 'light') : settings.theme }
    apply()
    mq.addEventListener('change', apply)
    return () => mq.removeEventListener('change', apply)
  }, [settings.theme])
  useEffect(() => {
    const el = document.documentElement
    el.style.setProperty('--bg-o', String(settings.bg / 100))
    el.style.setProperty('--ly', { small: '22px', medium: '30px', large: '40px' }[settings.lyricsSize])
    el.dataset.compact = settings.compact ? '1' : ''
    el.dataset.motion = settings.reduceMotion ? 'reduced' : ''
  }, [settings.bg, settings.lyricsSize, settings.compact, settings.reduceMotion])

  useEffect(() => {
    const z = settings.scale / 100
    if (isTauri) { getCurrentWebview().setZoom(z).catch(() => {}); return }
    const r = document.getElementById('root')!
    r.style.zoom = z === 1 ? '' : String(z)
    r.style.height = z === 1 ? '' : `calc(100vh / ${z})`
  }, [settings.scale])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement
      const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName)
      if (e.key === 'Escape') { setMenu(null); setLyricsOpen(false); return }
      if (((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') || (e.key === '/' && !typing && !e.ctrlKey && !e.metaKey)) { e.preventDefault(); searchRef.current?.focus(); searchRef.current?.select(); return }
      if (e.code === 'Space' && !typing && el.tagName !== 'BUTTON') { e.preventDefault(); toggleRef.current(); return }
      if (!typing && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const h = hot.current
        const k = e.key.toLowerCase()
        const run = e.shiftKey && e.key === 'ArrowRight' ? h.next : e.shiftKey && e.key === 'ArrowLeft' ? h.prev : e.shiftKey && e.key === 'ArrowUp' ? h.volUp : e.shiftKey && e.key === 'ArrowDown' ? h.volDown
          : !e.shiftKey && e.key === 'ArrowRight' && el.tagName !== 'BUTTON' ? h.seekFwd : !e.shiftKey && e.key === 'ArrowLeft' && el.tagName !== 'BUTTON' ? h.seekBack
          : !e.shiftKey && k === 'm' ? h.mute : !e.shiftKey && k === 'l' ? h.like : !e.shiftKey && k === 'q' ? h.queue : !e.shiftKey && k === 's' ? h.shuffle : !e.shiftKey && k === 'r' ? h.repeat : null
        if (run) { e.preventDefault(); run(); return }
      }
      if (!(e.ctrlKey || e.metaKey)) return
      const d = e.key === '=' || e.key === '+' ? 10 : e.key === '-' ? -10 : e.key === '0' ? 0 : null
      if (d === null) return
      e.preventDefault()
      setSettings((s) => {
        const n = { ...s, scale: d === 0 ? 100 : Math.max(70, Math.min(160, s.scale + d)) }
        saveSettings(n)
        return n
      })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const dragLeft = (e: React.PointerEvent) => {
    e.preventDefault()
    document.documentElement.classList.add('resizing')
    const move = (ev: PointerEvent) => set({ leftW: Math.round(Math.max(264, Math.min(480, ev.clientX - 8))) })
    const up = () => { document.documentElement.classList.remove('resizing'); window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up) }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  const dragRight = (e: React.PointerEvent) => {
    e.preventDefault()
    const move = (ev: PointerEvent) => {
      const max = Math.min(720, window.innerWidth - 640)
      set({ rightW: Math.round(Math.max(260, Math.min(max, window.innerWidth - ev.clientX - 8))) })
    }
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up) }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  const anyConnected = demo || providers.some((p) => p.connected())

  const homeBy = useRef<Record<string, Section[]> | null>(null)
  homeBy.current ??= sections.reduce<Record<string, Section[]>>((m, s) => ((m[s.provider] ??= []).push(s), m), {})
  const loadHome = async (only?: Provider) => {
    if (demo) return
    await Promise.allSettled(providers.filter((p) => p.connected() && (!only || p === only)).map(async (p) => {
      const rows = await p.home()
      if (!rows.length) return
      homeBy.current![p.id] = rows
      const flat = providers.flatMap((x) => homeBy.current![x.id] ?? [])
      setSections(flat)
      save(HOME, flat)
    }))
  }

  useEffect(() => {
    let t: ReturnType<typeof setTimeout>
    const on = (e: Event) => { clearTimeout(t); t = setTimeout(() => providers.filter((p) => (e as CustomEvent<string[]>).detail.includes(p.id)).forEach((p) => void loadHome(p)), 700) }
    addEventListener('vi-plugin-setting', on)
    return () => { clearTimeout(t); removeEventListener('vi-plugin-setting', on) }
  }, [providers])
  useEffect(() => {

    providers.forEach((p) => p.init?.().then(() => { bump((n) => n + 1); loadHome(p) }))

    const sp = providers.find((p) => p.id === 'spotify')
    if (sp?.connected()) { loadHome(sp); setTimeout(() => void syncSpotify(), 1500) }
  }, [])

  useEffect(() => {
    if (demo || !isTauri) return
    void (async () => {
      try {
        const { getVersion } = await import('@tauri-apps/api/app')
        const [rel] = await (await fetch('https://api.github.com/repos/asmiia/vi/releases?per_page=1')).json()
        const num = (v: string) => v.replace(/^v/, '').split('.').map(Number)
        const [n, c] = [num(rel.tag_name), num(await getVersion())]
        const d = n.findIndex((x, k) => x !== c[k])
        if (d >= 0 && n[d] > c[d]) window.dispatchEvent(new CustomEvent('vi-note', { detail: `Vi ${rel.tag_name} is out: github.com/asmiia/vi/releases` }))
      } catch { }
    })()
  }, [])

  const search = async (query = q) => {
    const id = ++searchId.current
    setSources(false)
    setSearching(true)
    setSf('all')
    if (demo) { setResults(demoTracks.filter((t) => `${t.title} ${t.artist}`.toLowerCase().includes(query.toLowerCase()))); setSearched(true); setSearching(false); return }
    setExtra(null)
    setSt('all')
    if (isTauri && /^https?:\/\//i.test(query.trim())) {
      try {
        const r = await rust<{ kind: string; title: string; name?: string; tracks: Track[] }>('resolve_link', { url: query.trim() })
        if (id !== searchId.current) return
        if (r.kind === 'artist' && r.name) { setSearching(false); openArtist(r.name); return }
        if (r.kind === 'list') { setSearching(false); showAll(r.title, r.tracks); return }
        setResults(r.tracks); setErr('')
      } catch (e) { if (id !== searchId.current) return; setResults([]); setErr(msg(e)) }
      setSearched(true); setSearching(false)
      return
    }
    if (isTauri && query.trim()) rust<SearchExtra>('search_all', { query }).then((x) => { if (id === searchId.current) setExtra({ ...x, videos: x.videos.map(asClip) }) }).catch(() => {})
    const settled = await Promise.allSettled(providers.filter((p) => p.connected()).map((p) => p.search(query)))
    if (id !== searchId.current) return
    const errs = settled.flatMap((r) => (r.status === 'rejected' ? [msg(r.reason)] : []))

    const lists = settled.map((r) => (r.status === 'fulfilled' ? r.value : []))
    const mixed: Track[] = []
    for (let i = 0; mixed.length < lists.reduce((n, l) => n + l.length, 0); i++) lists.forEach((l) => { if (l[i]) mixed.push(l[i]) })
    const withArt = (t: Track): Track => (t.art || t.provider !== 'youtube' || !/^[\w-]{11}$/.test(t.id) ? t : { ...t, art: `https://i.ytimg.com/vi/${t.id}/mqdefault.jpg` })
    const merged = rank(dedupe(mixed, settings.preferSource || undefined).map(withArt), query)
    setResults(merged)
    if (settings.prefetch) merged.slice(0, 2).forEach((t) => warm(t))
    setErr(errs[0] ?? '')
    setSearched(true)
    setSearching(false)
  }

  const snap = (): View => ({ searched, q, listTitle, results, sources, settings: showSettings, profile: showProfile, plId, artist, disco })
  const apply = (v: Partial<View>) => {
    setLyricsOpen(false)
    if (v.q !== undefined) { prevQ.current = v.q; setQ(v.q) }
    if (v.searched !== undefined) setSearched(v.searched)
    if (v.listTitle !== undefined) setListTitle(v.listTitle)
    if (v.results !== undefined) setResults(v.results)
    if (v.sources !== undefined) setSources(v.sources)
    if (v.settings !== undefined) setShowSettings(v.settings)
    if (v.plId !== undefined) setPlId(v.plId)
    if (v.artist !== undefined) setArtist(v.artist)
    setDisco(v.disco ?? false)
    setShowProfile(v.profile ?? false)
  }
  const visit = (v: Partial<View>) => { setBack((b) => [...b, snap()].slice(-30)); setFwd([]); apply(v) }
  const goBack = () => { const v = back[back.length - 1]; if (!v) return; setBack(back.slice(0, -1)); setFwd((f) => [snap(), ...f]); apply(v) }
  const goFwd = () => { const [v, ...rest] = fwd; if (!v) return; setFwd(rest); setBack((b) => [...b, snap()]); apply(v) }
  const goHome = () => visit({ searched: false, sources: false, settings: false, listTitle: null, plId: null, artist: null, q: '' })
  const openPl = (id: string) => visit({ plId: id, listTitle: null, artist: null, sources: false, settings: false })
  const openSearch = (text: string) => { visit({ searched: true, q: text, listTitle: null, plId: null, artist: null, sources: false, settings: false }); search(text) }
  const openArtist = (name: string, id?: string) => { if (id && (/^UC/.test(id) || /^\d+$/.test(id))) artistIds.current.set(name, id); else artistIds.current.delete(name); visit({ searched: true, q: '', listTitle: null, plId: null, artist: name, sources: false, settings: false }); search(name) }
  const toggleFollow = (name: string) => setFollowed((f) => (f.includes(name) ? f.filter((x) => x !== name) : [name, ...f]))

  useEffect(() => {
    if (q === prevQ.current) return
    prevQ.current = q
    const t = setTimeout(() => {
      if (!q.trim()) { if (searched && !listTitle && !plId && !artist) apply({ searched: false }); return }
      if (!(searched && !listTitle && !sources && !showSettings && !plId && !artist)) { setBack((b) => [...b, snap()].slice(-30)); setFwd([]) }
      apply({ settings: false, sources: false, listTitle: null, plId: null, artist: null })
      search(q)
    }, 280)
    return () => clearTimeout(t)
  }, [q])

  const connect = async (p: Provider) => {
    setErr('')
    try {
      await p.connect()
      p.setVolume?.(settings.volume ** 2)
      bump((n) => n + 1)
      loadHome()
      if (p.id === 'spotify') void syncSpotify()
      if (p.id === 'local') search('')
    } catch (e) {
      setErr(msg(e))
    }
  }

  const disconnect = async (p: Provider) => {
    playSeq.current++
    delete homeBy.current![p.id]
    if (engineId(now) === p.id || now?.provider === p.id) {
      await p.pause()
      nowRef.current = null
      setNow(null)
      setPlaying(false)
      posStore.set({ positionMs: 0, durationMs: 0 })
    }
    await p.disconnect()
    if (p.id === 'spotify') {

      const mine = new Set(load<string[]>(SPFOL, []))
      setRemotePl([])
      setLiked((l) => l.filter((t) => t.provider !== 'spotify'))
      setSavedAlbums((l) => l.filter((a) => a.from !== 'spotify'))
      setFollowed((f) => f.filter((x) => !mine.has(x)))
      save(SPFOL, [])
      if (plId?.startsWith('sp:')) goHome()
    }
    setResults((r) => r.filter((t) => t.provider !== p.id))
    setHistory((h) => h.filter((t) => t.provider !== p.id))
    setSections((s) => s.filter((x) => x.provider !== p.id))
    save(HOME, sections.filter((x) => x.provider !== p.id))
    bump((n) => n + 1)
  }

  const likelyNext = (t: Track): Track[] => {
    const q2 = queueRef.current
    const at = q2.findIndex((x) => key(x) === key(t))
    const ahead = at >= 0 ? q2.slice(at + 1, at + 4) : []
    const recs = sections.find((s) => s.provider === t.provider)?.tracks.slice(0, 2) ?? []
    const counts = new Map<string, number>()
    history.forEach((h) => { const a = mainArtist(h.artist); counts.set(a, (counts.get(a) ?? 0) + 1) })
    const fav = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0]
    const favTrack = history.find((h) => mainArtist(h.artist) === fav && key(h) !== key(t))
    const seen = new Set([key(t)])
    return [...ahead, ...recs, favTrack].filter((x): x is Track => !!x && !seen.has(key(x)) && !!seen.add(key(x))).slice(0, 6)
  }
  const play = async (t0: Track, ctx?: Track[]) => {
    let t = t0
    if (ctx) {
      if (ctx !== queueRef.current) {
        const here = ctxRefs.current.lists.includes(ctx)
        const name = ctxName.current ?? (here ? ctxRefs.current.title : '')
        setPlayFrom(name ? { name, plId: ctxName.current === null && here ? ctxRefs.current.plId : null, tracks: ctx } : null)
      }
    } else if (!queueRef.current.some((x) => key(x) === key(t0))) setPlayFrom(null)
    ctxName.current = null
    const my = ++playSeq.current
    pendingResume.current = false
    xfDone.current = ''
    stopSay()
    if (djPlaying.current) djPlaying.current = false
    else setDjOn(false)
    const stale = () => my !== playSeq.current
    queueRef.current = ctx ?? list
    setQv(queueRef.current)
    if (queueRef.current.some((x) => key(x) === key(t))) lastCtx.current = t
    nowRef.current = t
    setNow(t)
    setHistory((h) => [t, ...h.filter((x) => key(x) !== key(t) && !sameSong(x, t))].slice(0, 30))
    setPlaying(true)
    setStarting(true)
    posStore.set({ positionMs: 0, durationMs: t.durationMs })
    if (demo) return setStarting(false)
    endedRef.current = false
    setErr('')

    if (t0.provider === 'spotify' && (settings.spotifyFx || spotifyFree())) {
      const m = await matchOnYouTube(t0, (q) => byId('youtube').search(q))
      if (stale()) return
      if (m) { t = { ...t0, via: m }; nowRef.current = t; setNow(t) }
      else if (!spotifyFree()) window.dispatchEvent(new CustomEvent('vi-note', { detail: 'No exact YouTube copy found: playing the Spotify audio (no effects)' }))
    }

    const eng = engineId(t)!
    await Promise.all(providers.filter((p) => p.id !== eng && !(t.via && p.id === 'spotify')).map((p) => p.pause().catch(() => {})))
    if (stale()) return
    try { await byId(eng).play(t.via ?? t, () => !stale()) } catch (e) { if (!stale()) { setErr(msg(e)); setStarting(false) } return }
    if (stale()) return
    if (t.via) byId('spotify').ghost?.(t0).catch(() => {})
    if (settings.prefetch) likelyNext(t).forEach((x) => warm(x))
  }

  const hoverTimer = useRef<ReturnType<typeof setTimeout>>()
  const warmed = useRef(new Set<string>())

  const hoverWarm = useCallback((t: Track | null, around?: Track[]) => {
    clearTimeout(hoverTimer.current)
    if (!t || !settings.prefetch || demo) return
    hoverTimer.current = setTimeout(() => {
      const i = around ? around.findIndex((x) => key(x) === key(t)) : -1
      const order = [t, ...(i >= 0 ? around!.slice(i + 1, i + 3) : [])]
      order.forEach((x, j) => {
        if (warmed.current.has(key(x))) return
        warmed.current.add(key(x))
        warm(x, j === 0)
      })
    }, 60)
  }, [providers, settings.prefetch, demo])
  const playRef = useRef(play)
  playRef.current = play
  const stablePlay = useCallback((t: Track, ctx?: Track[]) => { playRef.current(t, ctx) }, [])

  const seek = (ms: number) => {
    posStore.set({ ...posStore.get(), positionMs: ms })
    setRpcTick((n) => n + 1)
    if (!demo && nowRef.current) {
      byId(engineId(nowRef.current)!).seek(ms)
      if (nowRef.current.via) byId('spotify').ghostSync?.({ seek: ms }).catch(() => {})
    }
  }
  const toggle = () => {
    if (!now) return
    if (demo) return setPlaying((p) => !p)
    if (pendingResume.current) {
      const at = last.current?.pos ?? 0
      pendingResume.current = false
      void play(now, queueRef.current.length ? queueRef.current : [now]).then(() => { if (at > 3000) seek(at) })
      return
    }
    setStarting(false)
    if (now.via) byId('spotify').ghostSync?.({ paused: playing }).catch(() => {})
    return playing ? byId(engineId(now)!).pause() : byId(engineId(now)!).resume()
  }
  toggleRef.current = toggle
  hot.current = {
    next: () => step(1), prev: () => step(-1),
    volUp: () => set({ volume: Math.min(1, +(settings.volume + 0.05).toFixed(2)) }), volDown: () => set({ volume: Math.max(0, +(settings.volume - 0.05).toFixed(2)) }),
    mute: () => set({ volume: settings.volume === 0 ? 0.7 : 0 }),
    like: () => { if (now) toggleLike(now) },
    queue: () => { if (panel && qmode === 'queue') setPanel(false); else { setQmode('queue'); setPanel(true) } },
    shuffle: () => setShuffle((x) => !x), repeat: () => setRepeat((r) => (r === 'off' ? 'all' : r === 'all' ? 'one' : 'off')),
    seekBack: () => seek(Math.max(0, posStore.get().positionMs - 5000)), seekFwd: () => seek(posStore.get().positionMs + 5000),
  }

  const step = (d: 1 | -1) => {
    const cur = nowRef.current
    if (d === -1 && cur && posStore.get().positionMs > 3000) return seek(0)
    if (d === 1 && userQ.current.length) { const [first, ...more] = userQ.current; setUserQ(more); play(first, queueRef.current.length ? queueRef.current : list); return }
    const q2 = queueRef.current.length ? queueRef.current : list
    if (!q2.length) return
    const base = cur && q2.some((t) => key(t) === key(cur)) ? cur : lastCtx.current
    const i = base ? q2.findIndex((t) => key(t) === key(base)) : -1
    let n: Track | undefined
    if (shuffleRef.current && q2.length > 1) {
      const pre = shufNext.current
      if (d === 1 && cur && pre && pre.from === key(cur) && q2.some((t) => key(t) === key(pre.track))) n = pre.track
      else do { n = q2[Math.floor(Math.random() * q2.length)] } while (cur && key(n) === key(cur))
    } else n = q2[i + d] ?? (repeatRef.current === 'all' ? q2[d === 1 ? 0 : q2.length - 1] : undefined)
    if (n) return play(n, q2)

    if (d === 1 && cur && settings.autoplay) {
      const seen = new Set([...q2, ...history.slice(0, 50)].map(key))
      void djRadio(cur).then((more) => {
        const fresh = more.filter((t) => !seen.has(key(t))).slice(0, 25)
        if (fresh.length && nowRef.current && key(nowRef.current) === key(cur)) play(fresh[0], [...q2, ...fresh])
      })
    }
  }

  const media = useRef({ play: () => {}, pause: () => {}, prev: () => {}, next: () => {}, seek: (_ms: number) => {} })
  useEffect(() => {
    if (!isTauri) return
    let off = false
    import('@tauri-apps/plugin-global-shortcut').then(({ register }) => {
      if (off) return
      const on = (k: string, f: () => void) => register(k, (e) => { if (e.state === 'Pressed') f() }).catch(() => {})
      on('CommandOrControl+Alt+Space', () => toggleRef.current())
      on('CommandOrControl+Alt+Right', () => media.current.next())
      on('CommandOrControl+Alt+Left', () => media.current.prev())
    })
    return () => { off = true; import('@tauri-apps/plugin-global-shortcut').then((m) => m.unregisterAll()).catch(() => {}) }
  }, [])
  media.current = { play: () => { if (!playing) toggle() }, pause: () => { if (playing) toggle() }, prev: () => step(-1), next: () => step(1), seek }
  useEffect(() => {
    if (!('mediaSession' in navigator)) return
    const ms = navigator.mediaSession
    const on = (a: MediaSessionAction, f: MediaSessionActionHandler) => { try { ms.setActionHandler(a, f) } catch { } }
    on('play', () => media.current.play())
    on('pause', () => media.current.pause())
    on('previoustrack', () => media.current.prev())
    on('nexttrack', () => media.current.next())
    on('seekto', (d) => { if (d.seekTime != null) media.current.seek(d.seekTime * 1000) })
    on('seekbackward', () => media.current.seek(Math.max(0, posStore.get().positionMs - 10000)))
    on('seekforward', () => media.current.seek(posStore.get().positionMs + 10000))
  }, [])
  useEffect(() => {
    if (!('mediaSession' in navigator)) return
    navigator.mediaSession.metadata = now ? new MediaMetadata({ title: now.title, artist: now.artist, album: now.album ?? '', artwork: now.art ? [{ src: now.art, sizes: '512x512' }] : [] }) : null
  }, [now])
  useEffect(() => { if ('mediaSession' in navigator) navigator.mediaSession.playbackState = !now ? 'none' : playing ? 'playing' : 'paused' }, [now, playing])

  const djCount = useRef(0)
  const [djOn, setDjOn] = useState(false)
  const [djTalk, setDjTalk] = useState<{ title: string } | null>(null)
  const djPlaying = useRef(false)
  const djPeek = useRef<{ from: string; track: Track; line?: string } | null>(null)

  const djWarm = (t: Track) => {
    const p = providers.find((x) => x.id === t.provider)
    if (p?.keep) void p.keep(t); else warm(t, true)
  }
  useEffect(() => { if (!settings.dj) setDjOn(false) }, [settings.dj])
  xfRef.current = { sec: settings.crossfade || (settings.gapless ? 0.6 : 0), on: settings.autoplay && !(settings.dj && djOn) }
  const djCtx = (cur: Track | null, n: number, note?: 'switch'): DjCtx => ({ history, top: topNames, followed, cur, hour: new Date().getHours(), count: n, note })
  const djRadio = async (t: Track): Promise<Track[]> => {
    const s = t.via ?? t
    if (!isTauri) return []
    return (s.provider === 'soundcloud' ? rust<Track[]>('sc_related', { id: s.id }) : s.provider === 'youtube' ? rust<Track[]>('yt_radio', { videoId: s.id }) : Promise.resolve([] as Track[])).catch(() => [] as Track[])
  }
  const djSay = async (title: string, text: string) => { setDjTalk({ title }); try { await say(text, settings) } finally { setDjTalk(null) } }
  const djPlay = (t: Track, ctx: Track[]) => { djPlaying.current = true; play(t, ctx) }
  const djLine = async (next: Track, cx: DjCtx, lead = '') => {
    const l = (aiReady(settings) && isTauri ? await aiIntro(next, cx, settings).catch(() => null) : null) ?? intro(next, cx)
    return `${lead} ${l}`.trim()
  }
  const djPause = () => { const c = nowRef.current; if (c) void byId(engineId(c)!).pause().catch(() => {}); setPlaying(false) }
  const startDj = async () => {
    if (!isTauri) return
    const my = ++playSeq.current
    setDjOn(true)
    djCount.current = 0
    const seed = nowRef.current ?? history[0]
    djPause()
    let cands = seed ? await djRadio(seed) : []
    if (!cands.length && fresh) cands = fresh.page.songs
    const next = choose(cands, djCtx(null, 0)) ?? cands[0]
    if (!next) { setErr('The DJ needs a little listening history first: play a few songs, then start it.'); setDjOn(false); return }
    djWarm(next)
    await djSay('Welcome', await djLine(next, djCtx(null, 0), "Hey, it's your DJ. I'll play what you love and surprise you now and then."))
    if (playSeq.current !== my) return
    djCount.current = 1
    djPlay(next, [next])
  }

  const djSwitch = async () => {
    const cur = nowRef.current
    const my = ++playSeq.current
    const recentArtists = new Set(history.slice(0, 6).map((h) => mainArtist(h.artist).toLowerCase()))
    const pool = [...liked, ...history].filter((t) => (t.provider === 'youtube' || t.provider === 'soundcloud') && !recentArtists.has(mainArtist(t.artist).toLowerCase()))
    const seed = pool.length ? pool[Math.floor(Math.random() * pool.length)] : cur
    djPause()
    const cands = [...(seed ? await djRadio(seed) : []), ...(seed && seed !== cur ? [seed] : [])]
    const cx = djCtx(cur, djCount.current, 'switch')
    const next = choose(cands, cx) ?? seed ?? undefined
    if (!next) return
    djWarm(next)
    await djSay('DJ', await djLine(next, cx))
    if (playSeq.current !== my) return
    djCount.current++
    djPlay(next, [next])
  }

  useEffect(() => {
    if (!djOn || !settings.dj || !now || djTalk) return
    const cur = now
    let alive = true
    const t = setTimeout(async () => {
      const queued = userQ.current[0]
      const next = queued ?? choose(await djRadio(cur), djCtx(cur, djCount.current))
      if (!alive || !next) return
      djPeek.current = { from: key(cur), track: next }
      djWarm(next)
      const n = djCount.current
      if (settings.dj && n % settings.djEvery === 0) {
        const line = await djLine(next, djCtx(cur, n))
        if (alive) { djPeek.current = { from: key(cur), track: next, line }; prepareSay(line, settings) }
      }
    }, 6000)
    return () => { alive = false; clearTimeout(t) }
  }, [now && key(now), djOn, settings.dj])
  const djBusy = useRef(false)
  const djButton = () => {
    if (djBusy.current) return
    djBusy.current = true
    void (djOn ? djSwitch() : startDj()).finally(() => { djBusy.current = false })
  }
  const djNext = async () => {
    const cur = nowRef.current
    const my = playSeq.current
    const queued = userQ.current[0]
    let next: Track | undefined = queued
    let ready = ''
    if (!next && cur) { const pk = djPeek.current; if (pk && pk.from === key(cur)) { next = pk.track; ready = pk.line ?? '' } else next = choose(await djRadio(cur), djCtx(cur, djCount.current)) }
    if (!next) return step(1)
    djWarm(next)
    const n = djCount.current++
    if (n % settings.djEvery === 0) {
      setStarting(true)
      await djSay('DJ', ready || await djLine(next, djCtx(cur, n)))
      if (playSeq.current !== my) return
    }
    if (queued) { djPlaying.current = true; step(1) }
    else djPlay(next, [...queueRef.current.filter((x) => key(x) !== key(next!)), next])
  }
  onEndRef.current = () => {
    if (sleepAtRef.current === 'song') { setSleepAt(null); return }
    if (repeatRef.current === 'one' && nowRef.current) return play(nowRef.current, queueRef.current)
    if (settings.autoplay) { if (settings.dj && djOn) void djNext(); else step(1) }
  }

  useListenLog(now, playing)
  useRgb(tint, playing, { on: settings.rgb, mode: settings.rgbMode, color: settings.rgbColor, wled: settings.rgbWled, openrgb: settings.rgbOpenrgb })
  useEffect(() => { if (now) nowPlaying(now) }, [now ? key(now) : ''])

  const [mini, setMini] = useState(false)
  const miniPrev = useRef<{ w: number; h: number } | null>(null)
  const toggleMini = async () => {
    if (!isTauri) { setMini((m) => !m); return }
    const w = getCurrentWindow()
    try {
      if (!mini) {
        if (await w.isFullscreen()) await w.setFullscreen(false)
        const sz = await w.innerSize(); const f = await w.scaleFactor()
        miniPrev.current = { w: sz.width / f, h: sz.height / f }
        await w.setMinSize(new LogicalSize(330, 76))
        await w.setSize(new LogicalSize(440, 96))
        await w.setAlwaysOnTop(true)
        setMini(true)
      } else {
        await w.setAlwaysOnTop(false)
        await w.setMinSize(new LogicalSize(720, 520))
        const p = miniPrev.current ?? { w: 1200, h: 780 }
        await w.setSize(new LogicalSize(p.w, p.h))
        setMini(false)
      }
    } catch (e) { setErr(msg(e)) }
  }
  const nowFullOpen = lyricsOpen && lyFull && !!now && !showSettings
  const toggleFullscreen = async () => {
    if (isTauri) {
      const w = getCurrentWindow()
      const f = await w.isFullscreen()
      await w.setFullscreen(!f)
      setFullscreen(!f)
    } else if (document.fullscreenElement) { document.exitFullscreen(); setFullscreen(false) } else { document.documentElement.requestFullscreen(); setFullscreen(true) }
  }

  const toggleLike = (t: Track) => {
    const lib = byId('spotify').library
    if (t.provider === 'spotify' && lib && byId('spotify').connected()) lib.setLiked(t, !likedSet.has(key(t))).catch((e) => setErr(msg(e)))
    likeLocal(t)
  }
  const likeLocal = (t: Track) => setLiked((l) => (l.some((x) => key(x) === key(t)) ? l.filter((x) => key(x) !== key(t)) : [{ ...slim(t), added: Date.now() }, ...l]))

  const toggleInRemote = (id: string, t: Track) => {
    const lib = byId('spotify').library
    const pl = remotePl.find((p) => p.id === id)
    if (!lib || !pl) return
    if (t.provider !== 'spotify') { setErr('Only Spotify songs can be added to Spotify playlists'); return }
    const has = pl.tracks.some((x) => key(x) === key(t))
    lib.setInPlaylist(id.slice(3), t, !has)
      .then(() => setRemotePl((ps) => ps.map((p) => (p.id !== id ? p : { ...p, count: (p.count ?? p.tracks.length) + (has ? -1 : 1), tracks: has ? p.tracks.filter((x) => key(x) !== key(t)) : [...p.tracks, { ...t, added: Date.now() }] }))))
      .catch((e) => setErr(msg(e)))
  }
  const toggleInPl = (id: string, t: Track) =>
    setPlaylists((ps) => ps.map((p) => (p.id !== id ? p : { ...p, tracks: p.tracks.some((x) => key(x) === key(t)) ? p.tracks.filter((x) => key(x) !== key(t)) : [...p.tracks, { ...slim(t), added: Date.now() }] })))
  const createPl = (name: string, t?: Track) => {
    const p: Playlist = { id: uid(), name, tracks: t ? [{ ...slim(t), added: Date.now() }] : [] }
    setPlaylists((ps) => [...ps, p])
    return p
  }
  const newPlaylist = () => { const p = createPl(`My playlist #${playlists.length + 1}`); openPl(p.id) }
  const importLibrary = (name: string, tracks: Track[], art?: string) => {
    const p: Playlist = { id: uid(), name, art, tracks: tracks.map((t) => ({ ...slim(t), added: Date.now() })) }
    setPlaylists((ps) => [...ps, p])
    openPl(p.id)
    setToast(`Imported ${tracks.length} songs into "${name}"`)
  }
  const renamePl = (id: string, name: string) => setPlaylists((ps) => ps.map((p) => (p.id === id ? { ...p, name } : p)))
  const deletePl = (id: string) => { setPlaylists((ps) => ps.filter((p) => p.id !== id)); goHome() }
  const openMenu = (t: Track, e: React.MouseEvent) => { e.stopPropagation(); setMenu({ track: t, x: e.clientX, y: e.clientY }) }

  const pickCover = (id: string) => pickImage(320, (art) => setPlaylists((ps) => ps.map((p) => (p.id === id ? { ...p, art } : p))))
  const pickImage = (n: number, done: (dataUrl: string) => void) => {
    const inp = document.createElement('input')
    inp.type = 'file'; inp.accept = 'image/*'
    inp.onchange = () => {
      const f = inp.files?.[0]; if (!f) return
      const url = URL.createObjectURL(f), im = new Image()
      im.onload = () => {
        const c = document.createElement('canvas'); c.width = c.height = n
        const k = Math.max(n / im.width, n / im.height), w = im.width * k, h = im.height * k
        c.getContext('2d')!.drawImage(im, (n - w) / 2, (n - h) / 2, w, h)
        URL.revokeObjectURL(url)
        done(c.toDataURL('image/jpeg', 0.85))
      }
      im.onerror = () => { URL.revokeObjectURL(url); setErr('That image could not be read') }
      im.src = url
    }
    inp.click()
  }
  const [vidAsk, setVidAsk] = useState<Track | null>(null)
  const reloadVideo = () => { const y = byId('youtube'); if (settings.video && y.setVideo) void y.setVideo(false).then(() => y.setVideo!(true)) }

  const coverMenu = (t: Track, e: React.MouseEvent) => {
    e.preventDefault()
    const o = override(t)
    setCtx({ x: e.clientX, y: e.clientY, items: [
      { label: 'Change cover…', onClick: () => pickImage(640, (art) => setOverride(t, { art })) },
      ...(o?.art ? [{ label: 'Use the original cover', onClick: () => setOverride(t, { art: '' }) }] : []),
      ...(engineId(t) === 'youtube' ? [{ label: 'Change music video…', onClick: () => setVidAsk(t) }] : []),
      ...(o?.video ? [{ label: 'Use the video Vi found', onClick: () => { setOverride(t, { video: '' }); reloadVideo() } }] : []),
    ] })
  }

  const libMenu = useCallback((kind: 'liked' | 'playlist' | 'artist' | 'album', id: string, e: React.MouseEvent) => {
    e.preventDefault()
    const say = (m: string) => { setToast(m); setTimeout(() => setToast(''), 2500) }
    const uniq = (ts: Track[]) => { const seen = new Set<string>(); return ts.filter((t) => !seen.has(key(t)) && !!seen.add(key(t))) }
    const mine = [...liked, ...playlists.flatMap((p) => p.tracks), ...history]
    const playIt = (ts: Track[]) => { if (ts.length) playRef.current(ts[0], ts) }
    const shuffled = (ts: Track[]) => { const r = [...ts]; for (let i = r.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [r[i], r[j]] = [r[j], r[i]] } return r }
    const queueIt = (ts: Track[], next: boolean) => {
      const ks = new Set(ts.map(key)), rest = userQ.current.filter((x) => !ks.has(key(x)))
      setUserQ(next ? [...ts, ...rest] : [...rest, ...ts]); say(`${ts.length} ${ts.length === 1 ? 'song' : 'songs'} ${next ? 'play next' : 'added to the queue'}`)
    }
    const copyIt = (ts: Track[]) => navigator.clipboard?.writeText(ts.map((t) => `${t.artist} - ${t.title}`).join('\n')).then(() => say('Song list copied'), () => say('Could not copy'))
    const line = { line: true, label: '', onClick: () => {} }
    const dl = (ts: Track[]): CtxItem => {
      const todo = ts.filter((t) => { const src = t.via ?? t; return (src.provider === 'youtube' || src.provider === 'soundcloud') && !downloads.some((d) => d.uri === src.uri) })
      return { label: todo.length ? `Download ${todo.length} ${todo.length === 1 ? 'song' : 'songs'}` : 'Download', disabled: !todo.length, onClick: () => {
        if (todo.length > 40 && !window.confirm(`Download ${todo.length} songs to this computer?`)) return
        todo.forEach((t, i) => window.setTimeout(() => downloadTrack(t), i * 2500))
      } }
    }
    const set = (ts: Track[]): CtxItem[] => [
      { label: 'Play', disabled: !ts.length, onClick: () => playIt(ts) },
      { label: 'Shuffle play', disabled: !ts.length, onClick: () => playIt(shuffled(ts)) },
      { label: 'Play next', disabled: !ts.length, onClick: () => queueIt(ts, true) },
      { label: 'Add to queue', disabled: !ts.length, onClick: () => queueIt(ts, false) },
    ]
    const pin = (k: string): CtxItem => pinned.includes(k)
      ? { label: 'Unpin from the top', onClick: () => setPinned((p) => p.filter((x) => x !== k)) }
      : { label: 'Pin to the top', onClick: () => setPinned((p) => [...p, k]) }
    let items: CtxItem[] = []
    if (kind === 'liked') items = [{ label: 'Open', onClick: () => openPl('liked') }, ...set(liked), dl(liked), line, { label: 'Copy song list', disabled: !liked.length, onClick: () => copyIt(liked) }]
    else if (kind === 'playlist') {
      const p = [...playlists, ...remotePl].find((x) => x.id === id)
      if (!p) return
      items = [{ label: 'Open', onClick: () => openPl(id) }, ...set(p.tracks), dl(p.tracks), line, pin('p' + id), { label: 'Copy song list', disabled: !p.tracks.length, onClick: () => copyIt(p.tracks) }]
      if (!p.remote) items.push(
        { label: 'Change cover…', onClick: () => pickCover(id) },
        { label: 'Rename', onClick: () => { openPl(id); setTimeout(() => { const el = document.querySelector<HTMLInputElement>('.h1in'); el?.focus(); el?.select() }, 150) } },
        { label: 'Duplicate', onClick: () => { const c = createPl(`${p.name} (copy)`); setPlaylists((ps) => ps.map((x) => (x.id === c.id ? { ...x, tracks: [...p.tracks] } : x))); say('Playlist duplicated') } },
        line,
        { label: 'Delete playlist', danger: true, onClick: () => { if (window.confirm(`Delete "${p.name}"? This cannot be undone.`)) deletePl(id) } },
      )
    } else if (kind === 'artist') {
      const ts = uniq(mine.filter((t) => mainArtist(t.artist) === id))
      items = [{ label: 'Open artist', onClick: () => openArtist(id) }, ...set(ts), line, pin('a' + id), { label: followed.includes(id) ? 'Unfollow' : 'Follow', onClick: () => toggleFollow(id) }]
    } else {
      const a = savedAlbums.find((x) => x.id === id)
      if (!a) return
      const ts = uniq(mine.filter((t) => t.album && albumKey(t.album, t.artist) === a.id))
      items = [{ label: 'Open album', onClick: () => openSavedAlbum(a) }, ...set(ts), line, pin('b' + id), { label: 'Remove from library', danger: true, onClick: () => toggleAlbum(a) }]
    }
    setCtx({ x: e.clientX, y: e.clientY, items })
  }, [liked, playlists, remotePl, savedAlbums, history, followed, pinned])

  const profileMenu = (e: React.MouseEvent) => {
    e.preventDefault()
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
    setCtx({ x: r.right - 220, y: r.bottom + 6, items: [
      { label: (priv ? '✓ ' : '') + 'Private session', onClick: () => { setPriv(!priv); setToast(priv ? 'Private session off' : 'Private session on: hidden from Discord'); setTimeout(() => setToast(''), 3000) } },
      { line: true, label: '', onClick: () => {} },
      { label: 'Profile', onClick: () => visit({ settings: true, profile: true }) },
      { label: 'Settings', onClick: () => visit({ settings: true, profile: false }) },
    ] })
  }
  const trackMenu = (t: Track, e: React.MouseEvent, o: { list?: Track[]; remove?: boolean } = {}) => {
    e.preventDefault()
    const liked = likedSet.has(key(t))
    const items: CtxItem[] = [
      { label: 'Play', onClick: () => play(t, o.list) },
      { label: liked ? 'Remove from Liked Songs' : 'Add to Liked Songs', onClick: () => toggleLike(t) },
      { label: 'Add to playlist…', onClick: () => setMenu({ track: t, x: e.clientX, y: e.clientY }) },
      { label: 'Play next', onClick: () => enqueue(t, true) },
      { label: 'Add to queue', onClick: () => enqueue(t, false) },
      t.provider === 'local' ? { label: 'Edit audio…', onClick: () => setEditing({ path: t.uri, title: t.title }) } : { label: 'Download', onClick: () => downloadTrack(t) },
      { line: true, label: '', onClick: () => {} },
      { label: 'Go to artist', onClick: () => openArtist(mainArtist(t.artist)) },
      { label: t.album && savedIds.has(albumKey(t.album, t.artist)) ? 'Remove album from library' : 'Save album to library', disabled: !t.album, onClick: () => t.album && toggleAlbum({ id: albumKey(t.album, t.artist), title: t.album, artist: mainArtist(t.artist), art: t.art }) },
      { label: 'Open album', disabled: !t.album, onClick: () => t.album && openSavedAlbum({ id: albumKey(t.album, t.artist), title: t.album, artist: mainArtist(t.artist), art: t.art }) },
      { label: 'Copy song name', onClick: () => { navigator.clipboard?.writeText(`${t.artist} - ${t.title}`).catch(() => {}) } },
    ]
    if (t.provider === 'local') items.push({ line: true, label: '', onClick: () => {} }, { label: 'Remove from Local files', danger: true, onClick: () => { const l = byId('local'); l.removeFile?.(t.id); const gone = (x: Track) => key(x) !== key(t)
            setResults((r) => r.filter(gone)); setHistory((h) => h.filter(gone)); setLiked((v) => v.filter(gone))
            delete homeBy.current![l.id]; setSections((v) => v.filter((x) => x.provider !== 'local')); bump((n) => n + 1); void loadHome(l) } })
    if (o.remove) items.push({ line: true, label: '', onClick: () => {} }, { label: 'Remove from this list', danger: true, onClick: () => removeFromPage(t) })
    setCtx({ x: e.clientX, y: e.clientY, items })
  }
  const removeFromPage = (t: Track) => (plId === 'liked' ? toggleLike(t) : remoteOpen ? toggleInRemote(remoteOpen.id, t) : userPl && toggleInPl(userPl.id, t))

  const isHome = !searched && !sources && !showSettings && !plId
  const isSearch = searched && !listTitle && !sources && !showSettings && !plId && !artist
  const isArtist = !!artist && !sources && !showSettings && !plId
  const hero = list[0]
  const title = plId === 'liked' ? 'Liked Songs' : userPl ? userPl.name : remoteOpen ? remoteOpen.name : sources ? 'Plugins' : listTitle ?? (q || 'Your library')
  const eyebrow = plId ? 'Playlist' : sources ? 'Connect' : listTitle && /^(Discover Weekly|Release Radar|On Repeat|Time Capsule|Daily Mix \d)/.test(listTitle) ? 'Made for you' : listTitle ? 'Songs' : searched ? 'Search results' : 'Home'
  const inList = !!now && list.some((t) => key(t) === key(now))

  const shelves = useMemo(() => sections.filter((s) => filter === 'all' || s.provider === filter), [sections, filter])
  const recent = useMemo(() => history.filter((t, i, a) => a.findIndex((x) => sameSong(x, t)) === i && byId(t.provider).connected() && (filter === 'all' || t.provider === filter)), [history, filter, providers, sections])
  const quick = useMemo(() => [...(recent.length ? recent : shelves.flatMap((s) => s.tracks))].filter((t, i, a) => a.findIndex((x) => key(x) === key(t)) === i).slice(0, 8), [recent, shelves])
  const visitRef = useRef(visit)
  visitRef.current = visit
  const showAll = useCallback((title: string, tracks: Track[]) => visitRef.current({ listTitle: title, results: tracks, searched: true, sources: false, settings: false, plId: null, artist: null }), [])

  const shownProviders = providers.filter((p) => p.connected() || (p.id !== 'spotify' && p.id !== 'apple'))

  const [fresh, setFresh] = useState<{ artist: string; card: Card; image?: string; page: ArtistPage } | null>(null)
  useEffect(() => {
    if (!isTauri || demo) return
    const c = new Map<string, number>()
    history.forEach((h) => { const a = mainArtist(h.artist); c.set(a, (c.get(a) ?? 0) + 1) })
    const name = [...c.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? followed[0]
    if (!name) return
    const yr = (x: Card) => Number(/(19|20)\d{2}/.exec(x.sub)?.[0] ?? 0)

    void loadArtist(name).then((p) => {
      if (!p) return
      const newest = [...p.albums, ...p.singles].sort((a, b) => yr(b) - yr(a))[0]
      setFresh({ artist: name, card: newest ?? { id: '', title: '', sub: '' }, image: p.image, page: p })
    })
  }, [])

  const topNames = useMemo(() => {

    const c = new Map<string, number>()
    const add = (artist: string, w: number) => { const a = mainArtist(artist); if (a && a !== 'Unknown artist') c.set(a, (c.get(a) ?? 0) + w) }
    const plays = loadPlays()
    plays.forEach((p) => add(p.artist, p.ms))
    liked.forEach((t) => add(t.artist, 180_000))
    if (!plays.length) history.forEach((h) => add(h.artist, 180_000))
    return [...c.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([n]) => n)
  }, [history, liked])
  const topImgs = useArtistImages(topNames)
  const made = useMadeForYou(history, liked, topNames)
  const playRelease = (c: Card) => rust<Track[]>('yt_album', { browseId: c.id }).then((ts) => { if (ts.length) play(ts[0], ts) }).catch((e) => setErr(msg(e)))
  const homeView = (
    <div className="home">
      <div className="hchips">
        {(['all', ...shownProviders.map((p) => p.id)] as const).map((f) => (
          <button key={f} className={filter === f ? 'on' : ''} onClick={() => setFilter(f)}>{f === 'all' ? 'All' : byId(f).name}</button>
        ))}
        {filter === 'local' && <><button className="addlocal" onClick={() => connect(byId('local'))}>+ Add folder</button><button onClick={() => { const l = byId('local'); void l.addFiles?.().then(() => { bump((n) => n + 1); loadHome(); search('') }).catch((e) => setErr(msg(e))) }}>+ Add files</button></>}
      </div>
      <div className="quick">
        {settings.dj && (
          <button className="qt" onClick={djButton}>
            <div className="qthumb"><DjLogo /></div>
            <b>{djOn ? 'DJ · switch the vibe' : 'DJ'}</b>
          </button>
        )}
        {quick.length
          ? quick.map((t) => (
              <button key={key(t)} className="qt" onClick={() => play(t, quick)} onMouseEnter={() => hoverWarm(t, quick)} onMouseLeave={() => hoverWarm(null)} onContextMenu={(e) => trackMenu(t, e, { list: quick })}>
                <div className="qthumb"><Art t={t} /></div>
                <b>{t.title}<Ex t={t} /></b>
                <span className="qplay"><I d={IC.play} size={18} /></span>
              </button>
            ))
          : shownProviders.map((p) => (
              <button key={p.id} className="qt" onClick={() => !p.connected() && connect(p)}>
                <div className="qthumb brandt"><Brand id={p.id} size={56} solid /></div>
                <b>{p.name}</b>
                <small>{p.connected() ? 'Connected' : p.id === 'local' ? 'Add files' : 'Connect'}</small>
              </button>
            ))}
      </div>
      {filter === 'all' && made && <MadeForYou name={settings.profileName} radar={made.radar} weekly={made.weekly} mixes={made.mixes ?? []} onOpen={showAll} onAll={() => showAll(MADE_ALL, [])} onPlay={(t, c, name) => { ctxName.current = name; stablePlay(t, c) }} />}
      {filter === 'all' && topNames.length > 2 && <CardShelf title="Your top artists" round items={topNames.map((n) => ({ id: n, title: n, sub: 'Artist', art: topImgs[n] ?? undefined }))} onOpen={(c) => openArtist(c.title)} />}
      {recent.length > 0 && <Shelf artist={shelfArtist} title="Jump back in" tracks={recent} onPlay={stablePlay} onHover={hoverWarm} onMenu={(t, e) => trackMenu(t, e, { list: recent })} onAll={() => showAll('Recently played', recent)} />}
      {filter === 'all' && fresh && fresh.page.songs.length > 4 && <Shelf artist={shelfArtist} title={`Popular from ${fresh.artist}`} tracks={fresh.page.songs.slice(0, 18)} onPlay={(t) => play(t, fresh.page.songs.slice(0, 18))} onHover={hoverWarm} onMenu={(t, e) => trackMenu(t, e, { list: fresh.page.songs })} onAll={() => openArtist(fresh.artist)} />}
      {filter === 'all' && fresh && fresh.page.related.length > 2 && <CardShelf title="Artists you might like" round items={fresh.page.related} onOpen={(c) => openArtist(c.title)} />}
      {(filter === 'all' || filter === 'youtube') && chart.length > 0 && <Shelf artist={shelfArtist} title="Billboard Hot 100" tracks={chart} onPlay={(t) => play(t, chart)} onHover={hoverWarm} onMenu={(t, e) => trackMenu(t, e, { list: chart })} onAll={() => showAll('Billboard Hot 100', chart)} />}
      {shelves.map((s) => <Shelf artist={shelfArtist} key={s.provider + s.title} title={s.title} tracks={s.tracks} onPlay={stablePlay} onHover={hoverWarm} onMenu={(t, e) => trackMenu(t, e, { list: s.tracks })} onAll={() => showAll(s.title, s.tracks)} />)}
      {anyConnected && !recent.length && !shelves.length && <p className="hint">Nothing here yet. Search above or play something and it will show up.</p>}
    </div>
  )

  const setQueue = (a: Track[]) => { queueRef.current = a; setQv(a) }

  const setUserQ = (a: Track[]) => { userQ.current = a; setUqv(a) }
  const enqueue = (t: Track, next: boolean) => {
    const rest = userQ.current.filter((x) => key(x) !== key(t))
    setUserQ(next ? [t, ...rest] : [...rest, t])
    setToast(next ? `"${t.title}" plays next` : `Added "${t.title}" to the queue`)
    setTimeout(() => setToast(''), 2500)
  }
  const dragQ = useRef<string | null>(null)
  const moveQ = (from: string, to: string) => {
    const re = (l: Track[]) => { const a = [...l], i = a.findIndex((x) => key(x) === from), j = a.findIndex((x) => key(x) === to); if (i < 0 || j < 0 || i === j) return null; const [m] = a.splice(i, 1); a.splice(j, 0, m); return a }
    const u = re(userQ.current)
    if (u) return setUserQ(u)
    const l = re(queueRef.current)
    if (l) { queueRef.current = l; setQv(l) }
  }
  const dequeue = (t: Track) => setUserQ(userQ.current.filter((x) => key(x) !== key(t)))
  const clearQueue = () => setUserQ([])

  const openNowAlbum = () => { const n = nowRef.current; if (n?.album) openSavedAlbum({ id: albumKey(n.album, n.artist), title: n.album, artist: mainArtist(n.artist), art: n.art }) }
  const downloadTrack = (t: Track) => {
    const src = t.via ?? t
    if (!isTauri || (src.provider !== 'youtube' && src.provider !== 'soundcloud')) { setToast('Only YouTube and SoundCloud songs can be downloaded'); setTimeout(() => setToast(''), 3000); return }
    if (dlPct[src.uri] !== undefined) return
    setDlPct((m) => ({ ...m, [src.uri]: 0 }))
    setToast(`Downloading "${t.title}"…`)
    rust<{ path: string; title: string; artist: string; album?: string; art?: string; durationMs: number }>('download_track', { uri: src.uri, title: t.title, artist: t.artist, album: t.album ?? null, art: t.art ?? null, dir: settings.downloadDir || null, bin: settings.ytdlpPath || null, cookies: settings.ytCookies || null })
      .then((r) => { setDownloads((l) => [{ ...r, durationMs: r.durationMs || t.durationMs, uri: src.uri, at: Date.now() }, ...l.filter((x) => x.path !== r.path)]); setToast(`Saved "${t.title}" to your downloads`); setTimeout(() => setToast(''), 4000) })
      .catch((e) => { setToast(''); setErr(msg(e)) })
      .finally(() => setDlPct((m) => { const n = { ...m }; delete n[src.uri]; return n }))
  }

  function shelfArtist(t: Track) { return t.provider === 'radio' ? t.artist : artistLinks(t.artist) }
  const artistLinks = (names: string) => names.split(/(\s*(?:,|&| feat\.? | ft\.? | x )\s*)/i).map((part, i) => (
    i % 2 ? <span key={i}>{part}</span> : <span key={i} className="lnk" onMouseEnter={() => prefetchArtist(part.trim())} onMouseLeave={() => clearTimeout(artistHover.current)} onClick={(e) => { e.stopPropagation(); openArtist(part.trim()) }}>{part}</span>
  ))

  const found = results.filter((t) => sf === 'all' || t.provider === sf)
  const srcs = providers.filter((p) => results.some((t) => t.provider === p.id))
  const qn = q.toLowerCase().replace(/[^a-z0-9]+/g, '')
  const nm = (x: string) => x.toLowerCase().replace(/[^a-z0-9]+/g, '')

  const people: Card[] = extra ? [...extra.artists.map((c) => ({ ...c, sub: [c.sub, 'YouTube Music'].filter(Boolean).join(' · ') })), ...extra.profiles.map((c) => ({ ...c, sub: [c.sub, 'SoundCloud'].filter(Boolean).join(' · ') }))].sort((a, b) => Number(nm(b.title) === qn) - Number(nm(a.title) === qn)) : []

  const sameName = qn ? people.filter((a) => nm(a.title) === qn) : []
  const topArtist = sameName.find((a) => a.sub.endsWith(found[0]?.provider === 'soundcloud' ? 'SoundCloud' : 'YouTube Music')) ?? sameName[0]
  const top = found[0]
  const openCard = (c: Card) => { rust<Track[]>('yt_album', { browseId: c.id }).then((ts) => showAll(c.title, ts)).catch((e) => setErr(msg(e))) }
  const types: ['all' | 'songs' | 'artists' | 'albums' | 'playlists' | 'videos' | 'profiles', string, number][] = [
    ['all', 'All', 1], ['songs', 'Songs', found.length], ['artists', 'Artists', people.length], ['albums', 'Albums', extra?.albums.length ?? 0],
    ['playlists', 'Playlists', extra?.playlists.length ?? 0], ['videos', 'Videos', extra?.videos.length ?? 0],
  ]
  const showSongs = st === 'all' || st === 'songs'
  const songList = showSongs ? (st === 'all' ? found.slice(0, 8) : found) : []
  const searchView = (
    <div className={'sv' + (searching ? ' busy' : '')}>
      <div className="hchips">
        {types.filter(([, , n]) => n > 0).map(([k, l]) => <button key={k} className={st === k ? 'on' : ''} onClick={() => setSt(k)}>{l}</button>)}
      </div>
      {showSongs && srcs.length > 1 && (
        <div className="hchips sub">
          <button className={sf === 'all' ? 'on' : ''} onClick={() => setSf('all')}>Every source</button>
          {srcs.map((p) => <button key={p.id} className={sf === p.id ? 'on' : ''} onClick={() => setSf(p.id)}>{p.name}</button>)}
        </div>
      )}
      {!top && !extra ? (
        <p className="hint">{searching ? 'Searching…' : q ? `No results for “${q}”` : 'Nothing here yet.'}</p>
      ) : (
        <>
          {st === 'all' && (topArtist ? (
            <button className="topres" onClick={() => openArtist(topArtist.title, topArtist.id)}>
              <div className="tcover" style={{ borderRadius: '50%' }}>{topArtist.art ? <img src={img(topArtist.art)} alt="" /> : <Anon />}</div>
              <div><h2>{topArtist.title}</h2><span>Artist · {topArtist.sub}</span></div>
              <span className="go2"><I d={IC.play} size={26} /></span>
            </button>
          ) : top && (
            <button className="topres" onClick={() => play(top, found)}>
              <div className="tcover"><Art t={top} /></div>
              <div><h2>{top.title}</h2><span>Song · {top.artist}</span></div>
              <span className="go2"><I d={IC.play} size={26} /></span>
            </button>
          ))}
          {songList.length > 0 && <h3 className="svh">Songs</h3>}
          <div className="songs">
            {songList.map((t) => {
              const cur = !!now && key(now) === key(t)
              return (
                <div key={key(t)} className={'song' + (cur ? ' cur' : '')} onClick={() => play(t, found)} onMouseEnter={() => hoverWarm(t, found)} onMouseLeave={() => hoverWarm(null)} onContextMenu={(e) => trackMenu(t, e, { list: found })}>
                  <div className="thumb big"><Art t={t} /><span className="ovp"><I d={cur && playing ? IC.pause : IC.play} size={20} /></span></div>
                  <div className="sm"><b>{t.title}<Ex t={t} /></b><span>{artistLinks(t.artist)}</span></div>
                  <span className="stag"><ProvIcon id={t.provider} name={byId(t.provider).name} /></span>
                  <time>{t.durationMs ? fmt(t.durationMs) : ''}</time>
                  <button className={'icon add' + (likedSet.has(key(t)) ? ' on' : '')} title="Add to playlist" aria-label="Add to playlist" onClick={(e) => { e.stopPropagation(); openMenu(t, e) }}><I d={likedSet.has(key(t)) ? IC.check : IC.plusCircle} size={20} /></button>
                </div>
              )
            })}
          </div>
          {st === 'all' && found.length > 8 && <button className="seemore" onClick={() => setSt('songs')}>{`Show all ${found.length} songs`}</button>}
          {extra && (st === 'all' || st === 'artists') && <CardShelf title="Artists" round startAll={st === 'artists'} items={people} onOpen={(c) => openArtist(c.title, c.id)} />}
          {extra && (st === 'all' || st === 'albums') && <CardShelf title="Albums" startAll={st === 'albums'} items={extra.albums} onOpen={(c) => openAlbum(c, c.sub.split(' • ')[1] ?? '')} />}
          {extra && (st === 'all' || st === 'playlists') && <CardShelf title="Playlists" startAll={st === 'playlists'} items={extra.playlists} onOpen={openCard} />}
          {extra && st === 'all' && extra.videos.length > 0 && <Shelf artist={shelfArtist} title="Videos" wide tracks={extra.videos} onPlay={(t) => play(t, extra.videos)} onAll={() => setSt('videos')} onHover={hoverWarm} onMenu={(t, e) => trackMenu(t, e, { list: extra.videos })} />}
          {extra && st === 'videos' && (
            <div className="vgrid">
              {extra.videos.map((t) => (
                <button key={key(t)} className="vcard" onClick={() => play(t, extra.videos)} onMouseEnter={() => hoverWarm(t, extra.videos)} onMouseLeave={() => hoverWarm(null)} onContextMenu={(e) => trackMenu(t, e, { list: extra.videos })}>
                  <div className="vthumb"><img src={img(t.art)} alt="" loading="lazy" />{t.durationMs > 0 && <time>{fmt(t.durationMs)}</time>}<span className="go"><I d={IC.play} size={22} /></span></div>
                  <b>{t.title}<Ex t={t} /></b>
                  <span>{t.artist}{t.album ? ` • ${t.album}` : ''}</span>
                </button>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  )

  const random = (ts: Track[]) => ts[Math.floor(Math.random() * ts.length)]
  const startPlay = (ts: Track[]) => ts.length && play(shuffle ? random(ts) : ts[0], ts)
  const when = (ms?: number) => (ms ? new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '—')

  const tableFor = (ts: Track[], o: { dated: boolean; remove: boolean; empty: string }) => (
    <div className={'table' + (o.dated ? ' dated' : '')}>
      <div className="row head"><span>#</span><span>Title</span><span className="al">Album</span>{o.dated && <span className="dt">Date added</span>}<span className="d"><I d={IC.clock} size={16} /></span><span /></div>
      {(() => { const rowOf = (t: Track, i: number) => {
        const cur = !!now && key(now) === key(t)
        return (
          <div key={key(t)} className={'row' + (cur ? ' cur' : '')} onClick={() => play(t, ts)} onMouseEnter={() => hoverWarm(t, ts)} onMouseDown={() => hoverWarm(t)} onMouseLeave={() => hoverWarm(null)} onContextMenu={(e) => trackMenu(t, e, { list: ts, remove: o.remove })}>
            <span className="n">{cur && starting ? <span className="spin sm" /> : cur && playing ? <span className="pbars"><i /><i /><i /></span> : <><em>{i + 1}</em><I d={IC.play} size={16} /></>}</span>
            <span className="t"><div className="thumb"><Art t={t} /></div><div className="tt"><b>{t.title}<Ex t={t} /></b><small>{artistLinks(t.artist)}{new Set(ts.map((x) => x.provider)).size > 1 && <em className="srcchip">{byId(t.provider).name}</em>}</small></div></span>
            <span className="mut al">{t.album && <span className="lnk" onClick={(e) => { e.stopPropagation(); openSavedAlbum({ id: albumKey(t.album!, t.artist), title: t.album!, artist: mainArtist(t.artist), art: t.art }) }}>{t.album}</span>}</span>
            {o.dated && <span className="mut dt">{when(t.added)}</span>}
            <span className="d mut"><i style={{ background: COLORS[t.provider] }} title={byId(t.provider).name} />{t.durationMs ? fmt(t.durationMs) : ''}</span>
            {o.remove
              ? <button className="icon add" title="Remove" aria-label="Remove" onClick={(e) => { e.stopPropagation(); removeFromPage(t) }}><I d={IC.x} size={18} /></button>
              : <button className="icon add" title="Add to playlist" aria-label="Add to playlist" onClick={(e) => openMenu(t, e)}><I d={IC.plusCircle} size={20} /></button>}
          </div>
        )
      }
      return ts.length > 60 ? <VirtualRows count={ts.length} rowH={settings.compact ? 44 : 56} render={(i) => rowOf(ts[i], i)} /> : ts.map((t, i) => rowOf(t, i)) })()}
      {ts.length === 0 && <p className="empty">{o.empty}</p>}
    </div>
  )

  const openAlbum = (c: Card, by = aName) => {
    albumMeta.current.set(c.title, { id: albumKey(c.title, by), title: c.title, artist: by, art: c.art ?? undefined, browse: c.id })
    rust<Track[]>('yt_album', { browseId: c.id }).then((ts) => showAll(c.title, ts)).catch((e) => setErr(msg(e)))
  }
  const openSavedAlbum = (a: SavedAlbum) => {
    albumMeta.current.set(a.title, a)
    rust<Track[]>(a.browse ? 'yt_album' : 'yt_open_album', a.browse ? { browseId: a.browse } : { title: a.title, artist: a.artist }).then((ts) => showAll(a.title, ts)).catch((e) => setErr(msg(e)))
  }
  const aName = artist ?? ''
  const byArtist = results.filter((t) => t.artist.toLowerCase().includes(aName.toLowerCase()))
  const fromSearch = (byArtist.length ? byArtist : results).slice(0, 10)
  const allSongs = aData?.songs.length ? aData.songs : fromSearch
  const popular = allSongs.slice(0, moreSongs ? 10 : 5)
  const aImgs = useArtistImages(aName ? [aName] : [])
  const aBanner = useArtistBanner(aName)
  const aArt = aData?.image ?? aImgs[aName] ?? undefined
  const following = !!artist && followed.includes(artist)
  const releases = aData ? [...aData.albums, ...aData.singles] : []
  const nrm = (x: string) => x.toLowerCase().replace(/[^a-z0-9]+/g, '')
  const popularRel = (() => {
    const inTop = new Set(allSongs.slice(0, 30).map((t) => nrm(t.album ?? '')))
    const hit = releases.filter((c) => inTop.has(nrm(c.title)))
    return [...hit, ...releases.filter((c) => !hit.includes(c))].slice(0, 14)
  })()
  const discoView = aData ? <Discography name={aName} singlesLabel={aData.source === 'soundcloud' ? 'Playlists' : 'Singles & EPs'} albums={aData.albums} singles={aData.singles} savedIds={savedIds} onSave={toggleAlbum} isCur={(t) => !!now && key(now) === key(t)} onPlay={(t, l) => play(t, l)} /> : null
  const artistView = (
    <>
      <section className={'ahero' + (aBanner ? ' banner' : '')} style={{ '--hero-art': aBanner ? `url("${img(aBanner)}")` : aArt ? `url("${img(aArt)}")` : 'none' } as CSSProperties}>
        <div className="aav">{aArt ? <img src={img(aArt)} alt="" /> : <Anon />}</div>
        <div className="ainfo">
        <span className="eyebrow">Artist</span>
        <h1>{aName}</h1>
        <p>{aData?.source === 'soundcloud' ? `${(aData.followers ?? 0).toLocaleString()} followers · ${aData.songs.length} tracks${aData.singles.length ? ` · ${aData.singles.length} playlists` : ''}` : aData ? `${aData.songs.length} popular songs · ${aData.albums.length + aData.singles.length} releases · ${aData.videos.length} music videos` : searching && !results.length ? 'Loading…' : `${results.length} ${results.length === 1 ? 'song' : 'songs'} found on ${[...new Set(results.map((t) => byId(t.provider).name))].join(', ') || 'your sources'}`}</p>
        </div>
      </section>
      <div className="actions">
        {(() => { const here = !!now && (allSongs.some((t) => key(t) === key(now)) || mainArtist(now.artist) === mainArtist(aName ?? '')); const on = here && playing
          return <button className="bigplay" aria-label={on ? 'Pause' : 'Play'} disabled={!allSongs.length} onClick={() => (here ? toggle() : startPlay(allSongs))}><I d={on ? IC.pause : IC.play} size={26} /></button> })()}
        <button className={'icon' + (shuffle ? ' lit' : '')} aria-label="Shuffle" title="Shuffle" onClick={() => setShuffle((s) => !s)}><I d={IC.shuffle} size={30} /></button>
        <button className={'follow' + (following ? ' on' : '')} onClick={() => toggleFollow(aName)}>{following ? 'Following' : 'Follow'}</button>
      </div>
      <h3 className="svh pad">Popular</h3>
      {tableFor(popular, { dated: false, remove: false, empty: searching ? 'Loading…' : 'No songs found for this artist.' })}
      {allSongs.length > 5 && <button className="seemore" onClick={() => setMoreSongs((m) => !m)}>{moreSongs ? 'Show less' : 'See more'}</button>}
      {moreSongs && allSongs.length > 10 && aData?.source !== 'soundcloud' && <button className="seemore" onClick={() => showAll(`Songs · ${aName}`, allSongs)}>{`Show all ${allSongs.length} songs`}</button>}
      {aData && (
        <div className="asections">
          {aData.source === 'soundcloud' && aData.songs.length > 0 && (
            <CardShelf
              title="Discography"
              items={discoTab === 'popular' ? aData.songs.map((t) => ({ id: 'trk:' + t.id, title: t.title, sub: t.durationMs ? fmt(t.durationMs) : 'Track', art: t.art })) : discoTab === 'albums' && aData.albums.length ? aData.albums : aData.singles}
              onOpen={(c) => { if (c.id.startsWith('trk:')) { const t = aData.songs.find((x) => 'trk:' + x.id === c.id); if (t) play(t, aData.songs) } else openAlbum(c) }}
              onAll={() => (discoTab === 'popular' ? showAll(`Tracks · ${aName}`, aData.songs) : visit({ disco: true }))}
              extra={<span className="pills inline">{([['popular', 'Tracks'], ['albums', 'Albums'], ['singles', 'Playlists']] as const).filter(([k]) => k === 'popular' || (k === 'albums' ? aData.albums : aData.singles).length > 0).map(([k, l]) => <button key={k} className={discoTab === k ? 'on' : ''} onClick={() => setDiscoTab(k)}>{l}</button>)}</span>}
            />
          )}
          {aData.source !== 'soundcloud' && releases.length > 0 && (
            <CardShelf
              title="Discography" items={discoTab === 'popular' ? popularRel : discoTab === 'albums' ? aData.albums : aData.singles} onOpen={openAlbum} onAll={() => visit({ disco: true })}
              extra={<span className="pills inline">{([['popular', 'Popular releases'], ['albums', 'Albums'], ['singles', aData.source === 'soundcloud' ? 'Playlists' : 'Singles & EPs']] as const).filter(([k]) => k === 'popular' || (k === 'albums' ? aData.albums : aData.singles).length > 0).map(([k, l]) => <button key={k} className={discoTab === k ? 'on' : ''} onClick={() => setDiscoTab(k)}>{l}</button>)}</span>}
            />
          )}
          {aData.videos.length > 0 && <Shelf artist={shelfArtist} title="Music videos" wide tracks={aData.videos} onPlay={(t) => play(t, aData.videos)} onAll={() => showAll('Music videos · ' + aName, aData.videos)} onHover={hoverWarm} onMenu={(t, e) => trackMenu(t, e, { list: aData.videos })} />}
          {aData.live.length > 0 && <Shelf artist={shelfArtist} title="Live performances" wide tracks={aData.live} onPlay={(t) => play(t, aData.live)} onAll={() => showAll('Live performances · ' + aName, aData.live)} onHover={hoverWarm} onMenu={(t, e) => trackMenu(t, e, { list: aData.live })} />}
          <CardShelf title="Appears on" items={aData.appears} onOpen={openAlbum} />
          <CardShelf title="Fans also like" round items={aData.related} onOpen={(c) => openArtist(c.title)} />
        </div>
      )}
    </>
  )

  const inPage = !!plId || !!listTitle
  const lneedle = lq.trim().toLowerCase()
  const lbase = inPage && lneedle ? list.filter((t) => `${t.title} ${t.artist} ${t.album ?? ''}`.toLowerCase().includes(lneedle)) : list
  const shown = inPage && sort !== 'added'
    ? [...lbase].sort((a, b) => sort === 'duration' ? a.durationMs - b.durationMs : (sort === 'title' ? a.title : a.artist).localeCompare(sort === 'title' ? b.title : b.artist))
    : lbase
  const madeSub = listTitle && /^(Discover Weekly|Release Radar|On Repeat|Time Capsule|Daily Mix \d)/.test(listTitle)
    ? listTitle === 'Discover Weekly' ? 'New songs picked from what you play' : listTitle === 'Release Radar' ? 'New music from artists you listen to' : made?.mixes?.find((m) => m.title === listTitle)?.sub ?? ''
    : null
  ctxRefs.current = { lists: [list, lbase, shown], title: (plId || listTitle) && !sources ? title : '', plId: plId && !sources ? plId : null }
  const listView = (
    <>
      <section className="hero">
        {plId === 'liked' ? <div className="cover likedc"><I d={IC.heart} size={88} /></div>
          : hero && !sources ? <div className="cover"><Art t={hero} /></div>
          : plId ? <div className="cover"><div className="ph blank"><I d={IC.note} size={64} /></div></div> : null}
        <div className="info">
          <span className="eyebrow">{eyebrow}</span>
          {userPl
            ? <textarea className="h1in" rows={1} value={userPl.name} aria-label="Playlist name" spellCheck={false} ref={(el) => { if (el) { el.style.height = 'auto'; el.style.height = el.scrollHeight + 'px' } }} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur() } }} onChange={(e) => renamePl(userPl.id, e.target.value.replace(/\n/g, ' '))} />
            : <h1 className={title.length > 22 ? 'long' : undefined}>{title}</h1>}
          {madeSub !== null && <p className="madesub">{madeSub}</p>}
          {madeSub !== null && list.length > 0 && <p className="owner"><span className="oav vi"><img src="/logo.png" alt="" /></span><span>Made for <b>{settings.profileName || 'you'}</b> • {list.length} songs, {total(list)}</span></p>}
          {madeSub !== null ? null : plId && !sources ? <p className="owner"><span className="oav">{settings.profileImg ? <img src={settings.profileImg} alt="" /> : (settings.profileName || 'You').charAt(0).toUpperCase()}</span><b>{settings.profileName || 'You'}</b><span>{list.length ? ` • ${list.length} ${list.length === 1 ? 'song' : 'songs'}, ${total(list)}` : ''}</span></p> : <p>{sources ? 'Connect the plugins you use.' : list.length ? `${list.length} ${list.length === 1 ? 'song' : 'songs'}, ${total(list)}` : plId ? 'Add songs with the + button next to any song.' : anyConnected ? 'Search for something to play.' : 'Connect a source to get started.'}</p>}
        </div>
      </section>

      <div className="actions">
        <button className="bigplay" aria-label="Play" disabled={!list.length} onClick={() => (inList ? toggle() : startPlay(list))}>
          <I d={now && playing && inList ? IC.pause : IC.play} size={26} />
        </button>
        <button className={'icon' + (shuffle ? ' lit' : '')} aria-label="Shuffle" title="Shuffle" onClick={() => setShuffle((s) => !s)}><I d={IC.shuffle} size={30} /></button>
        {listTitle && albumMeta.current.has(listTitle) && (() => { const a = albumMeta.current.get(listTitle)!; const on = savedIds.has(a.id); return <button className={'icon' + (on ? ' lit' : '')} title={on ? 'Remove from your library' : 'Save to your library'} aria-label="Save album" onClick={() => toggleAlbum(a)}><I d={on ? IC.check : IC.plusCircle} size={30} /></button> })()}
        {userPl && <Danger icon label="Delete playlist" armed="Click again to delete" onDo={() => deletePl(userPl.id)} />}
        {inPage && !sources && (
          <div className="lctl">
            <label className="lsearch"><I d={IC.search} size={18} /><input value={lq} onChange={(e) => setLq(e.target.value)} placeholder="Search in list" spellCheck={false} /></label>
            <Select label="Sort" value={sort} options={[{ value: 'added', label: 'Custom order' }, { value: 'title', label: 'Title' }, { value: 'artist', label: 'Artist' }, { value: 'duration', label: 'Duration' }]} onChange={(v) => setSort(v as typeof sort)} />
          </div>
        )}
      </div>

      {sources || (!anyConnected && !plId) ? (
        <div className="tiles">
          {providers.map((p) => (
            <button key={p.id} className="tile" onClick={() => !p.connected() && connect(p)}>
              <i style={{ background: COLORS[p.id] }} />
              <div><b>{p.name}</b><span>{p.connected() ? 'Connected' : p.id === 'local' ? 'Add audio files' : 'Sign in to stream'}</span></div>
            </button>
          ))}
        </div>
      ) : tableFor(shown, { dated: !!plId, remove: !!plId, empty: plId ? 'This playlist is empty.' : searched ? 'Nothing found.' : 'Search above to find music.' })}
      {userPl && userPl.tracks.length > 0 && !sources && <Recommended seeds={userPl.tracks} related={djRadio} onAdd={(t) => toggleInPl(userPl.id, t)} onPlay={(t, l) => play(t, l)} />}
    </>
  )

  useEffect(() => {
    if (!isTauri || !mini) return
    const un = listen('vi-reopen', () => { void toggleMini() })
    return () => { void un.then((f) => f()) }
  }, [mini])

  useEffect(() => {
    if (!isTauri || !mini) return
    const w = getCurrentWindow()
    let was = false
    const un = w.onResized(async () => { const m = await w.isMinimized().catch(() => false); if (was && !m) void toggleMini(); was = m })
    return () => { void un.then((f) => f()) }
  }, [mini])
  if (mini) {
    return (
      <div className="mini">
        <div className="mini-bg" aria-hidden style={{ '--cover': now?.art ? `url("${img(now.art)}")` : 'none' } as CSSProperties} />
        <div className="mini-drag" data-tauri-drag-region />
        <div className="mini-main" data-tauri-drag-region>
          <div className={'mini-art' + (playing ? ' playing' : '')}>{now ? <Art t={now} /> : <div className="ph blank"><I d={IC.note} size={22} /></div>}</div>
          <div className="mini-meta"><b>{now?.title ?? 'Nothing playing'}</b><span>{now?.artist ?? ''}</span>{now && <MiniLyric track={now} />}</div>
          <div className="mini-ctl">
            <button className={'icon heart' + (now && likedSet.has(key(now)) ? ' on' : '')} aria-label="Like" disabled={!now} onClick={() => now && toggleLike(now)}><I d={IC.heart} size={17} /></button>
            <button className="icon" aria-label="Previous" onClick={() => step(-1)} disabled={!now}><I d={IC.prev} size={20} /></button>
            <button className="pp" aria-label={playing ? 'Pause' : 'Play'} onClick={toggle} disabled={!now}>{starting ? <span className="spin" /> : <I d={playing ? IC.pause : IC.play} size={18} />}</button>
            <button className="icon" aria-label="Next" onClick={() => step(1)} disabled={!now}><I d={IC.next} size={20} /></button>
          </div>
        </div>
        <MiniSeek disabled={!now} onSeek={seek} />
      </div>
    )
  }
  return (
    <div className={(isTauri ? 'app native' : 'app') + (settings.rail ? ' rail' : '')} style={{ '--right-w': settings.rightW + 'px', ...(settings.rail ? { '--left-w': '72px' } : settings.leftW ? { '--left-w': settings.leftW + 'px' } : {}) } as CSSProperties}>
      {!settings.rail && <div className="grip gl" onPointerDown={dragLeft} onDoubleClick={() => set({ leftW: 0 })} title="Drag to resize, double-click to reset" />}
      {panel && <div className="grip gr" onPointerDown={dragRight} onDoubleClick={() => set({ rightW: 340 })} title="Drag to resize, double-click to reset" />}
      <header className="titlebar" data-tauri-drag-region>
        <div className="tl" data-tauri-drag-region>
          <button className="icon" aria-label="Back" disabled={!back.length} onClick={goBack}><I d={IC.back} size={26} /></button>
          <button className="icon" aria-label="Forward" disabled={!fwd.length} onClick={goFwd}><I d={IC.fwd} size={26} /></button>
        </div>
        <div className="tc">
          <form onSubmit={(e) => { e.preventDefault(); apply({ settings: false, listTitle: null, plId: null, artist: null }); search() }}>
            <I d={IC.search} size={22} />
            <input ref={searchRef} placeholder="What do you want to play?" value={q} onChange={(e) => setQ(e.target.value)} />
            {!q && <kbd className="searchkey" aria-hidden>{/Mac/.test(navigator.platform) ? '⌘ K' : 'Ctrl K'}</kbd>}
            {q && <button type="button" className="icon clear" aria-label="Clear" onClick={() => { setQ(''); searchRef.current?.focus() }}><I d={IC.x} size={18} /></button>}
          </form>
        </div>
        <div className="tr">
          <div className="bellwrap">
            <button className={'icon bell' + (bellOpen ? ' on' : '')} aria-label="Notifications" title="Notifications" onClick={() => { setBellOpen((o) => !o); setUnread(0) }}>
              <I d={IC.bell} size={20} />{unread > 0 && <i className="belldot" />}
            </button>
            {bellOpen && (
              <>
                <div className="bellmask" onMouseDown={() => setBellOpen(false)} />
                <div className="bellpop" role="dialog" aria-label="Notifications">
                  <div className="bellhd"><b>Notifications</b>{notes.length > 0 && <button onClick={() => setNotes([])}>Clear</button>}</div>
                  {notes.length ? notes.map((n) => (
                    <div key={n.at + n.text} className={'bellrow' + (n.bad ? ' bad' : '')}><span>{n.text}</span><time>{new Date(n.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</time></div>
                  )) : <p className="bellnone">Nothing yet</p>}
                </div>
              </>
            )}
          </div>
          <button className={'avatar' + (showSettings && showProfile ? ' on' : '') + (priv ? ' priv' : '')} title={settings.profileName + (priv ? ' · private session' : '')} aria-label="Profile" onClick={() => visit({ settings: true, profile: true })} onContextMenu={profileMenu}>
            {settings.profileImg ? <img src={settings.profileImg} alt="" /> : <I d={IC.user} size={20} />}
          </button>
        {isTauri ? (
          <div className="wc">
            <button aria-label="Minimize" onClick={() => getCurrentWindow().minimize()}><svg width="10" height="10" viewBox="0 0 10 10"><path d="M0 5h10" stroke="currentColor" /></svg></button>
            <button aria-label="Maximize" onClick={() => getCurrentWindow().toggleMaximize()}><svg width="10" height="10" viewBox="0 0 10 10"><rect x=".5" y=".5" width="9" height="9" fill="none" stroke="currentColor" /></svg></button>
            <button className="x" aria-label="Close" onClick={() => getCurrentWindow().close()}><svg width="10" height="10" viewBox="0 0 10 10"><path d="m0 0 10 10M10 0 0 10" stroke="currentColor" /></svg></button>
          </div>
        ) : null}
        </div>
      </header>
      <div className="bg bgorbs" aria-hidden style={{ '--cover': now?.art ? `url("${now.art}")` : 'none' } as React.CSSProperties}><i /><i /><i /><i /></div>

      <aside className="left">
        <nav className="nav">
          <button className={isHome ? 'on' : ''} onClick={goHome}><I d={IC.home} /><span>Home</span></button>
          <button className={sources && !showSettings ? 'on' : ''} onClick={() => visit({ sources: true, settings: false, plId: null, artist: null })}><I d={IC.plug} /><span>Plugins</span></button>
          <button onClick={() => setShowImport(true)}><I d={IC.plusCircle} /><span>Import</span></button>
          <button className={showSettings && !showProfile ? 'on' : ''} onClick={() => visit({ settings: true })}><I d={IC.gear} /><span>Settings</span></button>
        </nav>
        <Library rail={!!settings.rail} onRail={() => set({ rail: !settings.rail })}
          liked={liked} playlists={[...playlists, ...remotePl]} history={history} followed={followed} active={plId}
          onLiked={() => openPl('liked')} onPlaylist={openPl} onNew={newPlaylist} onMenu={libMenu} pinned={pinned}
          onArtist={openArtist} albums={savedAlbums} onAlbum={openSavedAlbum} dj={settings.dj ? { on: djOn, onStart: djButton } : undefined} downloads={{ count: downloads.length, onOpen: () => showAll('Downloads', downloads.map(savedTrack)) }}
        />
      </aside>

      <main className="main">
        {showSettings && showProfile ? (
          <ProfilePage name={settings.profileName} img={settings.profileImg} onName={(profileName) => set({ profileName })} onImg={(profileImg) => set({ profileImg })} banner={settings.profileBanner} onBanner={(profileBanner) => set({ profileBanner })}
            line={`${history.length} songs played · ${(() => { const m = Math.round(history.reduce((n, h) => n + (h.durationMs || 0), 0) / 60000); return m >= 120 ? `${Math.round(m / 60)} h` : `${m} min` })()} listened · ${liked.length} liked · ${playlists.length} playlists · ${followed.length} following`}>
            <div className="actions">
              <button className="bigplay" aria-label="Play" disabled={!history.length} onClick={() => startPlay(history)}><I d={IC.play} size={26} /></button>
              <button className={'icon' + (shuffle ? ' lit' : '')} aria-label="Shuffle" title="Shuffle" onClick={() => setShuffle((s) => !s)}><I d={IC.shuffle} size={30} /></button>
            </div>
            <Recap onPlay={(t) => { if (nowRef.current && key(nowRef.current) === key(t)) return; if (playing) providers.forEach((q) => q.xfade?.(1.5)); play(t) }} pool={() => [...history, ...liked, ...playlists.flatMap((p) => p.tracks)]} />
            <h3 className="svh pad">Recently played</h3>
            {tableFor(history.slice(0, moreProfile ? 10 : 5), { dated: false, remove: false, empty: 'Nothing played yet.' })}
            {history.length > 5 && <button className="seemore" onClick={() => setMoreProfile((m) => !m)}>{moreProfile ? 'Show less' : 'See more'}</button>}
            <div className="asections">
              {topNames.length > 0 && <CardShelf title="Top artists" round items={topNames.map((n) => ({ id: n, title: n, sub: 'Artist', art: topImgs[n] ?? undefined }))} onOpen={(c) => openArtist(c.title)} />}
              {playlists.length > 0 && <CardShelf title="Playlists" items={playlists.map((p) => ({ id: p.id, title: p.name, sub: `${p.tracks.length} songs`, art: p.tracks[0]?.art ?? p.art }))} onOpen={(c) => openPl(c.id)} />}
            </div>
          </ProfilePage>
        ) : showSettings ? (
          <>
            <h1 className="sh">Settings</h1>
            <SettingsPage
              s={settings} set={set} providers={providers} colors={COLORS} historyCount={history.length}
              onConnect={connect} onDisconnect={disconnect}
              onClearHistory={() => setHistory([])}
              onReset={() => setSettings((s) => { const n = { ...defaults, profileName: s.profileName, profileImg: s.profileImg, profileBanner: s.profileBanner, spotifyId: s.spotifyId, appleToken: s.appleToken, ytdlpPath: s.ytdlpPath, ytCookies: s.ytCookies }; saveSettings(n); return n })}
            />
          </>
        ) : lyricsOpen && now ? (lyFull ? null : <LyricsView track={now} playing={playing} onSeek={seek} onFull={() => setLyFull(true)} />)
          : sources ? <PluginDirectory />
          : listTitle === MADE_ALL && made && !isHome ? <MadeGrid name={settings.profileName} radar={made.radar} weekly={made.weekly} mixes={made.mixes ?? []} onOpen={showAll} onPlay={(t, c, name) => { ctxName.current = name; stablePlay(t, c) }} />
          : isHome ? homeView : isArtist ? (disco && aData ? discoView : artistView) : isSearch ? searchView : listView}
      </main>

      {panelShown && (
        <aside className={'right' + (panel ? '' : ' closing')}>
          {qmode === 'queue' ? (
            <>
              <header className="qh">
                <span className="qtabs">
                  <button className={qtab === 'queue' ? 'on' : ''} onClick={() => setQtab('queue')}>Queue</button>
                  <button className={qtab === 'recent' ? 'on' : ''} onClick={() => setQtab('recent')}>Recently played</button>
                </span>
                <button className="icon" aria-label="Close panel" onClick={() => setPanel(false)}><I d={IC.x} size={20} /></button>
              </header>
              {(() => {
                const ref = now && qv.some((x) => key(x) === key(now)) ? now : lastCtx.current
                const cur = ref ? qv.findIndex((x) => key(x) === key(ref)) : -1
                const up = qv.slice(cur + 1)
                const row = (t: Track, o: { list: Track[]; here?: boolean; rm?: boolean }) => (
                  <div key={key(t)} className={'qitem' + (o.here ? ' cur' : '')} draggable={!o.here} onDragStart={(e) => { dragQ.current = key(t); e.currentTarget.classList.add('dragging') }} onDragOver={(e) => { if (!o.here && dragQ.current) { e.preventDefault(); if (dragQ.current !== key(t)) moveQ(dragQ.current, key(t)) } }} onDrop={(e) => { e.preventDefault(); dragQ.current = null }} onDragEnd={(e) => { e.currentTarget.classList.remove('dragging'); dragQ.current = null }} onClick={() => { if (o.rm) dequeue(t); play(t, o.list) }} onContextMenu={(e) => trackMenu(t, e, { list: o.list })}>
                    <div className="thumb big"><Art t={t} /></div>
                    <div className="tt"><b>{t.title}<Ex t={t} /></b><small>{artistLinks(t.artist)}</small></div>
                    {o.rm && <button className="icon qx" title="Remove from queue" aria-label="Remove from queue" onClick={(e) => { e.stopPropagation(); dequeue(t) }}><I d={IC.x} size={16} /></button>}
                  </div>
                )
                return qtab === 'queue' ? (
                  <div className="qbody">
                    {now && <><h4>Now playing</h4>{row(now, { list: qv, here: true })}</>}
                    {uqv.length > 0 && <><h4>Next in queue <button className="qclear" onClick={clearQueue}>Clear queue</button></h4>{uqv.map((t) => row(t, { list: qv, rm: true }))}</>}
                    <h4>Next from this list {(now || uqv.length > 0 || up.length > 0) && <button className="qclear" onClick={() => { const all = [...(now ? [now] : []), ...uqv, ...up].filter((x, i, a) => a.findIndex((y) => key(y) === key(x)) === i); const p = createPl(`Queue ${new Date().toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`); setPlaylists((ps) => ps.map((x) => (x.id === p.id ? { ...x, tracks: all.map((t) => ({ ...slim(t), added: Date.now() })) } : x))); setToast(`Saved ${all.length} songs as "${p.name}"`); setTimeout(() => setToast(''), 3000) }}>Save as playlist</button>}</h4>
                    {up.length === 0 && <p className="qhint">{now ? 'Nothing else in this list. Right-click a song and choose "Add to queue".' : 'Play something to start a queue.'}</p>}
                    {up.slice(0, 150).map((t) => row(t, { list: qv }))}
                    {up.length > 150 && <p className="qhint">and {up.length - 150} more</p>}
                  </div>
                ) : (
                  <div className="qbody">
                    {history.length === 0 && <p className="qhint">Songs you play show up here.</p>}
                    {history.map((t) => row(t, { list: history }))}
                  </div>
                )
              })()}
            </>
          ) : djTalk ? (
            <>
              <header><b>DJ</b><span className="hbtns"><button className="icon" aria-label="Close panel" onClick={() => setPanel(false)}><I d={IC.x} size={20} /></button></span></header>
              <div className="bigart playing"><DjLogo /></div>
              <div className="rt"><div><h3>{djTalk.title}</h3><span>DJ Vi</span></div></div>
            </>
          ) : (<>
          <header>{playFrom ? <button className="hfrom" title="Open this list" onClick={() => (playFrom.plId ? openPl(playFrom.plId) : showAll(playFrom.name, playFrom.tracks))}>{playFrom.name}</button> : <b>{now ? now.title : 'Now playing'}</b>}
            <span className="hbtns">
              {engineId(now) === 'youtube' && <button className={'icon' + (settings.video ? ' lit' : '')} title={settings.video ? 'Music video: on (click to turn off)' : 'Music video: off (click to turn on)'} aria-label="Toggle music video" onClick={() => set({ video: !settings.video })}><I d={IC.video} size={20} /></button>}
              <button className="icon" aria-label="Close panel" onClick={() => setPanel(false)}><I d={IC.x} size={20} /></button>
            </span>
          </header>
          {now ? (
            <>
              {showVideo && !vFull
                ? <div className="bigvid" onDoubleClick={() => setVFull(true)} onContextMenu={(e) => coverMenu(now, e)}><VideoHost el={yt!.videoEl!} /><button className="icon vexp" title="Full window" aria-label="Full window video" onClick={() => setVFull(true)}><I d={IC.full} size={20} /></button></div>
                : <div className={'bigart' + (playing ? ' playing' : '')} onContextMenu={(e) => coverMenu(now, e)}><Art t={now} /></div>}
              <div className="rt">
                <div><h3>{now.album ? <button className="alink tl" title="Open the album" onClick={openNowAlbum}>{now.title}</button> : now.title}</h3><span className="rtart">{artistLinks(now.artist)}</span></div>
                <button className={'icon heart' + (likedSet.has(key(now)) ? ' on' : '')} aria-label="Like" onClick={() => toggleLike(now)}><I d={IC.heart} size={24} /></button>
              </div>
              {settings.lyrics && <LyricsPreview track={now} hide={lyricsOpen} onOpen={() => { setShowSettings(false); setLyricsOpen(true) }} />}
              <div className="about">
                <span className="eyebrow">Playing on</span><b>{byId(now.provider).name}{now.via ? (spotifyFree() ? ' · played from YouTube' : ' · effects via YouTube') : ''}</b>
                {now.album && <><span className="eyebrow">Album</span><b><button className="alink tl" onClick={openNowAlbum}>{now.album}</button></b></>}
              </div>
              <PanelCards now={now} followed={followed} next={queueRef.current.slice(Math.max(0, queueRef.current.findIndex((x) => key(x) === key(now)) + 1)).slice(0, 4)} onFollow={toggleFollow} onArtist={openArtist} onPlay={(t) => play(t, queueRef.current)} />
            </>
          ) : (
            <div className="idle"><I d={IC.note} size={44} /><p>Nothing playing</p></div>
          )}
          </>)}
        </aside>
      )}

      {editing && <AudioEditor path={editing.path} title={editing.title} onClose={() => setEditing(null)} onSaved={() => { }} />}
      {ctx && <ContextMenu x={ctx.x} y={ctx.y} items={ctx.items} onClose={() => setCtx(null)} />}
      {onboard && <Onboarding settings={settings} set={set} providers={providers} onConnect={connect} onImport={() => setShowImport(true)} onClose={() => setOnboard(false)} />}
      {showImport && <ImportDialog providers={providers} onImport={importLibrary} onClose={() => setShowImport(false)} onError={setErr} />}
      {upd && (
        <div className="imask" onMouseDown={() => !updBusy && setUpd(null)}>
          <div className="idlg" role="dialog" aria-label="Update available" onMouseDown={(e) => e.stopPropagation()}>
            <h3>Vi {upd.version} is ready</h3>
            <p>{updBusy ? 'Downloading… Vi will restart when it is done.' : 'Update now, or keep listening and do it later.'}</p>
            <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
              <button className="btn" disabled={updBusy} onClick={() => setUpd(null)}>Later</button>
              <button className="btn pri" disabled={updBusy} onClick={() => { setUpdBusy(true); upd.install().catch(() => { setUpdBusy(false); setUpd(null); dispatchEvent(new CustomEvent('vi-note', { detail: 'Update failed, try again from Settings' })) }) }}>Update now</button>
            </div>
          </div>
        </div>
      )}
      {menu && (
        <PlaylistMenu
          track={menu.track} x={menu.x} y={menu.y} playlists={[...playlists, ...remotePl.filter((p) => p.editable)]} liked={likedSet.has(key(menu.track))}
          onLike={() => toggleLike(menu.track)} onToggle={(id) => (id.startsWith('sp:') ? toggleInRemote(id, menu.track) : toggleInPl(id, menu.track))}
          onCreate={(name) => { createPl(name, menu.track); setMenu(null) }} onClose={() => setMenu(null)}
        />
      )}

      {vFull && showVideo && <div className="vfull"><VideoHost el={yt!.videoEl!} /><button className="icon vexp" title="Exit (Esc)" aria-label="Exit full window" onClick={() => setVFull(false)}><I d={IC.full} size={22} /></button></div>}
      {lyricsOpen && lyFull && now && !showSettings && <NowFull track={now} playing={playing} starting={starting} liked={likedSet.has(key(now))} shuffle={shuffle} repeat={repeat} tint={tint ?? '#1ed760'} onToggle={toggle} onPrev={() => step(-1)} onNext={() => step(1)} onSeek={seek} onShuffle={() => setShuffle((s) => !s)} onRepeat={() => setRepeat((r) => (r === 'off' ? 'all' : r === 'all' ? 'one' : 'off'))} onLike={() => toggleLike(now)} onClose={() => setLyFull(false)} windowFull={fullscreen} onWindowFull={toggleFullscreen} />}
      {vidAsk && (
        <div className="imask" onMouseDown={() => setVidAsk(null)}>
          <form className="idlg" role="dialog" aria-label="Change music video" onMouseDown={(e) => e.stopPropagation()} onSubmit={(e) => {
            e.preventDefault()
            const id = ytId(new FormData(e.currentTarget).get('v') as string)
            if (!id) { setErr('That is not a YouTube video link'); return }
            setOverride(vidAsk, { video: id }); setVidAsk(null); reloadVideo()
          }}>
            <h3>Change music video</h3>
            <p>Paste the YouTube link of the right video for "{vidAsk.title}".</p>
            <div className="pfield"><input name="v" autoFocus spellCheck={false} placeholder="https://www.youtube.com/watch?v=…" defaultValue={override(vidAsk)?.video ? 'https://youtu.be/' + override(vidAsk)!.video : ''} /></div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 14 }}>
              <button type="button" className="btn" onClick={() => setVidAsk(null)}>Cancel</button>
              <button className="btn pri">Use this video</button>
            </div>
          </form>
        </div>
      )}
      <div className="toasts">
        {toast && <div className="toast">{toast}</div>}
        {err && <div className="toast bad" role="alert" onClick={() => setErr('')}>{err}</div>}
      </div>
      <PlayerBar
        now={now} playing={playing} starting={starting} liked={!!now && likedSet.has(key(now))} shuffle={shuffle} repeat={repeat} volume={settings.volume}
        lyrics={lyricsOpen} panel={panel && qmode === 'now'} fullscreen={fullscreen}
        onLike={() => now && toggleLike(now)} onToggle={toggle} onPrev={() => step(-1)} onNext={() => step(1)} onSeek={seek}
        onShuffle={() => setShuffle((s) => !s)} onRepeat={() => setRepeat((r) => (r === 'off' ? 'all' : r === 'all' ? 'one' : 'off'))}
        onVolume={(v) => set({ volume: v })} onLyrics={() => { if (showSettings) { setShowSettings(false); setLyricsOpen(true) } else setLyricsOpen((o) => !o) }}
        onPanel={() => { if (panel && qmode === 'now') setPanel(false); else { setQmode('now'); setPanel(true) } }} dj={settings.dj ? { on: djOn, onClick: djButton } : undefined} djTalk={djTalk} onMini={toggleMini} fx={settings.fx} onFx={(fx) => set({ fx })} onMenu={(e) => now && trackMenu(now, e)} onArtist={openArtist} onAlbum={openNowAlbum} queue={panel && qmode === 'queue'} onQueue={() => { if (panel && qmode === 'queue') setPanel(false); else { setQmode('queue'); setPanel(true) } }} onFullscreen={toggleFullscreen}
      />
    </div>
  )
}
