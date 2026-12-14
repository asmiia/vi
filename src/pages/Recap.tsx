import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import type { CSSProperties, ReactNode } from 'react'
import type { Track } from '../types'
import { img } from '../lib/imgcache'
import { isTauri, rust } from '../lib/native'
import { findTrack, loadPlays, recap, years, type Recap as R } from '../lib/stats'

const hourLabel = (h: number) => new Date(2000, 0, 1, h).toLocaleTimeString(undefined, { hour: 'numeric' })
const hm = (m: number) => (m >= 120 ? `${Math.round(m / 60)} h` : `${m} min`)
const SECS = 6.5

function Count({ to }: { to: number }) {
  const [v, setV] = useState(0)
  useEffect(() => {
    let raf = 0; const t0 = performance.now()
    const step = (n: number) => { const k = Math.min(1, (n - t0) / 1100); setV(Math.round(to * (1 - Math.pow(1 - k, 3)))); if (k < 1) raf = requestAnimationFrame(step) }
    raf = requestAnimationFrame(step)
    return () => cancelAnimationFrame(raf)
  }, [to])
  return <>{v.toLocaleString()}</>
}

const CARDS: { bg: string; fg: string; rid: string[] }[] = [
  { bg: '#0d0d0f', fg: '#ffffff', rid: ['#ff2d8a', '#ff8a00', '#7a3cff', '#00d8ff'] },
  { bg: '#19b0f0', fg: '#0b0b0b', rid: ['#ff2d8a', '#7a3cff', '#ffffff', '#0b0b0b'] },
  { bg: '#ee1d09', fg: '#ffffff', rid: ['#1ed760', '#fbf24a', '#ff7ab8', '#0b0b0b'] },
  { bg: '#fbf24a', fg: '#0b0b0b', rid: ['#2b2bff', '#ff2d8a', '#00c2ff', '#0b0b0b'] },
]
const loadImg = (src: string, cors = false) => new Promise<HTMLImageElement | null>((res) => { const i = new Image(); if (cors) i.crossOrigin = 'anonymous'; i.onload = () => res(i); i.onerror = () => res(null); i.src = src })

async function drawCard(r: R, v: number, art: HTMLImageElement | null, logo: HTMLImageElement | null) {
  const { bg, fg, rid } = CARDS[v % CARDS.length]
  const W = 1080, H = 1920, c = document.createElement('canvas'); c.width = W; c.height = H
  const g = c.getContext('2d')!
  g.fillStyle = bg; g.fillRect(0, 0, W, H)

  g.save(); g.beginPath(); g.rect(0, 0, W, 1060); g.clip()
  g.filter = 'blur(70px)'
  rid.forEach((col, k) => { g.fillStyle = col; g.globalAlpha = .55; g.beginPath(); g.arc(150 + k * 280, 220 + (k % 2) * 520, 330, 0, 7); g.fill() })
  g.filter = 'none'; g.globalAlpha = 1
  const band = (y0: number, amp: number, ph: number, n: number, gap: number) => {
    for (let i = 0; i < n; i++) {
      g.beginPath()
      for (let x = -40; x <= W + 40; x += 24) { const y = y0 + i * gap + amp * Math.sin(x / 210 + ph + i * .05) + amp * .45 * Math.sin(x / 95 + ph * 2) ; x === -40 ? g.moveTo(x, y) : g.lineTo(x, y) }
      g.strokeStyle = rid[i % rid.length]; g.lineWidth = gap * .62; g.globalAlpha = .9; g.stroke()
    }
  }
  g.filter = 'blur(1.2px)'
  band(40, 120, 0, 22, 17); band(520, 150, 2.1, 26, 15); band(880, 90, 4.2, 12, 16)
  g.filter = 'none'; g.globalAlpha = 1
  const fade = g.createLinearGradient(0, 760, 0, 1060); fade.addColorStop(0, bg + '00'); fade.addColorStop(1, bg); g.fillStyle = fade; g.fillRect(0, 760, W, 300)
  g.restore()

  const ax = 230, ay = 210, as = 620
  g.fillStyle = '#000'; g.fillRect(ax - 8, ay - 8, as + 16, as + 16)
  if (art) g.drawImage(art, ax, ay, as, as)
  else { g.fillStyle = rid[0]; g.fillRect(ax, ay, as, as); g.fillStyle = '#fff'; g.font = '900 200px "Bricolage Grotesque Variable", sans-serif'; g.textAlign = 'center'; g.fillText(String(r.year), ax + as / 2, ay + as / 2 + 70); g.textAlign = 'left' }
  const font = (w: number, px: number) => `${w} ${px}px "Bricolage Grotesque Variable", Inter, system-ui, sans-serif`
  g.fillStyle = fg; g.textBaseline = 'alphabetic'
  const col = (title: string, rows: string[], x: number) => {
    g.globalAlpha = .7; g.font = font(600, 30); g.fillText(title, x, 1130); g.globalAlpha = 1
    rows.slice(0, 5).forEach((t, i) => { g.font = font(800, 40); const head = `${i + 1}  `; let txt = head + t; while (g.measureText(txt).width > 430 && txt.length > 6) txt = txt.slice(0, -2); g.fillText(txt === head + t ? txt : txt + '…', x, 1200 + i * 66) })
  }
  col('Top Artists', r.topArtists.map((x) => x.name), 90); col('Top Songs', r.topSongs.map((x) => x.title), 570)
  g.globalAlpha = .7; g.font = font(600, 30); g.fillText('Minutes Listened', 90, 1580); g.globalAlpha = 1
  g.font = font(900, 140); g.fillText(r.minutes.toLocaleString(), 90, 1710)
  if (logo) g.drawImage(logo, 90, 1770, 80, 80)
  g.font = font(900, 58); g.fillText('Vi', 188, 1830); g.textAlign = 'right'; g.font = font(800, 38); g.fillText(`MY ${r.year} IN MUSIC`, 990, 1830); g.textAlign = 'left'
  return c
}

