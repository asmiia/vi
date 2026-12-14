import { memo, type CSSProperties } from 'react'
import type { Track } from '../types'
import { I, IC } from './icons'
import { Art, fmt, DjLogo } from './ui'
import { usePos } from '../lib/store'
import { FX_PRESETS, type FxState } from '../lib/eq'

export type Repeat = 'off' | 'all' | 'one'

interface Props {
  onMenu?: (e: React.MouseEvent) => void
  now: Track | null
  playing: boolean
  starting?: boolean
  liked: boolean
  shuffle: boolean
  repeat: Repeat
  volume: number
  lyrics: boolean
  panel: boolean
  fullscreen: boolean
  onLike: () => void
  onToggle: () => void
  onPrev: () => void
  onNext: () => void
  onSeek: (ms: number) => void
  onShuffle: () => void
  onRepeat: () => void
  onVolume: (v: number) => void
  onLyrics: () => void
  onPanel: () => void
  queue: boolean
  onQueue: () => void
  dj?: { on: boolean; onClick: () => void }
  djTalk?: { title: string } | null
  onMini: () => void
  fx: FxState
  onFx: (fx: FxState) => void
  onArtist: (name: string) => void
  onAlbum: () => void
  onFullscreen: () => void
}

function Scrub({ disabled, onSeek }: { disabled: boolean; onSeek: (ms: number) => void }) {
  const { positionMs, durationMs } = usePos()
  const pos = Math.min(positionMs, durationMs || 1)
  if (!durationMs) return <div className="scrub live" />
  return (
    <div className="scrub">
      <time>{fmt(positionMs)}</time>
      <span className="scrubw">
      <input type="range" min={0} max={durationMs || 1} value={pos} disabled={disabled} aria-label="Seek"
        style={{ '--p': (durationMs ? (pos / durationMs) * 100 : 0) + '%' } as CSSProperties} onChange={(e) => onSeek(Number(e.target.value))} /></span>
      <time>{fmt(durationMs)}</time>
    </div>
  )
}

