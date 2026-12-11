<h1 align="center">Vi</h1>

<p align="center"><b>Every music source in one player.</b><br/>YouTube Music, SoundCloud, Spotify, Apple Music and your own files, in a single Spotify-style desktop app.</p>

<p align="center">
  <a href="https://github.com/asmiia/vi/releases/latest"><img src="https://img.shields.io/github/v/release/asmiia/vi?include_prereleases&label=download" alt="Latest release" /></a>
  <img src="https://img.shields.io/badge/platform-Windows-0078d4" alt="Windows" />
  <img src="https://img.shields.io/badge/status-work%20in%20progress-orange" alt="Work in progress" />
  <img src="https://img.shields.io/badge/license-MIT-green" alt="MIT license" />
</p>

![Home](docs/screenshots/home.png)

Vi is early and changes every day, so expect rough edges. It has no telemetry, and your settings, history and library stay on your computer.

## Download

Grab the installer from the [latest release](https://github.com/asmiia/vi/releases/latest) and run it. Windows 10 and 11 only for now.

The installer is not code-signed, so Windows SmartScreen may warn on first run: click **More info**, then **Run anyway**.

## What you get

### Music from everywhere
- Search and stream **YouTube Music** and **SoundCloud** with no account.
- Connect **Spotify** (playback and your library) or **Apple Music**.
- Add **local files** and folders. Tags and cover art are read from the files and the library is remembered.
- **Import playlists** by pasting a Spotify, Apple Music, YouTube or SoundCloud link.
- **Download** songs with tags and cover art.

### A real library
- Home shelves, top artists, new releases and "because you played" picks.
- Artist pages, album pages, liked songs, playlists, followed artists and a queue.
- Your own **profile** page with stats, top artists and recently played.

### Lyrics
- Synced lyrics with word-by-word highlighting, instrumental breaks and background vocals.
- Per-song timing offset, adjustable size and translation.

### Sound
- Crossfade, next-song preloading and autoplay of similar songs.
- Equalizer with presets, pitch and speed, reverb and distortion.
- Clip editor that exports a section of a local file as WAV.
- Official **music video** playback, synced to the song.

### Full-screen visualizer
- Twelve WebGL shaders that react to bass, mids, highs and the beat, coloured from the cover.

![Full screen](docs/screenshots/fullscreen.png)

### DJ mode
- Picks songs from your taste and talks between them, with system, local (Piper, Kokoro) or API voices, and optional AI-written lines.

### Make it yours
- Dark and light themes, accent colour from the cover, frosted glass, any installed font and a live **custom CSS** editor.
- **Plugins** add new sources and themes. See [docs/PLUGINS.md](docs/PLUGINS.md).
- Discord Rich Presence, Windows media keys and a mini player.

## Build from source

You need [Node.js](https://nodejs.org) 18+, [Rust](https://rustup.rs) and the [Tauri prerequisites](https://tauri.app/start/prerequisites/).

```powershell
git clone https://github.com/asmiia/vi.git
cd vi
npm install
npm run tauri dev     # run it
npm run tauri build   # build the installer (src-tauri/target/release/bundle)
```

Spotify and Apple Music are optional. Copy `.env.example` to `.env` and add your own keys.

## How it's built

Vi uses [Tauri](https://tauri.app) v2: a Rust backend for audio, media lookups, downloads and a small local proxy, and a React + TypeScript interface in the system WebView.

<details>
<summary>Project layout</summary>

```
src/                  React + TypeScript interface
  App.tsx             app shell, pages and navigation
  providers/          one file per source (web, spotify, apple, local)
  LyricsPage.tsx      lyrics page and sync tools
  LyricLines.tsx      word-by-word lyric renderer
  NowFull.tsx         full-screen player and visualizer
  eq.ts               equalizer, pitch, speed, reverb
  visualizer.ts       WebGL shaders
  dj.ts               DJ mode
  plugins.ts          plugin loader and sandbox
src-tauri/src/
  media.rs            YouTube Music and SoundCloud lookups, stream resolving
  proxy.rs            local audio proxy and cache server
  audiocache.rs       on-disk song cache
  local.rs            local files, tags and playback
  dl.rs               downloads and streaming-playlist stitching
  spotify.rs          Spotify login and playback
  discord.rs          Rich Presence
  tts.rs              offline DJ voices
docs/                 plugin guide and screenshots
plugins-example/      sample plugins
```

</details>

## License

[MIT](LICENSE)
