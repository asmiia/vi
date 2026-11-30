import type { Track } from './types'
import { mainArtist, trackKey } from './store'
import { rust } from './native'
import type { Settings } from './settings'

/** Vi's DJ: picks the next song from what you listen to, and says a short line before it. Everything runs on this computer. */
export interface DjCtx { history: Track[]; top: string[]; followed: string[]; cur: Track | null; hour: number; count: number; note?: 'switch' }

const pick = <T,>(a: T[]) => a[Math.floor(Math.random() * a.length)]

/** Next song: from the radio of the song that just played, scored by your taste, with a little chance so it never repeats itself. */
export function choose(cands: Track[], c: DjCtx): Track | undefined {
  const played = new Set(c.history.slice(0, 30).map(trackKey))
  const now = c.cur ? mainArtist(c.cur.artist).toLowerCase() : ''
  const scored = cands
    .filter((t) => !played.has(trackKey(t)) && (!c.cur || trackKey(t) !== trackKey(c.cur)))
    .map((t) => {
      const a = mainArtist(t.artist).toLowerCase()
      let s = Math.random() * 1.5 // surprise
      if (c.top.some((x) => x.toLowerCase() === a)) s += 2
      if (c.followed.some((x) => x.toLowerCase() === a)) s += 1.5
      if (a === now) s -= 1.2 // not the same artist again and again
      if (t.art) s += 0.3
      return { t, s }
    })
    .sort((x, y) => y.s - x.s)
  return pick(scored.slice(0, 3))?.t // one of the best three, so it is not the same song every time
}

/** One short spoken line about the song that comes next, built only from facts Vi knows (never invented). */
export function intro(next: Track, c: DjCtx): string {
  const a = mainArtist(next.artist)
  const heardArtist = c.history.filter((h) => mainArtist(h.artist).toLowerCase() === a.toLowerCase()).length
  const isTop = c.top.slice(0, 5).some((x) => x.toLowerCase() === a.toLowerCase())
  const follows = c.followed.some((x) => x.toLowerCase() === a.toLowerCase())
  const part = c.hour < 5 ? 'late night' : c.hour < 12 ? 'morning' : c.hour < 18 ? 'afternoon' : 'evening'
  const opener = c.note === 'switch' ? pick(["Alright, let's switch it up.", 'Time for a change of pace.', "Let's try a different vibe.", 'New vibe coming up.']) : c.count === 0 ? pick([`Good ${part === 'late night' ? 'night' : part}. Let's keep it going.`, `Alright, here's your ${part} mix.`, `Let's get into it.`]) : ''
  const body = isTop
    ? pick([`${a} has been on repeat for you lately, so here's ${next.title}.`, `You keep coming back to ${a}. This is ${next.title}.`, `More ${a}, since you can't get enough: ${next.title}.`])
    : follows
      ? pick([`Something from ${a}, one of the artists you follow: ${next.title}.`, `${a}, from your follows. This is ${next.title}.`])
      : heardArtist === 0
        ? pick([`Here's something fresh from ${a}, ${next.title}. It fits what you've been playing.`, `You haven't heard much of ${a} yet. Try ${next.title}.`, `New to you: ${next.title} by ${a}.`])
        : pick([`Next, ${next.title} by ${a}.`, `Staying with the mood: ${next.title}, ${a}.`, `${a} again, with ${next.title}.`])
  return `${opener} ${body}`.trim()
}

let current: SpeechSynthesisUtterance | null = null
let natural: HTMLAudioElement | null = null
let seq = 0 // every new line (or stop) bumps this: a slower, older line then stays silent instead of playing on top of the new one
export const voices = (): SpeechSynthesisVoice[] => (typeof speechSynthesis === 'undefined' ? [] : speechSynthesis.getVoices())
type VoiceCfg = Pick<Settings, 'djClarity' | 'djVoice' | 'djEngine' | 'djNatural' | 'djKokoro' | 'djTtsService' | 'djElevenKey' | 'djAiPreset' | 'djAiKey' | 'djAiUrl' | 'djTtsModel' | 'djTtsVoice'>

