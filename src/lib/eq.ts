

export const BANDS = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000]
export const LABELS = ['31', '62', '125', '250', '500', '1k', '2k', '4k', '8k', '16k']

export const PRESETS: Record<string, number[]> = {
  Flat: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  'Bass boost': [6, 5, 4, 2, 0, 0, 0, 0, 0, 0],
  'Treble boost': [0, 0, 0, 0, 0, 1, 2, 4, 5, 6],
  Vocal: [-2, -2, -1, 1, 3, 4, 3, 1, 0, -1],
  Rock: [4, 3, 2, 0, -1, -1, 1, 3, 4, 4],
  Electronic: [5, 4, 1, 0, -2, 2, 1, 1, 4, 5],
  'Hip-hop': [5, 4, 2, 3, -1, -1, 2, -1, 2, 3],
  Acoustic: [3, 2, 1, 1, 2, 2, 3, 3, 2, 1],
  Loudness: [6, 4, 0, 0, -2, 0, -1, -5, 5, 1],
}

export interface EqState { on: boolean; preset: string; preamp: number; gains: number[] }
export const defaultEq: EqState = { on: true, preset: 'Flat', preamp: 0, gains: PRESETS.Flat }

export interface FxState { speed: number; keepPitch: boolean; reverb: number; pitch?: number; drive?: number }
export const defaultFx: FxState = { speed: 1, keepPitch: false, reverb: 0 }
export const FX_PRESETS: Record<string, FxState> = {
  Off: defaultFx,
  'Sped up': { speed: 1.25, keepPitch: false, reverb: 0 },
  Nightcore: { speed: 1.35, keepPitch: false, reverb: 0.1 },
  Slowed: { speed: 0.85, keepPitch: false, reverb: 0 },
  'Slowed + reverb': { speed: 0.85, keepPitch: false, reverb: 0.55 },
  'Big room': { speed: 1, keepPitch: true, reverb: 0.7 },
}

type Chain = { pre: GainNode; filters: BiquadFilterNode[]; dry: GainNode; wet: GainNode; shift: Shifter; pDry: GainNode; pWet: GainNode; dDry: GainNode; dWet: GainNode; sw: { on: boolean; set: (on: boolean) => void }[] }

interface Shifter { input: GainNode; output: GainNode; set(semitones: number): void }
export function shifter(c: BaseAudioContext): Shifter {
  const T = 0.1, F = 0.05
  const n1 = Math.round(T * c.sampleRate), n2 = Math.round((T - 2 * F) * c.sampleRate), n = n1 + n2
  const ramp = (up: boolean) => {
    const b = c.createBuffer(1, n, c.sampleRate); const d = b.getChannelData(0)
    for (let i = 0; i < n1; i++) d[i] = up ? (n1 - i) / n : i / n1
    return b
  }
  const fadeBuf = (() => {
    const b = c.createBuffer(1, n, c.sampleRate); const d = b.getChannelData(0); const fl = Math.round(F * c.sampleRate)
    for (let i = 0; i < n1; i++) d[i] = i < fl ? Math.sqrt(i / fl) : i >= n1 - fl ? Math.sqrt(1 - (i - (n1 - fl)) / fl) : 1
    return b
  })()
  const loop = (buf: AudioBuffer) => { const s = c.createBufferSource(); s.buffer = buf; s.loop = true; return s }
  const input = c.createGain(), output = c.createGain()
  const down = [loop(ramp(false)), loop(ramp(false))], up = [loop(ramp(true)), loop(ramp(true))]
  const downG = [c.createGain(), c.createGain()], upG = [c.createGain(), c.createGain()]
  const amt = [c.createGain(), c.createGain()]
  const del = [c.createDelay(), c.createDelay()]
  const fades = [loop(fadeBuf), loop(fadeBuf)]
  const mix = [c.createGain(), c.createGain()]
  for (let k = 0; k < 2; k++) {
    down[k].connect(downG[k]); up[k].connect(upG[k]); downG[k].connect(amt[k]); upG[k].connect(amt[k])
    amt[k].connect(del[k].delayTime)
    mix[k].gain.value = 0; fades[k].connect(mix[k].gain)
    input.connect(del[k]); del[k].connect(mix[k]); mix[k].connect(output)
  }
  let started = false
  const start = () => {
    if (started) return
    started = true
    const t = c.currentTime + 0.05, t2 = t + T - F
    down[0].start(t); up[0].start(t); fades[0].start(t)
    down[1].start(t2); up[1].start(t2); fades[1].start(t2)
  }
  return {
    input, output,
    set(st: number) {
      if (st === 0) return
      start()
      const mult = 2 ** (st / 12) - 1
      const k = Math.abs(mult) * 0.5 * 0.1
      for (let i = 0; i < 2; i++) { downG[i].gain.value = mult > 0 ? 0 : 1; upG[i].gain.value = mult > 0 ? 1 : 0; amt[i].gain.setTargetAtTime(k * 2, c.currentTime, 0.01) }
    },
  }
}

