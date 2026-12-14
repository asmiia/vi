export type ProviderId = 'youtube' | 'soundcloud' | 'spotify' | 'apple' | 'local' | (string & {})

export interface Track {
  id: string
  provider: ProviderId
  title: string
  artist: string
  album?: string
  art?: string
  durationMs: number
  uri: string
  added?: number
  clip?: boolean
  explicit?: boolean
  via?: Track
}

export interface PlayerState { playing: boolean; positionMs: number; durationMs: number }

export interface Section { title: string; provider: ProviderId; tracks: Track[] }

export interface RemotePlaylist { id: string; name: string; count: number; editable: boolean; art?: string }

export interface Library {
  playlists(): Promise<RemotePlaylist[]>
  playlistTracks(id: string): Promise<Track[]>
  liked(): Promise<Track[]>
  setLiked(t: Track, on: boolean): Promise<void>
  setInPlaylist(id: string, t: Track, on: boolean): Promise<void>
  following(): Promise<string[]>

  albums?(): Promise<{ title: string; artist: string; art?: string }[]>
}

export interface Card { id: string; title: string; sub: string; art?: string }

export interface SearchExtra { artists: Card[]; albums: Card[]; playlists: Card[]; videos: Track[]; profiles: Card[] }

export interface ArtistPage { name: string; image?: string; songs: Track[]; albums: Card[]; singles: Card[]; videos: Track[]; live: Track[]; appears: Card[]; related: Card[]; source?: string; bio?: string; followers?: number }

export interface Provider {
  id: ProviderId
  name: string
  connected(): boolean

  setVolume?(v: number): void

  prefetch?(t: Track, urgent?: boolean): void

  keep?(t: Track): Promise<void>

  xfade?(sec: number): void

  init?(): Promise<void>
  connect(): Promise<void>

  addFiles?(): Promise<void>

  removeFile?(id: string): void
  disconnect(): Promise<void>
  search(q: string): Promise<Track[]>

  home(): Promise<Section[]>

  play(t: Track, ok?: () => boolean): Promise<void>
  pause(): Promise<void>
  resume(): Promise<void>
  seek(ms: number): Promise<void>
  onState(cb: (s: PlayerState) => void): void

  library?: Library

  ghost?(t: Track | null): Promise<void>

  ghostSync?(o: { paused?: boolean; seek?: number }): Promise<void>
  videoEl?: HTMLVideoElement
  setVideo?(on: boolean): Promise<void>
}