/** Cuts off whatever is being spoken right now (no bump of `seq`). */
function silence() {
  current = null
  if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel()
  if (natural) { const a = natural; natural = null; a.onended = null; a.onerror = null; a.onpause = null; a.pause() }
}

/** The system voice (whatever the operating system has installed). */
function saySystem(text: string, voice: string, my: number): Promise<void> {
  return new Promise((res) => {
    if (typeof speechSynthesis === 'undefined' || !text || my !== seq) return res()
    const u = new SpeechSynthesisUtterance(text)
    const v = voices().find((x) => x.name === voice)
    if (v) u.voice = v
    u.rate = 1.02
    const done = () => { clearTimeout(t); if (current === u) current = null; res() }
    const t = setTimeout(done, 20000)
    u.onend = done
    u.onerror = done
    current = u
    speechSynthesis.speak(u)
  })
}

/** Plays synthesized speech (WAV from Piper, MP3 from an API). */
let voiceCtx: AudioContext | undefined
async function playBytes(b64: string, mime: string, my: number, clarity = 0): Promise<void> {
  if (my !== seq) return // a newer line took over while this one was being made
  const url = URL.createObjectURL(new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type: mime }))
  const a = new Audio(url)
  if (clarity > 0) {
    // the offline voices lack top end: a presence lift and a high shelf make them clearer
    try {
      voiceCtx ??= new AudioContext()
      void voiceCtx.resume()
      const src = voiceCtx.createMediaElementSource(a)
      const pk = voiceCtx.createBiquadFilter(); pk.type = 'peaking'; pk.frequency.value = 2600; pk.Q.value = 0.9; pk.gain.value = clarity * 0.45
      const hs = voiceCtx.createBiquadFilter(); hs.type = 'highshelf'; hs.frequency.value = 4200; hs.gain.value = clarity
      src.connect(pk).connect(hs).connect(voiceCtx.destination)
    } catch { /* plain playback */ }
  }
  natural = a
  await new Promise<void>((res) => {
    const done = () => { clearTimeout(t); if (natural === a) natural = null; URL.revokeObjectURL(url); res() }
    const t = setTimeout(done, 40000)
    a.onended = done
    a.onerror = done
    a.onpause = () => { if (a.ended || natural !== a) done() }
    a.play().catch(done)
  })
}

/** The speech service chosen in Settings (OpenAI-compatible /audio/speech). */
export const ttsUrl = (v: Pick<Settings, 'djAiPreset' | 'djAiUrl'>) => (v.djAiPreset === 'custom' ? v.djAiUrl : AI_PRESETS[v.djAiPreset]?.url ?? '')
export const ttsDefaults = (preset: string) => (preset === 'groq' ? { model: 'playai-tts', voice: 'Fritz-PlayAI' } : { model: 'tts-1', voice: 'nova' })

/** Speaks a line, one at a time; resolves when it is done. A voice that is missing or fails falls back to the system voice. */
export async function say(text: string, v: VoiceCfg): Promise<void> {
  if (!text) return
  const my = ++seq
  silence() // never two voices at once, however fast this is called
  if (v.djEngine === 'natural') {
    try { return await playBytes(await rust<string>('tts_speak', { voiceId: v.djNatural, text }), 'audio/wav', my, v.djClarity) } catch { /* not installed / engine problem: use the system voice */ }
  } else if (v.djEngine === 'kokoro') {
    try { return await playBytes(await rust<string>('kokoro_speak', { voiceId: v.djKokoro, text }), 'audio/wav', my, v.djClarity) } catch { /* not installed / engine problem: use the system voice */ }
  } else if (v.djEngine === 'api') {
    try {
      const b64 = v.djTtsService === 'elevenlabs'
        ? await rust<string>('dj_speech', { kind: 'elevenlabs', url: '', key: v.djElevenKey, model: v.djTtsModel.trim(), voice: v.djTtsVoice.trim() || 'EXAVITQu4vr4xnSDxMaL', text })
        : await (async () => { const d = ttsDefaults(v.djAiPreset); return rust<string>('dj_speech', { url: ttsUrl(v), key: v.djAiKey, model: v.djTtsModel.trim() || d.model, voice: v.djTtsVoice.trim() || d.voice, text }) })()
      return await playBytes(b64, 'audio/mpeg', my)
    } catch { /* no key / service down: use the system voice */ }
  }
  return saySystem(text, v.djVoice, my)
}
export const stopSay = () => { seq++; silence() }

