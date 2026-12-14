import type { CSSProperties } from 'react'
import { LABELS, PRESETS, defaultEq, type EqState } from '../lib/eq'
import Select from './Select'

interface Props { eq: EqState; set: (e: EqState) => void; onClose?: () => void; inline?: boolean }

export default function EqPanel({ eq, set, onClose, inline }: Props) {
  const db = (n: number) => `${n > 0 ? '+' : ''}${n}`
  const setGain = (i: number, v: number) => set({ ...eq, preset: 'Custom', gains: eq.gains.map((g, j) => (j === i ? v : g)) })
  return (
    <div className={'eqp' + (inline ? ' inline' : '')} role="dialog" aria-label="Equalizer">
      <header>
        <b>Equalizer</b>
        <Select label="Preset" value={eq.preset} options={[...(eq.preset === 'Custom' ? ['Custom'] : []), ...Object.keys(PRESETS)]} onChange={(v) => PRESETS[v] && set({ ...eq, preset: v, gains: PRESETS[v] })} />
        <button role="switch" aria-checked={eq.on} className={'switch' + (eq.on ? ' on' : '')} onClick={() => set({ ...eq, on: !eq.on })}><i /></button>
        {onClose && <button className="icon" onClick={onClose} aria-label="Close">✕</button>}
      </header>

      <div className={'eqbands' + (eq.on ? '' : ' off')}>
        <div className="eqb pre">
          <span>{db(eq.preamp)}</span>
          <input type="range" min={-12} max={12} step={0.5} value={eq.preamp} aria-label="Preamp" onChange={(e) => set({ ...eq, preset: eq.preset, preamp: Number(e.target.value) })} />
          <em>Pre</em>
        </div>
        {eq.gains.map((g, i) => (
          <div className="eqb" key={LABELS[i]}>
            <span>{db(g)}</span>
            <input type="range" min={-12} max={12} step={0.5} value={g} aria-label={`${LABELS[i]} Hz`} style={{ '--p': ((g + 12) / 24) * 100 + '%' } as CSSProperties}
              onChange={(e) => setGain(i, Number(e.target.value))} />
            <em>{LABELS[i]}</em>
          </div>
        ))}
      </div>

      <footer>
        <small>Works on YouTube, SoundCloud and local files, and on Spotify songs with "Effects on Spotify songs" turned on. Apple Music audio is copy-protected.</small>
        <button className="btn" onClick={() => set(defaultEq)}>Reset</button>
      </footer>
    </div>
  )
}