const driveCurve = (k: number) => { const n = 2048; const a = new Float32Array(n); for (let i = 0; i < n; i++) { const x = (i / (n - 1)) * 2 - 1; a[i] = Math.tanh(k * x) / Math.tanh(k) } return a }
let ctx: AudioContext | undefined
let state: EqState = defaultEq
let fx: FxState = defaultFx
let ir: AudioBuffer | undefined
let tap: AnalyserNode | undefined
const fftBuf = new Uint8Array(1024)
export interface Levels { b: number; m: number; h: number; beat: number; spec: Uint8Array }
const spec = new Uint8Array(64)
const peak = { b: 0.3, m: 0.3, h: 0.3, all: 0.3 }
const slow = { b: 0, m: 0, h: 0 }
let lvl = { b: 0, m: 0, h: 0 }

let ext: { t: number; sr: number; d: Uint8Array } | null = null
export const setExternalSpectrum = (sr: number, d: Uint8Array) => { ext = { t: performance.now(), sr, d } }
export function levels(): Levels | null {
  let hz: number
  if (ext && performance.now() - ext.t < 300) { fftBuf.set(ext.d.subarray(0, fftBuf.length)); hz = ext.sr / 2048 }
  else if (tap && ctx) { tap.getByteFrequencyData(fftBuf); hz = ctx.sampleRate / tap.fftSize }
  else return null
  const band = (lo: number, hi: number) => {
    const a = Math.max(1, Math.floor(lo / hz)), z = Math.min(fftBuf.length - 1, Math.max(a + 1, Math.ceil(hi / hz)))
    let s = 0
    for (let i = a; i < z; i++) s += fftBuf[i]
    return s / (z - a) / 255
  }
  const raw = { b: band(25, 150), m: band(150, 2000), h: band(2000, 9000) }
  if (raw.b + raw.m + raw.h < 0.002) return null
  const out: Record<'b' | 'm' | 'h', number> = { b: 0, m: 0, h: 0 }
  for (const k of ['b', 'm', 'h'] as const) {
    peak[k] = Math.max(raw[k], peak[k] * 0.997, 0.12)
    const n = Math.min(1, raw[k] / peak[k])
    lvl[k] += (n - lvl[k]) * (n > lvl[k] ? 0.7 : 0.18)
    slow[k] += (n - slow[k]) * 0.05
    out[k] = lvl[k]
  }
  const beat = Math.max(0, Math.min(1, (lvl.b - slow.b) * 3.2))

  let top = 0
  const bands: number[] = []
  for (let i = 0; i < 64; i++) {
    const v = band(30 * 400 ** (i / 64), 30 * 400 ** ((i + 1) / 64))
    bands.push(v)
    top = Math.max(top, v)
  }
  peak.all = Math.max(top, peak.all * 0.997, 0.12)
  for (let i = 0; i < 64; i++) spec[i] = Math.round(Math.min(1, bands[i] / peak.all) ** 0.9 * 255)
  return { b: out.b, m: out.m, h: out.h, beat, spec }
}

