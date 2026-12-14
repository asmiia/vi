import { override } from '../lib/overrides'
import type Hls from 'hls.js'
import type { PlayerState, Provider, Section, Track } from '../types'
import { isTauri, rust } from '../lib/native'
import { loadSettings, ytCookies, ytdlpPath } from '../lib/settings'
import { attachEq, eqState, resumeEq } from '../lib/eq'
import { measureShift } from '../lib/videoSync'

type Stream = { url: string; hls: boolean }
const POP_SEED = '4NRXx6U8ABQ'

export function webProvider(id: 'youtube' | 'soundcloud', name: string): Provider {
  let ready = false
  let cur: Track | undefined
  let hls: Hls | undefined
  let cb: (s: PlayerState) => void = () => {}

  const all = new Set<HTMLVideoElement>()
  const mk = () => {
    const el = document.createElement('video')
    all.add(el)
    el.playsInline = true
    el.preload = 'auto'
    if (isTauri) { el.crossOrigin = 'anonymous'; attachEq(el) }
    return el
  }
  let audio = mk()
  let videoOn = false
  let vol = 1
  let xfadeSec = 0, xfadeUntil = 0
  let fadeOut: (() => void) | undefined
  const runFadeOut = () => { const f = fadeOut; fadeOut = undefined; f?.() }
  let retries = 0

  const fade = () => {
    const f = loadSettings().crossfade, d = audio.duration
    const g = f > 0 && isFinite(d) && d > f * 2 ? Math.sin(Math.min(1, audio.currentTime / f, (d - audio.currentTime) / f) * Math.PI / 2) : 1
    audio.volume = vol * Math.max(0, Math.min(1, g))
  }

  const g = window as unknown as { __vinylAudio?: Map<string, HTMLAudioElement> }
  g.__vinylAudio ??= new Map()
  const old = g.__vinylAudio.get(id)
  if (old) { old.pause(); old.removeAttribute('src'); old.load() }
  g.__vinylAudio.set(id, audio)
  let loading = false
  let seq = 0
  const emit = () => !loading && cb({ playing: !audio.paused, positionMs: audio.currentTime * 1000, durationMs: (audio.duration || 0) * 1000 || cur?.durationMs || 0 })
  const wire = (el: HTMLVideoElement) => {
    const only = (f: () => void) => () => { if (el === audio) f() }
    ;['play', 'pause', 'timeupdate', 'loadedmetadata'].forEach((ev) => el.addEventListener(ev, only(emit)))
    el.addEventListener('timeupdate', only(fade))
    el.addEventListener('loadedmetadata', only(fade))
    el.addEventListener('error', only(() => {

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

  setInterval(() => { for (const el of all) { if (el !== audio && !el.dataset.fading && !el.paused) el.pause(); if (el !== audio && el.paused && !el.dataset.fading) all.delete(el) } }, 1000)

  const warmed = new Set<string>()
  const warmQ: Track[] = []
  let warming = 0
  const pump = () => {
    while (warming < 2 && warmQ.length) {
      const t = warmQ.shift()!
      warming++
      const jobs: Promise<unknown>[] = [rust('yt_prefetch', { uri: t.uri, ...opts() })]
      if (videoOn && id === 'youtube') jobs.push(rust('yt_video', { id: override(t)?.video, title: t.title, artist: t.artist, durationMs: t.durationMs, height: loadSettings().videoHeight, ...opts() }))
      Promise.allSettled(jobs).then(() => { warming--; pump() })
    }
  }
  const opts = () => ({ bin: ytdlpPath() || null, cookies: ytCookies() || null })
  const recentKey = `vinyl.recent.${id}`
  const recent = (): Track[] => { try { return JSON.parse(localStorage.getItem(recentKey) ?? '[]') } catch { return [] } }
  const remember = (t: Track) => {
    try { localStorage.setItem(recentKey, JSON.stringify([t, ...recent().filter((x) => x.id !== t.id)].slice(0, 10))) } catch { }
  }
  const friendly = (e: unknown) => {
    const m = e instanceof Error ? e.message : String(e)
    return new Error(/not a bot|sign in/i.test(m) ? 'YouTube wants a sign-in check. Click "Sign in" on the YouTube card (Plugins page), then play again.' : m)
  }
  const warm = () => { if (id === 'youtube') rust('yt_setup', opts()).catch(() => {}) }

  const picture = (on: boolean) => window.dispatchEvent(new CustomEvent('vi-picture', { detail: on }))

  const doPlay = async (t: Track, ok: () => boolean, startAt: number, autoplay: boolean): Promise<void> => {
    if (!ok()) return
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
    runFadeOut()
    if (xf > 0 && !audio.paused && audio.currentTime > 1) {

      const old = audio, oldHls = hls
      hls = undefined
      audio = mk()
      wire(audio)
      g.__vinylAudio?.set(id, audio)
      old.dataset.fading = '1'
      fadeOut = () => {
        const v0 = old.volume, t0 = performance.now()
        const rem = isFinite(old.duration) ? old.duration - old.currentTime : xf
        const ms = Math.max(300, Math.min(xf, rem - 0.1) * 1000)
        const iv = setInterval(() => {
          const k = Math.min(1, (performance.now() - t0) / ms)
          old.volume = v0 * Math.cos(k * Math.PI / 2)
          if (k >= 1 || old.ended || old.paused) { clearInterval(iv); delete old.dataset.fading; all.delete(old); old.pause(); oldHls?.destroy(); old.removeAttribute('src'); old.load() }
        }, 50)
      }
    } else audio.pause()
    let scTried = false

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
        if (autoplay) { await audio.play(); runFadeOut() }
        emit()
        return true
      } catch { return false }
    }
    let s: Stream
    try { s = await rust<Stream>('yt_stream', { uri: t.uri, ...opts() }) } catch (e) { if (live()) loading = false; throw friendly(e) }
    if (!live()) return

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
        h.on(H.Events.ERROR, (_e, d) => {
          if (!d.fatal || hls !== h) return
          if (d.type === H.ErrorTypes.MEDIA_ERROR && tries++ < 2) h.recoverMediaError()
          else if (d.type === H.ErrorTypes.NETWORK_ERROR && tries++ < 2) h.startLoad()
          else void scFile().then((ok) => { if (!ok) window.dispatchEvent(new CustomEvent('vi-note', { detail: `The stream would not load (${d.details}). Try the song again.` })) })
        })
        h.loadSource(await rust<string>('proxy_url', { url: s.url }).catch(() => s.url)); h.attachMedia(audio)
      } else audio.src = await rust<string>('proxy_url', { url: s.url })
    } else audio.src = await rust<string>('proxy_url', { url: s.url })
    if (!live()) return
    resumeEq()
    stage = 'starting playback'
    if (startAt > 1) audio.addEventListener('loadedmetadata', () => { audio.currentTime = startAt }, { once: true })
    loading = false
    if (autoplay) {
      try { await audio.play(); runFadeOut() } catch (e) {
        if ((e as { name?: string })?.name === 'AbortError') { emit(); return }
        if (retries < 1 && live()) { retries++; await rust('yt_forget', { uri: t.uri }).catch(() => {}); return doPlay(t, ok, startAt, autoplay) }
        throw e
      }
    }
    emit()
    if (autoplay) {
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

  let picShift = 0
  const aim = () => Math.max(0, audio.currentTime + picShift)
  const keepInStep = () => {
    if (!pic) return
    if (pic.playbackRate !== audio.playbackRate) pic.playbackRate = audio.playbackRate

    const waiting = audio.currentTime + picShift < 0
    if (waiting || audio.paused !== pic.paused) { if (audio.paused || waiting) pic.pause(); else void pic.play().catch(() => {}) }
    if (waiting) { if (pic.currentTime > 0.05) pic.currentTime = 0; return }
    if (!audio.paused && Math.abs(pic.currentTime - aim()) > 0.3) pic.currentTime = aim() + 0.1
  }
  audio.addEventListener('pause', keepInStep)
  audio.addEventListener('play', keepInStep)
  audio.addEventListener('seeked', () => { if (pic) { pic.currentTime = aim(); keepInStep() } })

  const SHIFTS = 'vinyl.vidshift'
  const shifts: Record<string, number> = (() => { try { return JSON.parse(localStorage.getItem(SHIFTS) ?? '{}') } catch { return {} } })()

  const alignPicture = async (t: Track, my: number, el: HTMLVideoElement, vs: Stream, vurl: string) => {
    const k = (t.title + '|' + t.artist).toLowerCase()
    try {
      if (k in shifts) { picShift = shifts[k]; keepInStep(); return }
      if (!Number.isFinite(el.duration) || !Number.isFinite(audio.duration) || Math.abs(el.duration - audio.duration) < 1.2) return

      const plain = vs.hls ? await rust<Stream>('yt_video', { id: override(t)?.video, title: t.title, artist: t.artist, durationMs: t.durationMs, height: 360, store: true, ...opts() }) : vs
      const url = vs.hls ? await rust<string>('proxy_url', { url: plain.url }) : vurl
      const r = await measureShift(audio.currentSrc, url)
      if (my !== seq || pic !== el) return
      shifts[k] = r ? r.shift : 0
      try { localStorage.setItem(SHIFTS, JSON.stringify(Object.fromEntries(Object.entries(shifts).slice(-300)))) } catch { }
      picShift = shifts[k]
      keepInStep()
      if (r && Math.abs(r.shift) >= 1) window.dispatchEvent(new CustomEvent('vi-note', { detail: `Music video lined up with the song (${r.shift > 0 ? 'video has a ' + r.shift.toFixed(0) + ' s intro' : 'song starts ' + (-r.shift).toFixed(0) + ' s into the video'})` }))
    } catch { }
  }

  const waitForSegments = async (playlist: string) => {
    let u = playlist
    for (let level = 0; level < 3; level++) {
      const text = await (await fetch(u)).text()
      const first = text.startsWith('#EXTM3U') ? text.split('\n').find((l) => l && !l.startsWith('#')) : undefined
      if (!first) return
      if (/\.m3u8|playlist/i.test(first)) { u = first; continue }
      for (let i = 0; i < 16; i++) {
        const r = await fetch(first, { headers: { Range: 'bytes=0-0' } }).catch(() => null)
        if (r?.ok) return
        await new Promise((res) => setTimeout(res, 1500))
      }
      throw new Error('YouTube kept refusing the HD stream')
    }
  }

  const upgrade = async (t: Track, my: number) => {
    try {
      const vs = await rust<Stream>('yt_video', { id: override(t)?.video ?? (t.clip ? /[?&]v=([\w-]{11})/.exec(t.uri)?.[1] : undefined), title: t.title, artist: t.artist, durationMs: t.durationMs, height: loadSettings().videoHeight, store: true, ...opts() })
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

      void e
    }
  }

  return {
    id, name,
    connected: () => ready,
    init: async () => { if (isTauri) { ready = true; warm() } },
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
      if (urgent) warmQ.unshift(t); else warmQ.push(t)
      while (warmQ.length > 6) warmed.delete(warmQ.pop()!.uri)
      pump()
    },
    get videoEl() { return pic ?? audio },
    setVideo: async (on) => {
      if (id !== 'youtube' || on === videoOn) return
      videoOn = on
      if (!cur) return
      if (on) { void upgrade(cur, seq); return }
      dropPic()
      picture(false)
    },
    play: (t, ok = () => true) => { retries = 0; return doPlay(t, ok, 0, true) },
    pause: async () => { seq++; audio.pause() },
    resume: async () => {
      if (loading && cur) return doPlay(cur, () => true, 0, true)
      try { await audio.play() } catch (e) {
        if (cur) await doPlay(cur, () => true, audio.currentTime, true)
        else throw e
      }
    },
    seek: async (ms) => { audio.currentTime = ms / 1000 },
    onState: (f) => { cb = f },
  }
}
