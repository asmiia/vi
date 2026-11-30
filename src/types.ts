export type ProviderId = 'youtube' | 'soundcloud' | 'spotify' | 'apple' | 'local' | (string & {}) // plugins add their own ids

export interface Track {
  id: string
  provider: ProviderId
  title: string
  artist: string
  album?: string
  art?: string
  durationMs: number
  uri: string // provider-specific handle
  added?: number // when it was added to Liked Songs / a playlist (ms)
  via?: Track // the copy that actually plays (Spotify song with effects: its YouTube copy). Never saved.
}

export interface PlayerState { playing: boolean; positionMs: number; durationMs: number }

/** A titled row on the Home page. */
export interface Section { title: string; provider: ProviderId; tracks: Track[] }

/** A playlist that lives on a service (Spotify). */
export interface RemotePlaylist { id: string; name: string; count: number; editable: boolean; art?: string }
/** Optional: the user's own library on a service (playlists, liked songs, followed artists), and writing back to it. */
export interface Library {
  playlists(): Promise<RemotePlaylist[]>
  playlistTracks(id: string): Promise<Track[]>
  liked(): Promise<Track[]>
  setLiked(t: Track, on: boolean): Promise<void>
  setInPlaylist(id: string, t: Track, on: boolean): Promise<void>
  following(): Promise<string[]>
  /** Albums saved in the account. */
  albums?(): Promise<{ title: string; artist: string; art?: string }[]>
}

/** A tile on an artist page (an album, a single or a related artist). */
export interface Card { id: string; title: string; sub: string; art?: string }
/** Everything a search finds besides plain songs. */
export interface SearchExtra { artists: Card[]; albums: Card[]; playlists: Card[]; videos: Track[]; profiles: Card[] }

/** An artist page from YouTube Music: songs (most popular first), albums, singles, music videos and related artists. */
export interface ArtistPage { name: string; image?: string; songs: Track[]; albums: Card[]; singles: Card[]; videos: Track[]; live: Track[]; appears: Card[]; related: Card[]; source?: string; bio?: string; followers?: number }

export interface Provider {
  id: ProviderId
  name: string
  connected(): boolean
  /** Optional: output volume, 0-1. */
  setVolume?(v: number): void
  /** Optional: warm up the next track so it starts instantly. */
  prefetch?(t: Track, urgent?: boolean): void
  /** Optional: get a song completely ready (stream looked up and, if it is a plain file, saved on disk). */
  keep?(t: Track): Promise<void>
  /** Optional: the next play() overlaps the end of the current song for this many seconds (crossfade). */
  xfade?(sec: number): void
  /** Optional silent startup check (e.g. "is yt-dlp installed?"). */
  init?(): Promise<void>
  connect(): Promise<void>
  /** local files: pick single songs to add to what is already there */
  addFiles?(): Promise<void>
  /** local files: forget one song (the file itself stays on disk) */
  removeFile?(id: string): void
  disconnect(): Promise<void>
  search(q: string): Promise<Track[]>
  /** Personal rows for the Home page (recently played, top tracks...). Empty if unavailable. */
  home(): Promise<Section[]>
  /** `ok()` turns false when a newer play() started: a provider that is still loading must then NOT start making sound. */
  play(t: Track, ok?: () => boolean): Promise<void>
  pause(): Promise<void>
  resume(): Promise<void>
  seek(ms: number): Promise<void>
  onState(cb: (s: PlayerState) => void): void
  /** Optional: the element that shows the music video, and a switch for it (YouTube). */
  library?: Library
  /** Optional: play a song silently (it still counts as a listen on the service), or stop doing so with null. */
  ghost?(t: Track | null): Promise<void>
  /** Optional: keep the silent play in step with the audible one. */
  ghostSync?(o: { paused?: boolean; seek?: number }): Promise<void>
  videoEl?: HTMLVideoElement
  setVideo?(on: boolean): Promise<void>
}