function hall(c: AudioContext) {
  const len = Math.floor(c.sampleRate * 2.4)
  const buf = c.createBuffer(2, len, c.sampleRate)
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch)
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len) ** 3.2
  }
  return buf
}
const chains = new Map<HTMLAudioElement, Chain>()
const lin = (db: number) => 10 ** (db / 20)

function apply() {
  for (const [el, { pre, filters, dry, wet, shift, pDry, pWet, dDry, dWet, sw }] of chains) {
    pre.gain.value = lin(state.on ? state.preamp : 0)
    filters.forEach((f, i) => { f.gain.value = state.on ? state.gains[i] ?? 0 : 0 })
    wet.gain.value = fx.reverb * 0.9
    const st = Math.max(-12, Math.min(12, fx.pitch ?? 0))
    shift.set(st)
    sw[0].set(st !== 0)
    pDry.gain.value = st === 0 ? 1 : 0
    pWet.gain.value = st === 0 ? 0 : 1
    const dr = Math.max(0, Math.min(1, fx.drive ?? 0))
    sw[1].set(dr > 0)
    sw[2].set(fx.reverb > 0)
    dDry.gain.value = 1 - dr
    dWet.gain.value = dr * 0.8
    dry.gain.value = 1 - fx.reverb * 0.35

    el.defaultPlaybackRate = fx.speed
    el.playbackRate = fx.speed
    el.preservesPitch = fx.keepPitch
  }
}

export function attachEq(audio: HTMLAudioElement) {
  if (chains.has(audio)) return
  if (!ctx) {
    ctx = new AudioContext()

    for (const ev of ['pointerdown', 'keydown']) addEventListener(ev, () => { if (ctx?.state === 'suspended') ctx.resume().catch(() => {}) }, { capture: true })
  }
  const src = ctx.createMediaElementSource(audio)
  const pre = ctx.createGain()
  const filters = BANDS.map((f) => {
    const b = ctx!.createBiquadFilter()
    b.type = 'peaking'
    b.frequency.value = f
    b.Q.value = 1.41
    return b
  })
  const limiter = ctx.createDynamicsCompressor()
  limiter.threshold.value = -3
  limiter.knee.value = 0
  limiter.ratio.value = 20
  limiter.attack.value = 0.003
  limiter.release.value = 0.1
  const nodes: AudioNode[] = [src, pre, ...filters]
  nodes.reduce((a, b) => (a.connect(b), b))

  const shift = shifter(ctx)
  const pDry = ctx.createGain(), pWet = ctx.createGain(), pOut = ctx.createGain()
  filters[filters.length - 1].connect(pDry).connect(pOut)
  shift.output.connect(pWet).connect(pOut)
  const shaper = ctx.createWaveShaper(); shaper.curve = driveCurve(18); shaper.oversample = '2x'
  const dDry = ctx.createGain(), dWet = ctx.createGain(), dOut = ctx.createGain()
  pOut.connect(dDry).connect(dOut)
  shaper.connect(dWet).connect(dOut)
  dOut.connect(limiter)

  const dry = ctx.createGain()
  const wet = ctx.createGain()
  const conv = ctx.createConvolver()
  conv.buffer = ir ??= hall(ctx)
  if (!tap) { tap = ctx.createAnalyser(); tap.fftSize = 2048; tap.smoothingTimeConstant = 0.35 }
  limiter.connect(tap)
  limiter.connect(dry).connect(ctx.destination)
  conv.connect(wet).connect(ctx.destination)

  const sw = [
    [filters[filters.length - 1], shift.input], [pOut, shaper], [limiter, conv],
  ].map(([a, b]) => { const o = { on: false, set: (on: boolean) => { if (on === o.on) return; o.on = on; if (on) a.connect(b); else a.disconnect(b) } }; return o })
  chains.set(audio, { pre, filters, dry, wet, shift, pDry, pWet, dDry, dWet, sw })
  apply()
}

export function setEq(s: EqState) {
  state = s
  apply()
}

export function setFx(s: FxState) {
  fx = s
  apply()
}

export const eqState = () => ctx?.state ?? 'none'
export function resumeEq() {
  if (ctx?.state === 'suspended') ctx.resume().catch(() => {})
}