function ShareSlide({ r, onReplay }: { r: R; onReplay: () => void }) {
  const [v, setV] = useState(0)
  const [busy, setBusy] = useState(false)
  const [full, setFull] = useState<HTMLCanvasElement[]>([])
  useEffect(() => {
    let live = true
    void (async () => {
      const a = r.topSongs[0]?.art
      const [art, logo] = await Promise.all([a ? loadImg(img(a) as string, true) : Promise.resolve(null), loadImg('/logo.png')])
      const out: HTMLCanvasElement[] = []
      for (let k = 0; k < CARDS.length && live; k++) { out.push(await drawCard(r, k, art, logo)); setFull([...out]) }
    })()
    return () => { live = false }
  }, [r])
  const prev = useMemo(() => full.map((c) => { const t = document.createElement('canvas'); t.width = 360; t.height = 640; t.getContext('2d')!.drawImage(c, 0, 0, 360, 640); return t.toDataURL('image/jpeg', .9) }), [full])
  const save = () => {
    const c = full[v]; if (!c) return; setBusy(true)
    const name = `my-${r.year}-in-music-${v + 1}.png`
    if (isTauri) {
      rust<string | null>('save_image', { name, data: c.toDataURL('image/png').split(',')[1] }).then((p) => { if (p) void rust('show_in_folder', { path: p }).catch(() => {}) }).catch(() => {}).finally(() => setBusy(false))
      return
    }
    c.toBlob((b) => { if (b) { const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 4000) } setBusy(false) }, 'image/png')
  }
  return <div className="rcs-share">
    <div className="rcs-cards">
      {CARDS.map((_, k) => <button key={k} className={'rcs-card' + (k === v ? ' on' : '')} onClick={() => setV(k)} aria-label={`Card ${k + 1}`}>{prev[k] ? <img src={prev[k]} alt="" /> : <i />}</button>)}
    </div>
    <div className="rcs-dotsnav">{CARDS.map((_, k) => <i key={k} className={k === v ? 'on' : ''} onClick={() => setV(k)} />)}</div>
    <div className="rcs-acts"><button className="p" disabled={busy || !full[v]} onClick={save}>{busy ? 'Saving…' : 'Share'}</button></div>
    <button className="rcs-replay" onClick={onReplay}>↻ Replay from beginning</button>
  </div>
}

export const C = { pink: '#f6a5d0', blue: '#2b2bff', yellow: '#fbf24a', purple: '#7b1fe0', red: '#ff4a1c', green: '#25d366' }

