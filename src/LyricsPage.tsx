import { useEffect, useState } from 'react'
import type { Track } from './types'
import { activeIndex, getLyrics, type Lyrics } from './lyrics'
import LyricLines from './LyricLines'
import { trackKey, usePos } from './store'
import { I, IC } from './icons'
import { rust } from './native'
import { loadSettings } from './settings'

/** undefined = loading, null = none found. */
export function useLyrics(t: Track | null) {
  const [ly, setLy] = useState<Lyrics | null | undefined>(undefined)
  const k = t ? trackKey(t) : ''
  useEffect(() => {
    if (!t) return setLy(null)
    let alive = true
    setLy(undefined)
    getLyrics(t).then((l) => alive && setLy(l))
    return () => { alive = false }
  }, [k]) // eslint-disable-line react-hooks/exhaustive-deps
  return ly
}

const OFF = 'vinyl.lyoff'
const loadOff = (k: string): number => { try { return Number(JSON.parse(localStorage.getItem(OFF) ?? '{}')[k] ?? 0) } catch { return 0 } }
const saveOff = (k: string, ms: number) => { try { const m = JSON.parse(localStorage.getItem(OFF) ?? '{}'); if (ms) m[k] = ms; else delete m[k]; localStorage.setItem(OFF, JSON.stringify(Object.fromEntries(Object.entries(m).slice(-300)))) } catch { /* storage blocked */ } }

/** Per-song lyrics sync offset (remembered) and an optional translation under each line. */
export function useLyricTools(track: Track, ly: Lyrics | null | undefined) {
  const k = trackKey(track)
  const [offset, setOff] = useState(() => loadOff(k))
  useEffect(() => setOff(loadOff(k)), [k])
  const [on, setOn] = useState(false)
  const [trans, setTrans] = useState<string[] | null>(null)
  const [busy, setBusy] = useState(false)
  const lang = loadSettings().lyricsLang
  useEffect(() => { setTrans(null) }, [k, lang])
  useEffect(() => {
    if (!on || !ly || trans) return
    let alive = true
    setBusy(true)
    rust<string[]>('translate_lines', { texts: ly.lines.map((l) => l.text), to: lang }).then((t) => alive && setTrans(t)).catch(() => alive && setOn(false)).finally(() => alive && setBusy(false))
    return () => { alive = false }
  }, [on, ly, trans, lang])
  return { offset, setOffset: (ms: number) => { setOff(ms); saveOff(k, ms) }, on, toggle: () => setOn((o) => !o), trans: on ? trans : null, busy }
}

/** Sync nudge (−/+ half a second) and the translate switch. */
export function LyricTools({ t, synced }: { t: ReturnType<typeof useLyricTools>; synced: boolean }) {
  return (
    <span className="lytools">
      {synced && (
        <span className="lyoff" title="Lyrics early or late? Nudge them. Remembered for this song.">
          <button aria-label="Show lyrics later" onClick={() => t.setOffset(t.offset + 500)}>−</button>
          <button className="v" onClick={() => t.setOffset(0)} title="Reset">{t.offset ? (t.offset > 0 ? '+' : '') + (t.offset / 1000).toFixed(1) + 's' : 'Sync'}</button>
          <button aria-label="Show lyrics earlier" onClick={() => t.setOffset(t.offset - 500)}>+</button>
        </span>
      )}
      <button className={'lytr' + (t.on ? ' on' : '')} title={t.on ? 'Hide the translation' : 'Translate the lyrics'} aria-label="Translate the lyrics" onClick={t.toggle}>{t.busy ? '…' : 'Aあ'}</button>
    </span>
  )
}

/** Full-page lyrics. Synced lyrics sweep word by word and scroll with the song; clicking a line seeks to it. */
export function LyricsView({ track, playing, onSeek, full = false, onFull }: { track: Track; playing: boolean; onSeek: (ms: number) => void; full?: boolean; onFull?: () => void }) {
  const ly = useLyrics(track)
  const tools = useLyricTools(track, ly)
  useEffect(() => {
    if (!full) return
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onFull?.()
    addEventListener('keydown', k)
    return () => removeEventListener('keydown', k)
  }, [full, onFull])

  return (
    <div className={'lyv' + (full ? ' full' : '')}>
      {full && <i className="lyglow" aria-hidden />}
      <header>
        <div><b>{track.title}</b><span>{track.artist}</span></div>
        <span className="lyhr">{ly && <LyricTools t={tools} synced={ly.synced} />}
        {onFull && <button className="icon" title={full ? 'Exit full screen (Esc)' : 'Full screen'} aria-label={full ? 'Exit full screen' : 'Full screen lyrics'} onClick={onFull}><I d={IC.full} size={22} /></button>}</span>
      </header>
      {ly === undefined && <p className="lyn">Finding lyrics…</p>}
      {ly === null && <p className="lyn">No lyrics found for this song.</p>}
      {ly && <LyricLines ly={ly} playing={playing} onSeek={onSeek} size={full ? 'full' : 'page'} offset={tools.offset} trans={tools.trans} />}
    </div>
  )
}

/** The small "Lyrics preview" card in the now-playing panel. */
export function LyricsPreview({ track, onOpen, hide }: { track: Track; onOpen: () => void; hide?: boolean }) {
  const ly = useLyrics(track)
  const { positionMs } = usePos()
  if (!ly || !ly.lines.length) return null
  const idx = ly.synced ? Math.max(0, activeIndex(ly.lines, positionMs)) : 0
  const lines = ly.lines.filter((l) => l.text)
  const at = Math.max(0, lines.findIndex((l) => l === ly.lines[idx]))
  return (
    <div className="lypx" data-hide={hide || undefined}><div>
    <button className="lyp" onClick={onOpen} tabIndex={hide ? -1 : 0}>
      <h4>Lyrics preview</h4>
      <div className="lypw">
        <div className="lypl" ref={(el) => { const row = el?.children[at] as HTMLElement | undefined; if (el && row) el.style.transform = `translateY(${-row.offsetTop}px)` }}>
          {lines.map((l, i) => <p key={i} className={i === at ? 'on' : ''}>{l.text}</p>)}
        </div>
      </div>
    </button>
    </div></div>
  )
}

/** One line of the song's lyrics (the one being sung), for the mini player. */
export function MiniLyric({ track }: { track: Track }) {
  const ly = useLyrics(track)
  const { positionMs } = usePos()
  if (!ly || !ly.synced) return null
  const i = activeIndex(ly.lines, positionMs)
  const text = i >= 0 ? ly.lines[i].text : ''
  return <p className="mini-ly" key={i}>{text || '♪'}</p>
}
