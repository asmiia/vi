<h1 align="center">Vi</h1>

<p align="center"><b>Every music source in one player.</b><br/>YouTube Music, SoundCloud, Spotify, Apple Music and your own files, in a single desktop app.</p>

<p align="center">
  <a href="https://github.com/asmiia/vi/releases/latest"><img src="https://img.shields.io/github/v/release/asmiia/vi?style=for-the-badge&label=download&color=7b5cff" alt="Latest release" /></a>
  <a href="https://github.com/asmiia/vi/releases"><img src="https://img.shields.io/github/downloads/asmiia/vi/total?style=for-the-badge&color=ff2d8a" alt="Downloads" /></a>
  <img src="https://img.shields.io/badge/Windows-10%20%7C%2011-0078d4?style=for-the-badge&logo=windows11&logoColor=white" alt="Windows 10 and 11" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-1ed760?style=for-the-badge" alt="MIT license" /></a>
</p>

<p align="center">
  <a href="https://github.com/asmiia/vi/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/asmiia/vi/ci.yml?label=build" alt="Build status" /></a>
  <img src="https://img.shields.io/badge/Tauri-v2-24c8db?logo=tauri&logoColor=white" alt="Tauri v2" />
  <img src="https://img.shields.io/badge/Rust-%2B%20React-f74c00?logo=rust&logoColor=white" alt="Rust and React" />
  <img src="https://img.shields.io/badge/no%20telemetry-%E2%9C%93-lightgrey" alt="No telemetry" />
</p>

<p align="center"><img src="docs/hero.png" alt="Vi home and lyrics pages" /></p>

Vi is early and changes every day, so expect rough edges. It has no telemetry, and your settings, history and library stay on your computer.

## Download

Grab the installer from the [latest release](https://github.com/asmiia/vi/releases/latest) and run it. Windows 10 and 11 only for now.

Vi **updates itself**: it checks for a new release when it starts and installs it in the background, then restarts. You can also press **Check now** in Settings → About.

The installer is not code-signed, so Windows SmartScreen may warn on first run: click **More info**, then **Run anyway**.

## Highlights

- **One library, every source.** YouTube Music, SoundCloud, Spotify, Apple Music and local files side by side.
- **Your year as a story.** A full-screen recap with top songs, artists and hours, plus shareable cards.
- **Synced lyrics, music videos and a WebGL visualizer** that follow the song.
- **Private by default.** No account, no telemetry, everything stays on your computer. A private session hides what you play from Discord.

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
src/
  App.tsx             app shell, routing and playback state
  main.tsx            entry point
  types.ts            shared types
  styles.css          all styling (theme variables at the top)
  pages/              full pages: Library, Lyrics, Profile, Settings,
                      Recap, Discography, MadeForYou, NowFull, Onboarding
  components/         shared UI: player bar, menus, dialogs, icons, EQ panel
  providers/          one file per music source (web, spotify, apple, local)
  lib/                logic without UI: store, settings, eq, lyrics, stats,
                      plugins, dj, visualizer, updater, native bridge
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
.github/workflows/    CI and the release build
```

</details>

## Releases

Pushing a tag like `v0.2.0` builds the Windows installer and publishes a release with the signed update manifest that installed copies read. Bump `version` in `package.json`, `src-tauri/Cargo.toml` and `src-tauri/tauri.conf.json` first.

## License

[MIT](LICENSE)