export const Shape = ({ k, c }: { k: string; c: string }) => {
  if (k === 'four') return <svg viewBox="0 0 100 100"><g fill={c}><circle cx="27" cy="27" r="23" /><circle cx="73" cy="27" r="23" /><circle cx="27" cy="73" r="23" /><circle cx="73" cy="73" r="23" /></g></svg>
  if (k === 'star4') return <svg viewBox="0 0 100 100"><path fill={c} d="M50 0C54 30 70 46 100 50 70 54 54 70 50 100 46 70 30 54 0 50 30 46 46 30 50 0Z" /></svg>
  if (k === 'clover') return <svg viewBox="0 0 100 100"><path fill={c} d="M50 38C50 10 90 6 94 30 96 44 78 50 66 50 78 50 96 56 94 70 90 94 50 90 50 62 50 90 10 94 6 70 4 56 22 50 34 50 22 50 4 44 6 30 10 6 50 10 50 38Z" /></svg>
  if (k === 'sun') return <svg viewBox="0 0 120 64"><g fill={c}><path d="M10 64A50 50 0 0 1 110 64Z" />{[-70, -45, -20, 5, 30, 55, 80, 105, 130].map((a) => <rect key={a} x="56" y="-8" width="9" height="22" rx="2" transform={`translate(0 64) rotate(${a - 90 + 15} 60 0) translate(0 -64)`} />)}</g></svg>
  if (k === 'burst') return <svg viewBox="0 0 100 100"><polygon fill={c} points={Array.from({ length: 28 }, (_, i) => { const a = (i / 28) * Math.PI * 2, r = i % 2 ? 30 : 49; return `${50 + r * Math.cos(a)},${50 + r * Math.sin(a)}` }).join(' ')} /></svg>
  if (k === 'chev') return <svg viewBox="0 0 120 70"><g fill={c}>{[0, 28, 56, 84].map((x) => <path key={x} d={`M${x} 0H${x + 16}L${x + 40} 35 ${x + 16} 70H${x}L${x + 24} 35Z`} />)}</g></svg>
  if (k === 'pill') return <svg viewBox="0 0 100 100"><ellipse cx="50" cy="50" rx="50" ry="26" fill={c} /></svg>
  return <svg viewBox="0 0 100 100"><path fill={c} d="M10 90C0 40 40 0 70 8 100 16 100 60 70 66 50 70 52 90 30 96 20 98 12 96 10 90Z" /></svg>
}

const LAYOUTS: [string, string, number, number, number, number][][] = [
  [['blob', C.purple, 100, 100, 70, 10], ['four', C.pink, 9, 20, 15, 0], ['star4', C.blue, 92, 14, 9, 0], ['sun', C.yellow, 10, 97, 24, 0], ['burst', C.red, 88, 66, 10, 0], ['star4', C.yellow, 5, 50, 5, 0]],
  [['blob', C.blue, 0, 100, 62, 200], ['clover', C.yellow, 91, 84, 18, 0], ['four', C.pink, 91, 17, 14, 0], ['chev', C.green, 9, 17, 16, 0], ['burst', C.red, 12, 56, 9, 0], ['star4', C.pink, 95, 48, 6, 0]],
  [['sun', C.pink, 50, 101, 44, 0], ['clover', C.blue, 8, 20, 16, 0], ['four', C.red, 93, 24, 13, 0], ['chev', C.yellow, 90, 80, 14, 0], ['burst', C.yellow, 9, 80, 11, 0], ['star4', C.green, 5, 48, 5, 0]],
]

const BGS = [['#6a11cb', '#fff'], ['#f6a5d0', '#111'], ['#2b2bff', '#fff'], ['#fbf24a', '#111'], ['#ff4a1c', '#fff'], ['#25d366', '#111'], ['#7b1fe0', '#fff'], ['#111111', '#fff']]
const Shapes = ({ n, bg }: { n: number; bg: string }) => <div className="rcs-shapes" aria-hidden>{LAYOUTS[n % 3].map(([k, c, x, y, z, r], j) => <span key={j} style={{ left: x + '%', top: y + '%', width: z + 'vmin', '--r': r + 'deg', '--j': j } as CSSProperties}><Shape k={k} c={c === bg ? '#111' : c} /></span>)}</div>

interface Slide { hue: number; body: ReactNode; song?: [string, string]; art?: string; word?: string }

