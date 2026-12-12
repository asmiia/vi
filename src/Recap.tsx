import { useMemo, useState } from 'react'
import { loadPlays, recap, years } from './stats'

const hourLabel = (h: number) => new Date(2000, 0, 1, h).toLocaleTimeString(undefined, { hour: 'numeric' })
const hm = (m: number) => (m >= 120 ? `${Math.round(m / 60)} h` : `${m} min`)

/** "Your year in music", worked out from what you actually listened to on this computer. */
export default function Recap() {
  const plays = useMemo(loadPlays, [])
  const ys = useMemo(() => years(plays), [plays])
  const [year, setYear] = useState(ys[0] ?? new Date().getFullYear())
  const r = useMemo(() => recap(plays, year), [plays, year])
  return (
    <section className="rcp">
      <header>
        <h3 className="svh">Your year in music</h3>
        {ys.length > 1 && <select value={year} onChange={(e) => setYear(Number(e.target.value))} aria-label="Year">{ys.map((y) => <option key={y} value={y}>{y}</option>)}</select>}
      </header>
      {r.plays === 0 ? <p className="rcp-empty">Nothing yet for {year}. Songs you listen to for 30 seconds or more are counted here, and everything stays on this computer.</p> : <>
        <div className="rcp-stats">
          <div><b>{hm(r.minutes)}</b><span>listened</span></div>
          <div><b>{r.plays.toLocaleString()}</b><span>plays</span></div>
          <div><b>{r.songs.toLocaleString()}</b><span>different songs</span></div>
          <div><b>{r.artists.toLocaleString()}</b><span>artists</span></div>
          {r.streak > 1 && <div><b>{r.streak} days</b><span>longest streak</span></div>}
          {r.busiestHour !== null && <div><b>{hourLabel(r.busiestHour)}</b><span>when you listen most</span></div>}
          {r.busiestDay && <div><b>{r.busiestDay}</b><span>your biggest day</span></div>}
        </div>
        <div className="rcp-cols">
          <ol>
            <li className="rcp-h">Top songs</li>
            {r.topSongs.map((s, i) => <li key={i}><em>{i + 1}</em>{s.art ? <img src={s.art} alt="" loading="lazy" /> : <i />}<span><b>{s.title}</b>{s.artist}</span><small>{s.plays}×</small></li>)}
          </ol>
          <ol>
            <li className="rcp-h">Top artists</li>
            {r.topArtists.map((a, i) => <li key={i}><em>{i + 1}</em><i /><span><b>{a.name}</b>{hm(a.minutes)}</span><small>{a.plays}×</small></li>)}
          </ol>
        </div>
      </>}
    </section>
  )
}
