import type Hls from 'hls.js'
import type { PlayerState, Provider, Section, Track } from '../types'
import { isTauri, rust } from '../native'
import { loadSettings, ytCookies, ytdlpPath } from '../settings'
import { attachEq, eqState, resumeEq } from '../eq'
import { measureShift } from '../videoSync'

type Stream = { url: string; hls: boolean }
const POP_SEED = '4NRXx6U8ABQ' // radio seed for the "popular" shelf on a fresh install

/**
 * YouTube / SoundCloud through the Rust backend (src-tauri/src/media.rs): native search, radio and charts,
 * native SoundCloud streams, yt-dlp (auto-installed) for YouTube streams. No API keys. Desktop app only.
 */
export function webProvider(id: 'youtube' | 'soundcloud', name: string): Provider {
  let ready = false
  let cur: Track | undefined
  let hls: Hls | undefined
  let cb: (s: PlayerState) => void = () => {}
  // a <video> plays audio-only streams just as well, and lets the same element show a music video
  const mk = () => {
    const el = document.createElement('video')
    el.playsInline = true
    el.preload = 'auto'
    if (isTauri) { el.crossOrigin = 'anonymous'; attachEq(el) } // every source is CORS-clean (hls.js or the local proxy), so the EQ can read it
    return el
  }
  let audio = mk() // the element that makes the sound (and shows the picture); a fresh one takes over when a music video is ready
  let videoOn = false
  let vol = 1
  let xfadeSec = 0, xfadeUntil = 0 // set by xfade(): the next play() overlaps the song that is ending
  let retries = 0 // automatic second tries for the current song (stale link, hiccup)
  // fade out the end / fade in the start of a song (Settings → Audio → Fade between songs)
  const fade = () => {
    const f = loadSettings().crossfade, d = audio.duration
    const g = f > 0 && isFinite(d) && d > f * 2 ? Math.sin(Math.min(1, audio.currentTime / f, (d - audio.currentTime) / f) * Math.PI / 2) : 1 // equal-power curve: no dip in loudness in the middle
    audio.volume = vol * Math.max(0, Math.min(1, g))
  }
  // one voice per source: silence the element of an earlier instance of this provider (dev hot-reloads create new ones)
  const g = window as unknown as { __vinylAudio?: Map<string, HTMLAudioElement> }
  g.__vinylAudio ??= new Map()
  const old = g.__vinylAudio.get(id)
  if (old) { old.pause(); old.removeAttribute('src'); old.load() }
  g.__vinylAudio.set(id, audio)
  let loading = false // true from play() until the new stream starts: pause/ended events of the OLD song must not look like a track ending
  let seq = 0 // bumped by every play(): a slower, older play must not start after a newer one
  const emit = () => !loading && cb({ playing: !audio.paused, positionMs: audio.currentTime * 1000, durationMs: (audio.duration || 0) * 1000 || cur?.durationMs || 0 })
  const wire = (el: HTMLVideoElement) => {
    const only = (f: () => void) => () => { if (el === audio) f() } // events of an element that was swapped out are ignored
    ;['play', 'pause', 'timeupdate', 'loadedmetadata'].forEach((ev) => el.addEventListener(ev, only(emit)))
    el.addEventListener('timeupdate', only(fade))
    el.addEventListener('loadedmetadata', only(fade))
    el.addEventListener('error', only(() => {
      // a link that stops working mid-song (expired, refused): ask for a fresh one once and continue where it stopped
      if (cur && audio.currentSrc && !loading && retries < 1) {
        retries++
        const t = cur, at = audio.currentTime
        rust('yt_forget', { uri: t.uri }).catch(() => {}).then(() => doPlay(t, () => true, at, true)).catch(() => {})
        return
      }
      cb({ playing: false, positionMs: 0, durationMs: cur?.durationMs ?? 0 })
    }))
  }
  wire(audio)

  // Look-ahead lookups: at most two at a time (each is a yt-dlp run), audio and, with videos on, the music video too.
  const warmed = new Set<string>()
  const warmQ: Track[] = []
  let warming = 0
  const pump = () => {
    while (warming < 2 && warmQ.length) {
      const t = warmQ.shift()!
      warming++
      const jobs: Promise<unknown>[] = [rust('yt_prefetch', { uri: t.uri, ...opts() })]
      if (videoOn && id === 'youtube') jobs.push(rust('yt_video', { title: t.title, artist: t.artist, durationMs: t.durationMs, height: loadSettings().videoHeight, ...opts() }))
      Promise.allSettled(jobs).then(() => { warming--; pump() })
    }
  }
  const opts = () => ({ bin: ytdlpPath() || null, cookies: ytCookies() || null })
  const recentKey = `vinyl.recent.${id}`
  const recent = (): Track[] => { try { return JSON.parse(localStorage.getItem(recentKey) ?? '[]') } catch { return [] } }
  const remember = (t: Track) => {
    try { localStorage.setItem(recentKey, JSON.stringify([t, ...recent().filter((x) => x.id !== t.id)].slice(0, 10))) } catch { /* storage blocked */ }
  }
  const friendly = (e: unknown) => {
    const m = e instanceof Error ? e.message : String(e)
    return new Error(/not a bot|sign in/i.test(m) ? 'YouTube wants a sign-in check. Click "Sign in" on the YouTube card (Plugins page), then play again.' : m)
  }
  const warm = () => { if (id === 'youtube') rust('yt_setup', opts()).catch(() => {}) } // downloads yt-dlp in the background if needed

  const picture = (on: boolean) => window.dispatchEvent(new CustomEvent('vi-picture', { detail: on }))
  /** Starts a track with its AUDIO stream right away (the music video, if wanted, is swapped in later by `upgrade`). */
  const doPlay = async (t: Track, ok: () => boolean, startAt: number, autoplay: boolean): Promise<void> => {
    if (!ok()) return // a stale retry (the user already picked another song) must not touch the player
    const my = ++seq
    const live = () => my === seq && ok()
    cur = t
    remember(t)
    loading = true
    let stage = 'looking up the stream'
    setTimeout(() => { if (live() && audio.currentTime < 0.3) window.dispatchEvent(new CustomEvent('vi-note', { detail: `Still loading… (${stage})` })) }, 15000)
    dropPic()
    picture(false)
    const xf = xfadeUntil > Date.now() ? xfadeSec : 0
    xfadeUntil = 0
    if (xf > 0 && !audio.paused && audio.currentTime > 1) {
      // crossfade: the old song keeps playing on its own element and fades out while the new one comes in on a fresh element
      const old = audio, oldHls = hls
      hls = undefined
      audio = mk()
      wire(audio)
      g.__vinylAudio?.set(id, audio)
      const v0 = old.volume, t0 = performance.now()
      const iv = setInterval(() => {
        const k = Math.min(1, (performance.now() - t0) / (xf * 1000))
        old.volume = v0 * Math.cos(k * Math.PI / 2)
        if (k >= 1) { clearInterval(iv); old.pause(); oldHls?.destroy(); old.removeAttribute('src'); old.load() }
      }, 50)
    } else audio.pause() // the previous song stops right away, not when the new one is ready
    let scTried = false
    // SoundCloud streaming playlists that stall: fetch the whole song as one file instead and play that
    const scFile = async () => {
      if (scTried || !t.uri.startsWith('sc|') || !live()) return false
      scTried = true
      window.dispatchEvent(new CustomEvent('vi-note', { detail: 'Streaming stalled, downloading the song instead…' }))
      try {
        const f = await rust<Stream>('sc_file', { uri: t.uri })
        if (!live()) return true
        hls?.destroy(); hls = undefined
        audio.src = await rust<string>('proxy_url', { url: f.url })
        if (startAt > 1) audio.addEventListener('loadedmetadata', () => { audio.currentTime = startAt }, { once: true })
        if (autoplay) await audio.play()
        emit()
        return true
      } catch { return false }
    }
    let s: Stream
    try { s = await rust<Stream>('yt_stream', { uri: t.uri, ...opts() }) } catch (e) { if (live()) loading = false; throw friendly(e) }
    if (!live()) return
    // SoundCloud streaming playlists stall too often through hls.js: fetch the song whole (a few seconds, then it is cached) and play the file
    if (s.hls && t.uri.startsWith('sc|')) {
      stage = 'downloading the song'
      s = await rust<Stream>('sc_file', { uri: t.uri }).catch(() => s)
      if (!live()) return
    }
    stage = 'preparing the player'
    hls?.destroy()
    hls = undefined
    if (s.hls) {
      const H = (await import('hls.js')).default
      if (!live()) return
      if (H.isSupported()) {
        const h = new H()
        hls = h
        let tries = 0
        h.on(H.Events.ERROR, (_e, d) => { // a fatal playlist/segment error used to leave the song loading forever
          if (!d.fatal || hls !== h) return
          if (d.type === H.ErrorTypes.MEDIA_ERROR && tries++ < 2) h.recoverMediaError()
          else if (d.type === H.ErrorTypes.NETWORK_ERROR && tries++ < 2) h.startLoad()
          else void scFile().then((ok) => { if (!ok) window.dispatchEvent(new CustomEvent('vi-note', { detail: `The stream would not load (${d.details}). Try the song again.` })) })
        })
        h.loadSource(await rust<string>('proxy_url', { url: s.url }).catch(() => s.url)); h.attachMedia(audio) // through the local proxy: no CORS, no hotlink limits
      } else audio.src = await rust<string>('proxy_url', { url: s.url })
    } else audio.src = await rust<string>('proxy_url', { url: s.url })
    if (!live()) return
    resumeEq()
    stage = 'starting playback'
    if (startAt > 1) audio.addEventListener('loadedmetadata', () => { audio.currentTime = startAt }, { once: true })
    loading = false
    if (autoplay) {
      try { await audio.play() } catch (e) {
        if ((e as { name?: string })?.name === 'AbortError') { emit(); return } // a newer load interrupting is not an error
        if (retries < 1 && live()) { retries++; await rust('yt_forget', { uri: t.uri }).catch(() => {}); return doPlay(t, ok, startAt, autoplay) } // refused link: one fresh try
        throw e
      }
    }
    emit()
    if (autoplay) { // watchdog: still at 0:00 after 12 s -> wake the audio engine and take one fresh stream; if that fails too, say why
      setTimeout(async () => {
        if (!live() || audio.paused || audio.currentTime > 0.3) return
        if (await scFile()) return
        const why = `audio engine ${eqState()}, ready ${audio.readyState}, network ${audio.networkState}`
        resumeEq()
        if (retries < 1) { retries++; await rust('yt_forget', { uri: t.uri }).catch(() => {}); if (live()) void doPlay(t, ok, startAt, true).catch(() => {}); return }
        window.dispatchEvent(new CustomEvent('vi-note', { detail: `This song is stuck loading (${why}).` }))
      }, 12000)
    }
    if (videoOn && id === 'youtube') void upgrade(t, my)
  }

  // ---- Music video: the PICTURE only, muted, kept in step with the song's own audio. The song never stops, never switches
  // stream, and keeps the equalizer, the fade and the saved copy; the video just plays along on top.
  let pic: HTMLVideoElement | undefined
  let picHls: Hls | undefined
  let picTimer: ReturnType<typeof setInterval> | undefined
  const dropPic = () => {
    clearInterval(picTimer)
    picTimer = undefined
    picHls?.destroy()
    picHls = undefined
    if (pic) { pic.pause(); pic.removeAttribute('src'); pic.load(); pic = undefined }
    picShift = 0
  }
  // the video's own timeline is the song's plus this many seconds (an intro makes it positive). Measured per video, see alignPicture.
  let picShift = 0
  const aim = () => Math.max(0, audio.currentTime + picShift) // where the picture should be right now
  const keepInStep = () => {
    if (!pic) return
    if (pic.playbackRate !== audio.playbackRate) pic.playbackRate = audio.playbackRate // sped-up / slowed songs: the picture follows
    // the video starts later than the song: hold its first frame until the song gets there
    const waiting = audio.currentTime + picShift < 0
    if (waiting || audio.paused !== pic.paused) { if (audio.paused || waiting) pic.pause(); else void pic.play().catch(() => {}) }
    if (waiting) { if (pic.currentTime > 0.05) pic.currentTime = 0; return }
    if (!audio.paused && Math.abs(pic.currentTime - aim()) > 0.3) pic.currentTime = aim() + 0.1 // drifted: jump back
  }
  audio.addEventListener('pause', keepInStep)
  audio.addEventListener('play', keepInStep)
  audio.addEventListener('seeked', () => { if (pic) { pic.currentTime = aim(); keepInStep() } })

  // remembered shifts, so a video is measured once
  const SHIFTS = 'vinyl.vidshift'
  const shifts: Record<string, number> = (() => { try { return JSON.parse(localStorage.getItem(SHIFTS) ?? '{}') } catch { return {} } })()
  /** Compares the song's audio with the video's own soundtrack and moves the picture to where they line up (intros, cold opens). */
  const alignPicture = async (t: Track, my: number, el: HTMLVideoElement, vs: Stream, vurl: string) => {
    const k = (t.title + '|' + t.artist).toLowerCase()
    try {
      if (k in shifts) { picShift = shifts[k]; keepInStep(); return }
      if (!Number.isFinite(el.duration) || !Number.isFinite(audio.duration) || Math.abs(el.duration - audio.duration) < 1.2) return // same length: nothing to align
      // the soundtrack needs a plain file; the HD kind is a streaming playlist, so use the small plain copy for the measuring
      const plain = vs.hls ? await rust<Stream>('yt_video', { title: t.title, artist: t.artist, durationMs: t.durationMs, height: 360, store: true, ...opts() }) : vs
      const url = vs.hls ? await rust<string>('proxy_url', { url: plain.url }) : vurl
      const r = await measureShift(audio.currentSrc, url)
      if (my !== seq || pic !== el) return
      shifts[k] = r ? r.shift : 0
      try { localStorage.setItem(SHIFTS, JSON.stringify(Object.fromEntries(Object.entries(shifts).slice(-300)))) } catch { /* storage blocked */ }
      picShift = shifts[k]
      keepInStep()
      if (r && Math.abs(r.shift) >= 1) window.dispatchEvent(new CustomEvent('vi-note', { detail: `Music video lined up with the song (${r.shift > 0 ? 'video has a ' + r.shift.toFixed(0) + ' s intro' : 'song starts ' + (-r.shift).toFixed(0) + ' s into the video'})` }))
    } catch { /* can't measure: the picture just follows the song's own time */ }
  }

  /** A freshly issued HD playlist answers "403" for its first ~10 s: wait until its first segment really downloads. */
  const waitForSegments = async (playlist: string) => {
    let u = playlist
    for (let level = 0; level < 3; level++) {
      const text = await (await fetch(u)).text()
      const first = text.startsWith('#EXTM3U') ? text.split('\n').find((l) => l && !l.startsWith('#')) : undefined
      if (!first) return
      if (/\.m3u8|playlist/i.test(first)) { u = first; continue } // a list of qualities: look inside the first
      for (let i = 0; i < 16; i++) {
        const r = await fetch(first, { headers: { Range: 'bytes=0-0' } }).catch(() => null)
        if (r?.ok) return
        await new Promise((res) => setTimeout(res, 1500))
      }
      throw new Error('YouTube kept refusing the HD stream')
    }
  }

  /** Finds the official music video in the background and shows it. A failure at any step leaves the song playing as before. */
  const upgrade = async (t: Track, my: number) => {
    try {
      const vs = await rust<Stream>('yt_video', { title: t.title, artist: t.artist, durationMs: t.durationMs, height: loadSettings().videoHeight, store: true, ...opts() })
      if (my !== seq || !videoOn) return
      const url = await rust<string>('proxy_url', { url: vs.url })
      const el = document.createElement('video')
      el.muted = true
      el.playsInline = true
      el.preload = 'auto'
      el.crossOrigin = 'anonymous'
      let h: Hls | undefined
      const gone = () => { h?.destroy(); el.pause(); el.removeAttribute('src'); el.load() }
      const once = (ev: string, ms = 20000) => new Promise<void>((res, rej) => {
        const timer = setTimeout(() => rej(new Error('video timed out')), ms)
        el.addEventListener(ev, () => { clearTimeout(timer); res() }, { once: true })
        el.addEventListener('error', () => { clearTimeout(timer); rej(new Error('video failed to load')) }, { once: true })
      })
      try {
        if (vs.hls) {
          await waitForSegments(url)
          if (my !== seq || !videoOn) return gone()
          const H = (await import('hls.js')).default
          if (!H.isSupported()) throw new Error('HD video is not supported here')
          h = new H({ maxBufferLength: 20 })
          h.loadSource(url)
          h.attachMedia(el)
        } else el.src = url
        await once('loadedmetadata')
        if (my !== seq || !videoOn) return gone()
        el.currentTime = audio.currentTime
        if (el.seeking) await once('seeked')
        if (el.readyState < 3) await once('canplay')
        if (my !== seq || !videoOn) return gone()
        dropPic()
        pic = el
        picHls = h
        picShift = (t.title + '|' + t.artist).toLowerCase() in shifts ? shifts[(t.title + '|' + t.artist).toLowerCase()] : 0
        el.currentTime = aim() + 0.1
        if (!audio.paused && audio.currentTime + picShift >= 0) await el.play().catch(() => {})
        picTimer = setInterval(keepInStep, 400)
        picture(true)
        void alignPicture(t, my, el, vs, url)
      } catch (e) { gone(); throw e }
    } catch (e) {
      if (my !== seq) return
      const m = typeof e === 'string' ? e : e instanceof Error ? e.message : ''
      window.dispatchEvent(new CustomEvent('vi-note', { detail: /no official music video/i.test(m) ? 'No video for this one, showing the cover' : "Couldn't load the video, showing the cover" }))
    }
  }

  return {
    id, name,
    connected: () => ready,
    init: async () => { if (isTauri) { ready = true; warm() } }, // nothing to log in to: available as soon as the app starts
    connect: async () => {
      if (!isTauri) throw new Error(`${name} works in the desktop app only`)
      ready = true
      warm()
    },
    disconnect: async () => { audio.pause(); ready = false },
    search: (q) => rust<Track[]>('yt_search', { query: q, source: id, ...opts() }).catch((e) => { throw friendly(e) }),
    home: async (): Promise<Section[]> => {
      if (!isTauri) return []
      if (id === 'soundcloud') {
        // first what you listened to (tracks related to your last plays), then what is trending
        const seeds = recent().slice(0, 3)
        const [mine, trending] = await Promise.all([
          Promise.all(seeds.map(async (s) => ({ s, tracks: (await rust<Track[]>('sc_related', { id: s.id }).catch(() => [] as Track[])).filter((x) => x.id !== s.id).slice(0, 18) }))),
          rust<{ title: string; tracks: Track[] }[]>('sc_shelves').catch(() => []),
        ])
        return [
          ...mine.filter((x) => x.tracks.length).map(({ s, tracks }) => ({ title: `Because you played ${s.title}`, provider: id, tracks })),
          ...trending.map((s) => ({ title: s.title, provider: id, tracks: s.tracks })),
        ]
      }
      // recommendations: YouTube Music radio seeded by what you played last
      const seeds = recent().slice(0, 2)
      const shelves = await Promise.all(
        (seeds.length ? seeds : [{ id: POP_SEED, title: '' }]).map(async (s) => ({
          s, tracks: (await rust<Track[]>('yt_radio', { videoId: s.id }).catch(() => [] as Track[])).filter((x) => x.id !== s.id).slice(0, 18),
        })),
      )
      return shelves
        .map(({ s, tracks }) => ({ title: s.title ? `Because you played ${s.title}` : 'Popular on YouTube Music', provider: id, tracks }))
        .filter((x) => x.tracks.length)
    },
    setVolume: (v) => { vol = v; fade() },
    xfade: (sec) => { xfadeSec = sec; xfadeUntil = Date.now() + 3000 },
    keep: async (t) => { await rust('yt_prefetch', { uri: t.uri, keep: true, ...opts() }).catch(() => {}) },
    prefetch: (t, urgent) => {
      if (warmed.has(t.uri)) return
      if (warmed.size > 200) warmed.clear()
      warmed.add(t.uri)
      if (urgent) warmQ.unshift(t); else warmQ.push(t) // what the mouse is on goes to the front
      while (warmQ.length > 6) warmed.delete(warmQ.pop()!.uri) // old guesses fall off the back
      pump()
    },
    get videoEl() { return pic ?? audio },
    setVideo: async (on) => {
      if (id !== 'youtube' || on === videoOn) return
      videoOn = on
      if (!cur) return
      if (on) { void upgrade(cur, seq); return }
      dropPic() // video off: the song carries on, only the picture goes
      picture(false)
    },
    play: (t, ok = () => true) => { retries = 0; return doPlay(t, ok, 0, true) },
    pause: async () => { seq++; audio.pause() }, // seq++ also cancels a play() that is still loading
    resume: async () => {
      try { await audio.play() } catch (e) {
        if (cur) await doPlay(cur, () => true, audio.currentTime, true) // the old link is dead: get a fresh one and continue
        else throw e
      }
    },
    seek: async (ms) => { audio.currentTime = ms / 1000 },
    onState: (f) => { cb = f },
  }
}