function slides(r: R, replay: () => void): Slide[] {
  const s: Slide[] = []
  s.push({ hue: 265, word: 'YOUR YEAR', art: r.topSongs[0]?.art, body: <><small>Your year in music</small><h1 className="rcs-year">{r.year}</h1><p>Here is what you listened to.</p></> })
  s.push({ hue: 330, word: 'MINUTES', body: <><small>You listened for</small><h1><Count to={r.minutes} /></h1><p>minutes across <b>{r.songs.toLocaleString()}</b> different songs{r.minutes >= 120 ? `, about ${Math.round(r.minutes / 60)} hours` : ''}.</p></> })
  s.push({ hue: 110, word: 'ON REPEAT', body: <><small>You showed up on</small><h1><Count to={r.daysListened} /></h1><p>different days{r.busiestMonth ? <>, most of all in <b>{r.busiestMonth}</b></> : ''}.</p></> })
  const a = r.topArtists[0]
  if (a) s.push({ hue: 200, word: a.name.toUpperCase(), art: r.topSongs.find((x) => x.artist.split(/,|&/)[0].trim() === a.name)?.art, body: <><small>Your top artist</small><h1 className="rcs-name">{a.name}</h1><p><b>{a.plays}</b> plays · {hm(a.minutes)}{r.topArtistShare >= 5 ? ` · ${r.topArtistShare}% of everything you played` : ''}</p></>, song: r.topSongs.find((x) => x.artist.split(/,|&/)[0].trim() === a.name) ? (({ title, artist }) => [title, artist] as [string, string])(r.topSongs.find((x) => x.artist.split(/,|&/)[0].trim() === a.name)!) : undefined })
  const t = r.topSongs[0]
  if (t) s.push({ hue: 25, word: 'NUMBER ONE', art: t.art, body: <><small>Your song of the year</small>{t.art && <div className="rcs-3d"><i className="rcs-disc" /><img className="rcs-art" src={t.art} alt="" /></div>}<h1 className="rcs-name">{t.title}</h1><p>{t.artist} · played <b>{t.plays}</b> times</p></>, song: [t.title, t.artist] })
  if (r.topSongs.length > 1) s.push({ hue: 150, body: <><small>Top songs</small><ol className="rcs-list">{r.topSongs.map((x, i) => <li key={i} style={{ '--i': i, '--w': Math.max(8, Math.round(100 * x.plays / r.topSongs[0].plays)) + '%' } as CSSProperties}><em>{i + 1}</em>{x.art ? <img src={x.art} alt="" /> : <u />}<span><b>{x.title}</b>{x.artist}</span><i>{x.plays}×</i></li>)}</ol></>, song: [r.topSongs[1].title, r.topSongs[1].artist] })
  if (r.topArtists.length > 1) s.push({ hue: 290, word: 'TOP ARTISTS', body: <><small>Top artists</small><ol className="rcs-list">{r.topArtists.map((x, i) => <li key={i} style={{ '--i': i, '--w': Math.max(8, Math.round(100 * x.minutes / r.topArtists[0].minutes)) + '%' } as CSSProperties}><em>{i + 1}</em>{x.art ? <img src={x.art} alt="" /> : <u>{x.name[0]}</u>}<span><b>{x.name}</b>{hm(x.minutes)}</span><i>{x.plays}×</i></li>)}</ol></> })
  const peak = Math.max(...r.hours)
  if (peak > 0) s.push({ hue: 175, word: 'ALL DAY', body: <><small>When you listen</small><h1 className="rcs-name">{r.busiestHour !== null ? `Around ${hourLabel(r.busiestHour)}` : 'All day'}</h1><div className="rcs-chart">{r.hours.map((v, h) => <b key={h} className={v === peak ? 'pk' : ''} style={{ '--i': h, '--v': Math.max(3, Math.round(100 * v / peak)) + '%' } as CSSProperties} />)}</div><div className="rcs-axis"><span>12 am</span><span>6 am</span><span>12 pm</span><span>6 pm</span></div></> })
  const habits = [r.busiestHour !== null && ['Most listening around', hourLabel(r.busiestHour)], r.busiestDay && ['Your biggest day', r.busiestDay], r.busiestWeekday && ['Favourite day to listen', r.busiestWeekday], r.streak > 1 && ['Longest streak', `${r.streak} days`]].filter(Boolean) as string[][]
  if (habits.length) s.push({ hue: 45, body: <><small>Your habits</small><div className="rcs-habits">{habits.map(([k, v], i) => <div key={k} style={{ '--i': i } as CSSProperties}><span>{k}</span><b>{v}</b></div>)}</div></> })
  s.push({ hue: 300, word: 'YOU ARE', body: <><small>You are a</small><h1 className="rcs-name">{r.persona}</h1><p>{r.busiestHour !== null ? `Your listening peaks around ${hourLabel(r.busiestHour)}.` : ''}</p></> })
  s.push({ hue: 265, body: <ShareSlide r={r} onReplay={replay} /> })

  let n = 0
  return s.map((x) => x.song || !r.topSongs.length ? x : { ...x, song: (({ title, artist }) => [title, artist] as [string, string])(r.topSongs[n++ % r.topSongs.length]) })
}

