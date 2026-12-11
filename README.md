<p align="center"><img src="app-icon.png" width="96" alt="Vi" /></p>

<h1 align="center">Vi</h1>

<p align="center">One player for YouTube, YouTube Music, SoundCloud, Spotify, Apple Music and your own files.<br/>A Spotify-style desktop app built with Tauri, React and Rust.</p>

> **Work in progress.** Vi is early and changes every day. Things are rough, some features only half work, and it has only been run on Windows 11 so far. Expect bugs, and expect things to move around.

![Home](docs/screenshots/home.png)

## What it does

**Sources**
- Search and play from **YouTube / YouTube Music** and **SoundCloud** with no account. Sign in to YouTube (Plugins) for better results.
- Connect **Spotify** (playback and your library) or **Apple Music** if you have them.
- **Local files**: add single songs or whole folders. Tags and cover art are read from the files, and the library is remembered between launches.
- **Import playlists** by pasting a Spotify, Apple Music, YouTube or SoundCloud link. Vi matches the songs to a source you pick.
- **Plugins** can add new sources and change the look. See [docs/PLUGINS.md](docs/PLUGINS.md).

**Library and browsing**
- Home with quick tiles, "Jump back in", "Because you played…" shelves, your top artists and new releases from artists you play.
- Search with type chips: songs, artists, albums, playlists, videos and profiles, plus a top result.
- Artist pages (popular songs, discography, music videos, live, related artists, bio), album pages and a "Credits" card.
- Liked songs, your own playlists, saved albums, followed artists and listening history.
- Queue, "play next", shuffle, repeat, and right-click menus everywhere.
- Search results from different sources sit in one list, each with a small source icon, and duplicates are merged.

**Playback**
- Real **crossfade** (songs overlap), preload of the next song, autoplay of similar songs, and a **wavy seek bar**.
- **Mini player** and fullscreen mode. Windows media keys and the system media overlay work.
- Optional **music video** view: the official video plays in sync with the song's own audio.
- **Discord Rich Presence**.

**Lyrics**
- Synced lyrics from LRCLIB with karaoke-style word highlighting, background-vocal and interlude handling.
- Per-song timing offset, adjustable size, and **translation** into a language you choose.
- Lyrics preview in the side panel and a full-screen lyrics view.

**Full-screen now playing**
- A WebGL **visualizer** with 12 shaders (Cover, Flow, Milk, Plasma, Tunnel, Kaleido, Aurora, Rings, Blobs, Stars, Spectrum, Waves) that reacts to bass, mids, highs and the beat. Colours come from the cover.
- If a song has no lyrics, the cover moves to the middle of the screen. Controls fade away when idle.

**Sound**
- **Equalizer** with presets, **pitch and speed** (with or without keeping pitch), **distortion**, **reverb**, and an option to play Spotify songs from their YouTube copy so the effects work on them.
- **Audio editor**: pick a section of a local file and export it as a WAV clip.

**Downloads**
- Download YouTube and SoundCloud songs with tags and cover art, to a folder you choose.

**DJ mode**
- Picks songs from your taste and talks between them. Voices: system voice, **Piper**, **Kokoro** (both run locally), or an API voice such as ElevenLabs. Optional AI-written lines through an OpenAI-compatible or Anthropic API, plus a "clarity" slider.

**Look and feel**
- Dark and light themes, accent colour from the cover, background cover blur, frosted glass, animated mesh background, compact lists, reduce motion, interface zoom and any installed font.
- A **custom CSS** editor with live preview and quick presets.

**Your data**
- Settings, history and library live on your machine. The Settings page has cache controls and a reset.
- The installed app and `npm run tauri dev` keep separate data, so settings do not carry from one to the other.
- Once per launch Vi asks GitHub whether a newer release exists and tells you if so. It never installs anything by itself.

## Screenshots

| Lyrics | Full screen |
| --- | --- |
| ![Lyrics](docs/screenshots/lyrics.png) | ![Full screen](docs/screenshots/fullscreen.png) |

| Search | Settings |
| --- | --- |
| ![Search](docs/screenshots/search.png) | ![Settings](docs/screenshots/settings.png) |

## Known problems

- Spotify songs play through Spotify's own player, so the visualizer cannot analyse them (it gets a gentle pulse instead). Turning on "Effects on Spotify songs" in Settings gives the visualizer and effects real audio.
- YouTube sometimes asks anonymous clients to "sign in to confirm you're not a bot". Vi tries your browser's login first and then asks you to sign in under Plugins → YouTube.
- SoundCloud streaming-only songs that stall while playing are downloaded whole and played from disk instead. This takes a few seconds.
- The Windows installer is not code-signed, so SmartScreen warns on first run (More info → Run anyway).
- Windows only for now. CI also tries macOS and Linux builds, but nobody has run Vi there.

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

Personal project, built in the open. No license has been chosen yet, so all rights are reserved for now. CI (`.github/workflows/ci.yml`) builds the frontend and runs the Rust tests on every push.
