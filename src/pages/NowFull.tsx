import { useEffect, useRef, useState, type CSSProperties } from 'react'
import type { Track } from '../types'
import { LyricTools, useLyricTools, useLyrics } from './LyricsPage'
import LyricLines from '../components/LyricLines'
import { img } from '../lib/imgcache'
import { usePos } from '../lib/store'
import { I, IC } from '../components/icons'
import { Art, fmt } from '../components/ui'
import Select from '../components/Select'
import { isTauri, rust } from '../lib/native'
import { setExternalSpectrum } from '../lib/eq'
import { PRESETS, Viz, defaultViz, palette, type VizOpts } from '../lib/visualizer'

const KEY = 'vinyl.viz'
const loadOpts = (): VizOpts => { try { return { ...defaultViz, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') } } catch { return defaultViz } }

interface Props {
  track: Track; playing: boolean; starting: boolean; liked: boolean; shuffle: boolean; repeat: 'off' | 'all' | 'one'; tint: string
  onToggle: () => void; onPrev: () => void; onNext: () => void; onSeek: (ms: number) => void; onShuffle: () => void; onRepeat: () => void; onLike: () => void; onClose: () => void; windowFull: boolean; onWindowFull: () => void
}

export default function NowFull(p: Props) {
  const { track, playing } = p
  const canvas = useRef<HTMLCanvasElement>(null)
  const viz = useRef<Viz | null>(null)
  const [opts, setOpts] = useState<VizOpts>(loadOpts)
  const [cover, setCover] = useState(() => localStorage.getItem(KEY + '.cover') !== '0')
  const [panel, setPanel] = useState(false)
  const [clean, setClean] = useState(false)
  const [glErr, setGlErr] = useState('')
  const [shared, setShared] = useState(false)
  const share = () => { navigator.clipboard?.writeText(`${track.artist} - ${track.title}\nhttps://music.youtube.com/search?q=${encodeURIComponent(track.artist + ' ' + track.title)}`).then(() => { setShared(true); window.setTimeout(() => setShared(false), 1600) }).catch(() => {}) }
  const [leaving, setLeaving] = useState(false)
  const close = () => { if (leaving) return; setLeaving(true); window.setTimeout(p.onClose, 380) }
  const [idle, setIdle] = useState(false)
  useEffect(() => {
    let t: ReturnType<typeof setTimeout>
    const wake = () => { setIdle(false); clearTimeout(t); t = setTimeout(() => setIdle(true), 3500) }
    wake()
    addEventListener('mousemove', wake); addEventListener('keydown', wake); addEventListener('pointerdown', wake)
    return () => { clearTimeout(t); removeEventListener('mousemove', wake); removeEventListener('keydown', wake); removeEventListener('pointerdown', wake) }
  }, [])
  const set = (o: Partial<VizOpts>) => setOpts((s) => { const n = { ...s, ...o }; try { localStorage.setItem(KEY, JSON.stringify(n)) } catch { } return n })

  useEffect(() => {
    if (opts.bgMode !== 'shader' || !canvas.current) return
    try { viz.current = new Viz(canvas.current); viz.current.start() } catch (e) { setGlErr(e instanceof Error ? e.message : 'WebGL is not available') }
    return () => { viz.current?.stop(); viz.current = null }
  }, [opts.bgMode])
  useEffect(() => { if (viz.current) viz.current.opts = opts }, [opts, opts.bgMode])
  useEffect(() => { if (!track.art) viz.current?.setTint(p.tint) }, [p.tint, track.art])
  useEffect(() => {
    if (!track.art) return
    let alive = true
    palette(img(track.art), viz.current?.color ?? [0.6, 0.62, 0.68]).then((pl) => { if (alive) viz.current?.setPalette(pl) })
    viz.current?.setCover(img(track.art))
    return () => { alive = false }
  }, [track.art, opts.bgMode])
  useEffect(() => { if (viz.current) viz.current.playing = playing }, [playing, opts.bgMode])

  const outside = track.provider === 'spotify' || track.provider === 'apple' || track.provider === 'local'
  useEffect(() => {
    if (!isTauri || !outside || !playing || !opts.reactive || opts.bgMode !== 'shader') return
    let off: (() => void) | undefined, gone = false
    rust('viz_start').then(async () => {
      const { listen } = await import('@tauri-apps/api/event')
      const un = await listen<{ sr: number; d: string }>('viz-fft', (e) => setExternalSpectrum(e.payload.sr, Uint8Array.from(atob(e.payload.d), (c) => c.charCodeAt(0))))
      if (gone) un(); else off = un
    }).catch(() => {})
    return () => { gone = true; off?.(); rust('viz_stop').catch(() => {}) }
  }, [outside, playing, opts.reactive, opts.bgMode])
  const firstTrack = useRef(true)
  useEffect(() => {
    if (firstTrack.current) { firstTrack.current = false; return }
    if (!opts.autoShader || opts.bgMode !== 'shader') return
    setOpts((s) => { const others = PRESETS.filter((x) => x !== s.preset); const n = { ...s, preset: others[Math.floor(Math.random() * others.length)] }; try { localStorage.setItem(KEY, JSON.stringify(n)) } catch { } return n })
  }, [track.id])
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { if (panel) setPanel(false); else if (clean) setClean(false); else close() }
      else if (e.key === 'ArrowRight' && e.altKey) setOpts((s) => { const n = { ...s, preset: PRESETS[(PRESETS.indexOf(s.preset) + 1) % PRESETS.length] }; try { localStorage.setItem(KEY, JSON.stringify(n)) } catch { } return n })
    }
    addEventListener('keydown', k)
    return () => removeEventListener('keydown', k)
  }, [panel, clean, p.onClose, leaving])

  const ly = useLyrics(track)
  const tools = useLyricTools(track, ly)
  const { positionMs, durationMs } = usePos()

  const solo = ly === null || (!!ly && (ly.lines.length === 0 || (ly.lines.length === 1 && /instrumental/i.test(ly.lines[0].text))))

  return (
    <div className={'nf' + (clean ? ' clean' : '') + (leaving ? ' leaving' : '') + (idle && !panel ? ' nfidle' : '')} role="dialog" aria-label="Full screen now playing">
      {opts.bgMode === 'shader' ? <canvas ref={canvas} className="nfgl" /> : <div className="lybg nfcoverbg" aria-hidden style={{ '--cover': track.art ? `url("${img(track.art)}")` : 'none' } as CSSProperties}><i /><i /><i /><i /></div>}
      <div className="nfshade" style={{ '--dim': opts.dim } as CSSProperties} />
      {glErr && <p className="nferr">The visualizer needs WebGL ({glErr}).</p>}

      <div className="nftop">
        <button className="icon nfclose" title="Close (Esc)" aria-label="Close" onClick={close}><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m6 9 6 6 6-6" /></svg></button>
        <span className="nfsp" />
        <div className="nfpill">
          {ly && <LyricTools t={tools} synced={ly.synced} />}
          <button className={'icon' + (p.windowFull ? ' lit' : '')} title={p.windowFull ? 'Leave full screen' : 'Full screen window'} aria-label="Full screen window" onClick={p.onWindowFull}><I d={IC.full} size={22} /></button>
          <button className={'icon' + (clean ? ' lit' : '')} title="Visualizer only (Esc to come back)" aria-label="Visualizer only" onClick={() => setClean((c) => !c)}><I d={IC.video} size={22} /></button>
          <button className={'icon' + (panel ? ' lit' : '')} title="Visualizer settings" aria-label="Visualizer settings" onClick={() => setPanel((s) => !s)}><I d={IC.gear} size={22} /></button>
        </div>
      </div>

      {panel && (
        <div className="nfpanel" role="group" aria-label="Visualizer settings">
          <header><h4>Visualizer</h4><button className="nfreset" onClick={() => { set({ ...defaultViz }); setCover(true); try { localStorage.setItem(KEY + '.cover', '1') } catch { } }}>Reset</button></header>
          <div className="nfseg" role="radiogroup" aria-label="Background">
            {([['shader', 'Visualizer'], ['cover', 'Album art glow']] as const).map(([v, l]) => <button key={v} role="radio" aria-checked={opts.bgMode === v} className={opts.bgMode === v ? 'on' : ''} onClick={() => set({ bgMode: v })}>{l}</button>)}
          </div>
          {opts.bgMode === 'shader' && <>
          <div className="nfgroup"><span>Style</span>
            <div className="nftiles" role="radiogroup" aria-label="Shader">
              {PRESETS.map((n) => <button key={n} role="radio" aria-checked={opts.preset === n} className={opts.preset === n ? 'on' : ''} onClick={() => set({ preset: n })}>{n}</button>)}
            </div>
          </div>
          <div className="nfgroup"><span>Colours</span>
            <div className="nfseg" role="radiogroup" aria-label="Colours">
              {([['cover', 'Cover'], ['rainbow', 'Rainbow'], ['mono', 'Black & white']] as const).map(([v, l]) => <button key={v} role="radio" aria-checked={opts.color === v} className={opts.color === v ? 'on' : ''} onClick={() => set({ color: v })}>{l}</button>)}
            </div>
          </div>
          </>}
          <div className="nfcard">
          {opts.bgMode === 'shader' && <>
          <label className="nfsl"><span>Speed</span><input className="slider" type="range" min={0.2} max={3} step={0.05} value={opts.speed} style={{ '--p': ((opts.speed - 0.2) / 2.8) * 100 + '%' } as CSSProperties} onChange={(e) => set({ speed: Number(e.target.value) })} /><em>{opts.speed.toFixed(2)}×</em></label>
          <label className="nfsl"><span>Intensity</span><input className="slider" type="range" min={0} max={2} step={0.05} value={opts.intensity} style={{ '--p': (opts.intensity / 2) * 100 + '%' } as CSSProperties} onChange={(e) => set({ intensity: Number(e.target.value) })} /><em>{Math.round(opts.intensity * 100)}%</em></label>
          </>}
          <label className="nfsl"><span>Darken</span><input className="slider" type="range" min={0} max={0.8} step={0.05} value={opts.dim} style={{ '--p': (opts.dim / 0.8) * 100 + '%' } as CSSProperties} onChange={(e) => set({ dim: Number(e.target.value) })} /><em>{Math.round(opts.dim * 100)}%</em></label>
          </div>
          <div className="nftog nfcard">
            <label className="nfrow"><span>React to the music</span><button role="switch" aria-checked={opts.reactive} className={'switch' + (opts.reactive ? ' on' : '')} onClick={() => set({ reactive: !opts.reactive })}><i /></button></label>
            <label className="nfrow"><span>Show the cover</span><button role="switch" aria-checked={cover} className={'switch' + (cover ? ' on' : '')} onClick={() => { setCover(!cover); try { localStorage.setItem(KEY + '.cover', cover ? '0' : '1') } catch { } }}><i /></button></label>
            {opts.bgMode === 'shader' && <label className="nfrow"><span>New style every song</span><button role="switch" aria-checked={opts.autoShader} className={'switch' + (opts.autoShader ? ' on' : '')} onClick={() => set({ autoShader: !opts.autoShader })}><i /></button></label>}
          </div>
          <small>Alt + → switches style. Spotify, Apple Music and local files are measured from your computer's sound output.</small>
        </div>
      )}

      <div className={'nfmain' + (solo ? ' solo' : '')}>
        <section className="nfleft">
          {cover && <div className={'nfcover' + (playing ? ' playing' : '')}><Art t={track} /></div>}
          <div className="nfmeta"><b>{track.title}</b><span>{track.album ? track.album + ' · ' : ''}{track.artist}</span></div>
          {!durationMs ? <div className="nfseek live" /> : <div className="nfseek">
            <time>{fmt(positionMs)}</time>
            <input type="range" min={0} max={durationMs || 1} value={Math.min(positionMs, durationMs || 1)} aria-label="Seek" style={{ '--p': (durationMs ? (positionMs / durationMs) * 100 : 0) + '%' } as CSSProperties} onChange={(e) => p.onSeek(Number(e.target.value))} />
            <time>{fmt(durationMs)}</time>
          </div>}
          <div className="nfctl">
            <button className={'icon heart' + (p.liked ? ' on' : '')} aria-label="Like" onClick={p.onLike}><I d={IC.heart} size={26} /></button>
            <button className={'icon' + (p.shuffle ? ' lit' : '')} aria-label="Shuffle" onClick={p.onShuffle}><I d={IC.shuffle} size={24} /></button>
            <button className="icon" aria-label="Previous" onClick={p.onPrev}><I d={IC.prev} size={30} /></button>
            <button className="pp big" aria-label={playing ? 'Pause' : 'Play'} onClick={p.onToggle}>{p.starting ? <span className="spin" /> : <I d={playing ? IC.pause : IC.play} size={30} />}</button>
            <button className="icon" aria-label="Next" onClick={p.onNext}><I d={IC.next} size={30} /></button>
            <button className={'icon rep' + (p.repeat !== 'off' ? ' lit' : '')} aria-label="Repeat" onClick={p.onRepeat}><I d={IC.repeat} size={24} />{p.repeat === 'one' && <i>1</i>}</button>
            <button className={'icon' + (shared ? ' lit' : '')} title="Copy a link to this song" aria-label="Share" onClick={share}>{shared ? <I d={IC.check} size={24} /> : <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M12 3v12M7.5 7.5 12 3l4.5 4.5M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7" /></svg>}</button>
          </div>
        </section>

        <section className="nfly">
          {ly === undefined && <p className="lyn">Finding lyrics…</p>}
          {ly === null && <p className="lyn">No lyrics found for this song.</p>}
          {ly && <LyricLines ly={ly} playing={playing} onSeek={p.onSeek} size="full" offset={tools.offset} trans={tools.trans} />}
        </section>
      </div>
    </div>
  )
}
