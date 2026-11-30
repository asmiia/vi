<p align="center"><img src="app-icon.png" width="96" alt="Vi" /></p>

<h1 align="center">Vi</h1>

<p align="center">One player for YouTube, YouTube Music, SoundCloud, Spotify, Apple Music and your own files.<br/>A Spotify-style desktop app built with Tauri, React and Rust.</p>

> **Work in progress.** Vi is early and changes every day. Things are rough, some features only half work, and it has only been run on Windows 11 so far. Expect bugs, and expect things to move around.

![Home](docs/screenshots/home.png)

## What it does

- **Every source in one library.** Search and play from YouTube / YouTube Music and SoundCloud with no account, and connect Spotify or Apple Music if you have them. Add local files or whole folders.
- **Spotify-style UI.** Home with quick tiles and shelves, artist pages, albums, playlists, liked songs, a queue, a now-playing panel and a mini player. Dark and light themes.
- **Synced lyrics** (from LRCLIB) with karaoke highlighting, a per-song timing offset and optional translation.
- **Full-screen now playing** with a WebGL visualizer that reacts to the music (cover-based, flow, milk, tunnel and more), plus idle-fading controls.
- **Sound tools.** Equalizer, pitch shift, distortion, reverb, crossfade, and a small audio editor that exports a WAV clip.
- **Downloads** for YouTube and SoundCloud songs, with tags and cover art.
- **DJ mode.** Picks songs from your taste and talks between them (system voice, Piper, Kokoro, or an API voice of your choice).
- **Themes and plugins.** Change fonts, blur, colours and add your own CSS. See [docs/PLUGINS.md](docs/PLUGINS.md).

## Screenshots

| Lyrics | Full screen |
| --- | --- |
| ![Lyrics](docs/screenshots/lyrics.png) | ![Full screen](docs/screenshots/fullscreen.png) |

| Search | Settings |
| --- | --- |
| ![Search](docs/screenshots/search.png) | ![Settings](docs/screenshots/settings.png) |

## Known problems

- Spotify songs play through Spotify's own player, so the visualizer cannot analyse them (it gets a gentle pulse instead).
- YouTube sometimes asks anonymous clients to "sign in to confirm you're not a bot". Sign in under Plugins → YouTube if lookups get slow or fail.
- Some SoundCloud tracks (streaming-only ones) can get stuck loading.
- Local files are not remembered between launches yet.
- Windows only for now. macOS and Linux are untested.

## Run it

You need [Node.js](https://nodejs.org), [Rust](https://rustup.rs) and the [Tauri prerequisites](https://tauri.app/start/prerequisites/).

```powershell
npm install
npm run tauri dev
```

Spotify and Apple Music are optional. Copy `.env.example` to `.env` and fill in your own keys.

## Stack

Tauri v2 · React + TypeScript + Vite · Rust (audio, media lookups, downloads, proxy) · Web Audio and WebGL

## Status

Personal project, built in the open. No license has been chosen yet, so all rights are reserved for now.