/** Chat APIs the DJ can ask for its lines (all optional; your own key). */
export const AI_PRESETS: Record<string, { label: string; kind: 'openai' | 'anthropic'; url: string; model: string; note: string }> = {
  groq: { label: 'Groq (free tier)', kind: 'openai', url: 'https://api.groq.com/openai/v1', model: 'llama-3.1-8b-instant', note: 'Free key at console.groq.com' },
  openrouter: { label: 'OpenRouter', kind: 'openai', url: 'https://openrouter.ai/api/v1', model: 'meta-llama/llama-3.1-8b-instruct:free', note: 'Key at openrouter.ai (some models are free)' },
  openai: { label: 'OpenAI', kind: 'openai', url: 'https://api.openai.com/v1', model: 'gpt-4o-mini', note: 'Key at platform.openai.com' },
  anthropic: { label: 'Anthropic (Claude)', kind: 'anthropic', url: 'https://api.anthropic.com', model: 'claude-haiku-5-5', note: 'Key at console.anthropic.com' },
  ollama: { label: 'Ollama on this PC', kind: 'openai', url: 'http://localhost:11434/v1', model: 'llama3.2:1b', note: 'No key needed. Install Ollama and run: ollama pull llama3.2:1b' },
  custom: { label: 'Other (OpenAI-compatible)', kind: 'openai', url: '', model: '', note: 'Any server with /chat/completions, for example LM Studio' },
}
export const aiReady = (s: Settings) => s.djAi && (s.djAiPreset === 'ollama' || s.djAiPreset === 'custom' || !!s.djAiKey.trim()) && (s.djAiPreset !== 'custom' || (!!s.djAiUrl.trim() && !!s.djAiModel.trim()))

const SYSTEM = 'You are a warm, relaxed radio DJ. Write one or two short sentences (at most 30 words) introducing the next song. Use only the facts you are given, invent nothing. No emojis, no hashtags, no quotation marks.'

/** The line for the next song written by the chat API from facts only (song, artist, last song, your top artists, time of day). */
export async function aiIntro(next: Track, c: DjCtx, s: Settings): Promise<string> {
  const p = AI_PRESETS[s.djAiPreset] ?? AI_PRESETS.custom
  const a = mainArtist(next.artist)
  const facts = [
    `Next song: "${next.title}" by ${next.artist}${next.album ? ` (album: ${next.album})` : ''}`,
    c.cur ? `Song that just played: "${c.cur.title}" by ${c.cur.artist}` : '',
    `Listener's most played artists: ${c.top.slice(0, 5).join(', ') || 'unknown'}`,
    c.top.slice(0, 5).some((x) => x.toLowerCase() === a.toLowerCase()) ? `${a} is one of their most played artists.` : c.history.some((h) => mainArtist(h.artist).toLowerCase() === a.toLowerCase()) ? `They have played ${a} before.` : `They have not played ${a} much before.`,
    c.followed.some((x) => x.toLowerCase() === a.toLowerCase()) ? `They follow ${a}.` : '',
    `Time of day: ${c.hour < 5 ? 'late night' : c.hour < 12 ? 'morning' : c.hour < 18 ? 'afternoon' : 'evening'}`,
    c.count === 0 ? 'This is the first song of the session: greet them.' : '',
    c.note === 'switch' ? 'The listener pressed the button to switch to a completely different vibe: say you are switching it up.' : '',
  ].filter(Boolean).join('\n')
  return rust<string>('dj_line', { kind: p.kind, url: s.djAiPreset === 'custom' ? s.djAiUrl : p.url, key: s.djAiKey, model: s.djAiModel.trim() || p.model, system: SYSTEM, user: facts })
}