export default memo(function PlayerBar(p: Props) {
  const same = (f: FxState) => f.speed === p.fx.speed && f.keepPitch === p.fx.keepPitch && f.reverb === p.fx.reverb && (f.pitch ?? 0) === (p.fx.pitch ?? 0) && (f.drive ?? 0) === (p.fx.drive ?? 0)
  const fxOn = !same(FX_PRESETS.Off)
  const { now } = p
  const volIcon = p.volume === 0 ? IC.mute : p.volume < 0.5 ? IC.volLow : IC.vol
  return (
    <footer className="bar">
      <div className="np" onContextMenu={p.onMenu}>
        {p.djTalk && <div className="thumb big"><DjLogo /></div>}
        {p.djTalk && <div><b>{p.djTalk.title}</b><span>DJ Vi</span></div>}
        {!p.djTalk && now && <div className="thumb big"><Art t={now} /></div>}
        {!p.djTalk && now && <div><b>{now.album ? <button className="lnk" onClick={p.onAlbum}>{now.title}</button> : now.title}</b><span>{now.artist.split(/(\s*(?:,|&| feat\.? | ft\.? | x )\s*)/i).map((part, i) => (i % 2 ? <span key={i}>{part}</span> : <button key={i} className="lnk" onClick={() => p.onArtist(part.trim())}>{part}</button>))}</span></div>}
        {now && <button className={'icon heart' + (p.liked ? ' on' : '')} aria-label="Like" onClick={p.onLike}><I d={IC.heart} size={20} /></button>}
      </div>

      <div className="mid">
        <div className="ctl">
          <button className={'icon ctlb' + (p.shuffle ? ' lit' : '')} aria-label="Shuffle" title="Shuffle" onClick={p.onShuffle}><I d={IC.shuffle} size={20} /></button>
          <button className="icon ctlb" aria-label="Previous" onClick={p.onPrev} disabled={!now}><I d={IC.prev} size={22} /></button>
          <button className="pp" aria-label={p.playing ? 'Pause' : 'Play'} onClick={p.onToggle} disabled={!now}>{p.starting ? <span className="spin" aria-label="Loading" /> : <I d={p.playing ? IC.pause : IC.play} size={20} />}</button>
          <button className="icon ctlb" aria-label="Next" onClick={p.onNext} disabled={!now}><I d={IC.next} size={22} /></button>
          <button className={'icon ctlb rep' + (p.repeat !== 'off' ? ' lit' : '')} aria-label="Repeat" title={`Repeat: ${p.repeat}`} onClick={p.onRepeat}>
            <I d={IC.repeat} size={20} />{p.repeat === 'one' && <i>1</i>}
          </button>
        </div>
        <Scrub disabled={!now} onSeek={p.onSeek} />
      </div>

      <div className="end">
        {p.dj && <button className={'icon djbtn' + (p.dj.on ? ' on' : '')} title={p.dj.on ? 'DJ: switch to a new vibe' : 'Start the DJ'} aria-label={p.dj.on ? 'DJ: switch to a new vibe' : 'Start the DJ'} onClick={p.dj.onClick}><DjLogo ring /></button>}
        <button className={'icon' + (p.lyrics ? ' lit' : '')} title="Lyrics" aria-label="Lyrics" onClick={p.onLyrics}><I d={IC.mic} size={20} /></button>
        <button className={'icon' + (p.queue ? ' lit' : '')} title="Queue" aria-label="Queue" onClick={p.onQueue}><I d={IC.queue} size={20} /></button>
        <button className={'icon' + (p.panel ? ' lit' : '')} title="Now playing view" aria-label="Now playing view" onClick={p.onPanel}><I d={IC.np} size={20} /></button>
        <div className="volw" onWheel={(e) => p.onVolume(Math.max(0, Math.min(1, p.volume - Math.sign(e.deltaY) * 0.05)))}>
          <button className="icon" aria-label={p.volume === 0 ? 'Unmute' : 'Mute'} title="Volume" onClick={() => p.onVolume(p.volume === 0 ? 0.7 : 0)}><I d={volIcon} size={20} /></button>
          <div className="volpop"><div>
            <div className="volhd"><I d={IC.vol} size={14} /><b>Volume</b><span>{Math.round(p.volume * 100)}%</span></div>
            <input className="vol" type="range" min={0} max={1} step={0.01} value={p.volume} aria-label="Volume"
              style={{ '--p': p.volume * 100 + '%' } as CSSProperties} onChange={(e) => p.onVolume(Number(e.target.value))} />
          </div></div>
        </div>
        <div className="volw fxw">
          <button className={'icon' + (fxOn ? ' lit' : '')} aria-label="Effects" title="Effects" onClick={() => p.onFx(FX_PRESETS.Off)}><I d={IC.eq} size={20} /></button>
          <div className="volpop"><div>
            <div className="volhd"><I d={IC.eq} size={14} /><b>Effects</b><span>{p.fx.speed.toFixed(2)}×</span></div>
            <div className="fxchips">
              {Object.entries(FX_PRESETS).map(([name, f]) => (
                <button key={name} className={'fxchip' + (same(f) ? ' on' : '')} onClick={() => p.onFx(f)}><span>{name === 'Off' ? 'Normal' : name}</span>{same(f) && <I d={IC.check} size={16} />}</button>
              ))}
            </div>
            <div className="fxsp"><span>Speed</span>
              <input className="vol" type="range" min={0.5} max={1.5} step={0.05} value={p.fx.speed} aria-label="Speed"
                style={{ '--p': (p.fx.speed - 0.5) * 100 + '%' } as CSSProperties} onChange={(e) => p.onFx({ ...p.fx, speed: Number(e.target.value) })} />
              <div className="fxends"><small>0.5×</small><button onClick={() => p.onFx({ ...p.fx, speed: 1 })}>1×</button><small>1.5×</small></div>
            </div>
          </div></div>
        </div>
        <button className="icon" title="Mini player" aria-label="Mini player" onClick={p.onMini}><I d={IC.mini} size={20} /></button>
        <button className={'icon' + (p.fullscreen ? ' lit' : '')} title="Fullscreen" aria-label="Fullscreen" onClick={p.onFullscreen}><I d={IC.full} size={20} /></button>
      </div>
    </footer>
  )
})

export function MiniSeek({ disabled, onSeek }: { disabled: boolean; onSeek: (ms: number) => void }) {
  const { positionMs, durationMs } = usePos()
  const pos = Math.min(positionMs, durationMs || 1)
  if (!durationMs) return <div className="scrub mini-seek live" />
  return (
    <div className="scrub mini-seek">
      <time>{fmt(positionMs)}</time>
      <input type="range" min={0} max={durationMs || 1} value={pos} disabled={disabled} aria-label="Seek" style={{ '--p': (durationMs ? (pos / durationMs) * 100 : 0) + '%' } as CSSProperties} onChange={(e) => onSeek(Number(e.target.value))} />
      <time>{fmt(durationMs)}</time>
    </div>
  )
}
