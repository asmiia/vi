import { defaultEq, defaultFx, type EqState, type FxState } from './eq'

export interface Settings {
  eq: EqState
  fx: FxState // speed / pitch / reverb (YouTube, SoundCloud, and Spotify songs played through their YouTube copy)
  spotifyFx: boolean // play Spotify songs from their YouTube copy so effects work (Spotify still counts the play)
  // appearance
  theme: 'auto' | 'light' | 'dark'
  dynamic: boolean // tint the UI from the playing cover
  accent: string // '' = follow the cover, otherwise a fixed #rrggbb colour
  bg: number // 0-100: how strongly the blurred cover shows behind the UI
  scale: number // UI size in percent (webview zoom on desktop)
  compact: boolean // denser lists
  reduceMotion: boolean
  themeFont: string // key of FONTS in theme.ts
  themeFontCustom: string // a font installed on this computer
  themeOpacity: number // 20-100: how solid the panels are
  themeBlur: number // 0 = the theme's own, otherwise px of frosted glass
  themeMesh: boolean // animated mesh gradient behind the app
  customCss: string // your own CSS, applied last
  rail: boolean // sidebar collapsed to an icon rail
  rightW: number // now-playing panel width in px, drag its left edge to change
  leftW: number // library width in px (0 = automatic), drag its right edge to change
  // playback
  volume: number // 0-1
  crossfade: number // seconds of fade out at the end / fade in at the start of each song (0 = off)
  autoplay: boolean // play the next song when one ends
  prefetch: boolean // resolve the next stream ahead of time
  dj: boolean // a DJ picks the next songs from your taste and talks between them
  djVoice: string // system voice name ('' = default)
  djKokoro: string // Kokoro voice id
  djClarity: number // 0-10 dB: treble lift for the offline voices (they sound a little dull)
  djTtsService: 'openai' | 'elevenlabs' // which speech API the API voice uses
  djElevenKey: string
  djEngine: 'system' | 'natural' | 'kokoro' | 'api' // system voices, the downloadable natural (Piper) ones, or a text-to-speech API
  djTtsModel: string // speech API model ('' = the service's default)
  djTtsVoice: string // speech API voice ('' = the service's default)
  djNatural: string // natural voice id
  djEvery: 1 | 2 | 3 // talks every N songs
  djAi: boolean // optional: lines written by a chat model API instead of fixed templates
  djAiPreset: string // groq | openrouter | openai | ollama | anthropic | custom
  djAiKey: string
  djAiModel: string // '' = the preset's model
  djAiUrl: string // custom OpenAI-compatible address
  // downloads
  downloadDir: string // '' = the Music folder / Vi
  // music videos
  video: boolean // show the official music video instead of the cover (YouTube)
  videoHeight: 360 | 720 | 1080 // max picture height
  // lyrics
  lyrics: boolean // lyrics preview in the now-playing panel
  lyricsSize: 'small' | 'medium' | 'large'
  lyricsLang: string // translate lyrics into this language (code like en, es, fr)
  // integrations
  discord: boolean // show what you listen to as Discord Rich Presence
  discordId: string // Discord application (client) ID
  // sources
  spotifyId: string
  appleToken: string
  ytdlpPath: string // optional full path to yt-dlp; empty = use the auto-installed one
  profileName: string
  profileImg: string // data URL of your picture ('' = your initial)
  ytCookies: '' | 'firefox' | 'edge' | 'chrome' | 'brave' // browser whose YouTube cookies yt-dlp may use (fixes the "not a bot" check)
}

const KEY = 'vinyl.settings'
export const defaults: Settings = {
  eq: defaultEq, fx: defaultFx, spotifyFx: false, theme: 'auto', dynamic: true, accent: '', bg: 55, scale: 100, compact: false, reduceMotion: false, themeFont: 'system', themeFontCustom: '', themeOpacity: 100, themeBlur: 0, themeMesh: false, customCss: '', rail: false, rightW: 340, leftW: 0,
  volume: 0.8, crossfade: 0, autoplay: true, prefetch: true, dj: false, djVoice: '', djEngine: 'system', djKokoro: 'heart', djClarity: 5, djTtsService: 'openai', djElevenKey: '', djTtsModel: '', djTtsVoice: '', djNatural: 'lessac', djEvery: 2, djAi: false, djAiPreset: 'groq', djAiKey: '', djAiModel: '', djAiUrl: '', downloadDir: '', video: true, videoHeight: 720, lyrics: true, lyricsSize: 'medium', lyricsLang: 'en',
  discord: true, discordId: '1568817512252965044', spotifyId: '', appleToken: '', ytdlpPath: '', ytCookies: '', profileName: 'You', profileImg: '',
}

export function loadSettings(): Settings {
  try { return { ...defaults, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') } } catch { return defaults }
}

// Sliders fire a lot of changes: write at most once per 250 ms (and on the way out).
let timer: ReturnType<typeof setTimeout> | undefined
let pending: Settings | undefined
const flush = () => {
  if (!pending) return
  try { localStorage.setItem(KEY, JSON.stringify(pending)) } catch { /* storage blocked: settings just won't persist */ }
  pending = undefined
}
export function saveSettings(s: Settings) {
  pending = s
  clearTimeout(timer)
  timer = setTimeout(flush, 250)
}
addEventListener('beforeunload', flush)

// Credentials: the Settings page wins, .env is the fallback.
export const spotifyClientId = () => loadSettings().spotifyId.trim() || (import.meta.env.VITE_SPOTIFY_CLIENT_ID as string) || ''
export const ytdlpPath = () => loadSettings().ytdlpPath.trim()
export const ytCookies = () => loadSettings().ytCookies
export const appleDevToken = () => loadSettings().appleToken.trim() || (import.meta.env.VITE_APPLE_DEV_TOKEN as string) || ''