function Story({ r, onClose, onPlay, pool }: { r: R; onClose: () => void; onPlay: (t: Track) => void; pool: () => Track[] }) {
  useEffect(() => { window.dispatchEvent(new CustomEvent('vi-quiet', { detail: true })); return () => { window.dispatchEvent(new CustomEvent('vi-quiet', { detail: false })) } }, [])
  const [i, setI] = useState(0)
  const list = useMemo(() => slides(r, () => setI(0)), [r])
  const [leaving, setLeaving] = useState(false)
  const close = () => { if (leaving) return; setLeaving(true); window.setTimeout(onClose, 320) }
  const go = (d: number) => setI((x) => { const n = x + d; if (n >= list.length) { close(); return x } return Math.max(0, n) })
  useEffect(() => { if (i === list.length - 1) return; const id = window.setTimeout(() => go(1), SECS * 1000); return () => window.clearTimeout(id) }, [i])
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); else if (e.key === 'ArrowRight' || e.key === ' ') go(1); else if (e.key === 'ArrowLeft') go(-1) }
    window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k)
  })
  const sl = list[i]

  useEffect(() => { const [ti, ar] = sl.song ?? []; const t = ti ? findTrack(ti, ar!) ?? pool().find((x) => x.title === ti && x.artist === ar) : undefined; if (!t) return; const id = window.setTimeout(() => onPlay(t), 900); return () => window.clearTimeout(id) }, [i])
  return (
    <div className={'rcs' + (leaving ? ' leaving' : '')} style={{ '--h': sl.hue, '--bg': BGS[i % BGS.length][0], '--fg': BGS[i % BGS.length][1] } as CSSProperties} role="dialog" aria-label="Your year in music">
      <div className="rcs-bg" aria-hidden><i /><i /><i /></div>
      <Shapes key={'s' + i} n={i} bg={BGS[i % BGS.length][0]} />
      {sl.art && <div className="rcs-artbg" key={'a' + i} style={{ backgroundImage: `url("${sl.art}")` }} aria-hidden />}
      <div className="rcs-dots" aria-hidden />
      {sl.word && <div className="rcs-tick" key={'t' + i} aria-hidden>{[0, 1, 2].map((k) => <p key={k} style={{ '--k': k } as CSSProperties}>{Array(8).fill(sl.word).join('  ·  ')}</p>)}</div>}
      <div className="rcs-bars">{list.map((_, k) => <b key={k} className={k < i || (k === i && i === list.length - 1) ? 'done' : k === i ? 'now' : ''} style={{ '--d': SECS + 's' } as CSSProperties} />)}</div>
      {i < list.length - 1 && <div className="rcs-hit"><button aria-label="Previous" onClick={() => go(-1)} /><button aria-label="Next" onClick={() => go(1)} /></div>}
      <div className="rcs-slide" key={i}>{sl.body}</div>
    </div>
  )
}

export default function Recap({ onPlay, pool }: { onPlay: (t: Track) => void; pool: () => Track[] }) {
  const plays = useMemo(loadPlays, [])
  const ys = useMemo(() => years(plays), [plays])
  const [year, setYear] = useState(ys[0] ?? new Date().getFullYear())
  const [open, setOpen] = useState(false)
  const r = useMemo(() => recap(plays, year), [plays, year])
  const empty = r.plays === 0
  return (
    <>
      <div className={'rcp' + (empty ? ' empty' : '')} role="button" tabIndex={0} onClick={() => !empty && setOpen(true)} onKeyDown={(e) => { if (!empty && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); setOpen(true) } }}>
        <div className="rcp-glow" aria-hidden><i /><i /><i /></div>
        <div className="rcp-txt">
          <small>Your year in music</small>
          <h3>{empty ? `Nothing for ${year} yet` : `${year}: ${hm(r.minutes)} of music`}</h3>
          <p>{empty ? 'Songs you listen to for 30 seconds or more are counted here. It all stays on this computer.' : `${r.plays.toLocaleString()} plays · ${r.songs.toLocaleString()} songs · ${r.artists.toLocaleString()} artists${r.topArtists[0] ? ` · mostly ${r.topArtists[0].name}` : ''}`}</p>
        </div>
        <div className="rcp-act" onClick={(e) => e.stopPropagation()}>
          {ys.length > 1 && <select value={year} onChange={(e) => setYear(Number(e.target.value))} aria-label="Year">{ys.map((y) => <option key={y} value={y}>{y}</option>)}</select>}
          {!empty && <button className="rcp-open" onClick={() => setOpen(true)}>Open</button>}
        </div>
      </div>
      {open && createPortal(<Story r={r} onClose={() => setOpen(false)} onPlay={onPlay} pool={pool} />, document.body)}
    </>
  )
}
