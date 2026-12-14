import { defaultEq, defaultFx, type EqState, type FxState } from './eq'

export interface Settings {
  eq: EqState
  fx: FxState
  spotifyFx: boolean

  theme: 'auto' | 'light' | 'dark'
  accent: string
  bg: number
  scale: number
  compact: boolean
  reduceMotion: boolean
  themeFont: string
  themeFontCustom: string
  themeOpacity: number
  themeBlur: number
  themeMesh: boolean
  panelTint: boolean
  customCss: string
  rail: boolean
  rightW: number
  leftW: number

  volume: number
  preferSource: string
  gapless: boolean
  crossfade: number
  autoplay: boolean
  prefetch: boolean
  dj: boolean
  djVoice: string
  djKokoro: string
  djClarity: number
  djTtsService: 'openai' | 'elevenlabs'
  djElevenKey: string
  djEngine: 'system' | 'natural' | 'kokoro' | 'api'
  djTtsModel: string
  djTtsVoice: string
  djNatural: string
  djEvery: 1 | 2 | 3
  djAi: boolean
  djAiPreset: string
  djAiKey: string
  djAiModel: string
  djAiUrl: string

  downloadDir: string

  video: boolean
  videoHeight: 360 | 720 | 1080

  lyrics: boolean
  lyricsSize: 'small' | 'medium' | 'large'
  lyricsLang: string

  discord: boolean
  discordId: string
  lastfmKey: string
  lastfmSecret: string
  lastfmSession: string
  lastfmUser: string
  rgb: boolean
  rgbMode: 'album' | 'pulse' | 'static'
  rgbColor: string
  rgbWled: string
  rgbOpenrgb: string

  spotifyId: string
  appleToken: string
  ytdlpPath: string
  profileName: string
  profileImg: string
  profileBanner: string
  ytCookies: '' | 'firefox' | 'edge' | 'chrome' | 'brave'
}

const KEY = 'vinyl.settings'
export const defaults: Settings = {
  eq: defaultEq, fx: defaultFx, spotifyFx: false, theme: 'auto', accent: '', bg: 55, scale: 100, compact: false, reduceMotion: false, themeFont: 'system', themeFontCustom: '', themeOpacity: 100, themeBlur: 0, themeMesh: false, panelTint: true, customCss: '', rail: false, rightW: 340, leftW: 0,
  volume: 0.8, crossfade: 0, gapless: true, preferSource: '', autoplay: true, prefetch: true, dj: false, djVoice: '', djEngine: 'system', djKokoro: 'heart', djClarity: 5, djTtsService: 'openai', djElevenKey: '', djTtsModel: '', djTtsVoice: '', djNatural: 'lessac', djEvery: 2, djAi: false, djAiPreset: 'groq', djAiKey: '', djAiModel: '', djAiUrl: '', downloadDir: '', video: true, videoHeight: 720, lyrics: true, lyricsSize: 'medium', lyricsLang: 'en',
  discord: true, discordId: '1568817512252965044',  lastfmKey: '', lastfmSecret: '', lastfmSession: '', lastfmUser: '', rgb: false, rgbMode: 'album', rgbColor: '#ff3366', rgbWled: '', rgbOpenrgb: '', spotifyId: '', appleToken: '', ytdlpPath: '', ytCookies: '', profileName: 'You', profileImg: '', profileBanner: '',
}

export function loadSettings(): Settings {
  try { return { ...defaults, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') } } catch { return defaults }
}

let timer: ReturnType<typeof setTimeout> | undefined
let pending: Settings | undefined
const flush = () => {
  if (!pending) return
  try { localStorage.setItem(KEY, JSON.stringify(pending)) } catch { }
  pending = undefined
}
export function saveSettings(s: Settings) {
  pending = s
  clearTimeout(timer)
  timer = setTimeout(flush, 250)
}
addEventListener('beforeunload', flush)

export const spotifyClientId = () => loadSettings().spotifyId.trim() || (import.meta.env.VITE_SPOTIFY_CLIENT_ID as string) || ''
export const ytdlpPath = () => loadSettings().ytdlpPath.trim()
export const ytCookies = () => loadSettings().ytCookies
export const appleDevToken = () => loadSettings().appleToken.trim() || (import.meta.env.VITE_APPLE_DEV_TOKEN as string) || ''
