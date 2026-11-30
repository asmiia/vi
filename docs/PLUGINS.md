# Vi plugins

A plugin is a folder in the plugins directory (Settings → Plugins → *Open plugins folder*):

```
plugins/my-plugin/
  manifest.json   { "name": "...", "version": "1.0.0", "author": "...", "description": "..." }
  index.js        runs once at startup with a global `Vinyl`
  style.css       optional, injected into the app
```
Toggle plugins on the Plugins page and restart. Plugins run in a sandbox with only the permissions they list (see the end of this page).
Copy `plugins-example/*` to try two examples.

## `Vinyl` API (version 1)

| | |
|---|---|
| `Vinyl.registerPlugin({ id, name, color?, search(q), resolve(track), home?() })` | New music plugin (a place songs come from). `search` returns `Track[]` (`id, title, artist, album?, art?, durationMs, uri`), `resolve` returns a direct audio URL. Vinyl handles playback, seek, volume and state. |
| `Vinyl.registerProvider(provider)` | Full control: implement the `Provider` interface from `src/types.ts` (for DRM/SDK sources). |
| `Vinyl.fetch(url, {method, headers, body})` | HTTP(S) with no CORS limits. Returns `{ ok, status, text(), json() }`. |
| `Vinyl.addStyle(css)` | Inject CSS (same as `style.css`). Theme with the app's CSS variables (`--tint`, `--ink`, `--accent`...). |
| `Vinyl.on('track', t => ...)` / `Vinyl.on('state', ({playing}) => ...)` | Listen to playback. |
| `Vinyl.storage.get(k)` / `.set(k, v)` | Per-plugin saved data. |

Source ids are 2-32 chars of `a-z 0-9 _ -`. Errors in a plugin are shown in Settings and never stop Vi from starting.
Plugin sources are played through a plain audio element: no equalizer on them.

## Options (configurable plugins)

Declare options in `manifest.json`; they get a **Configure** panel on the Plugins page and apply live:

```json
{ "name": "My plugin", "settings": [
  { "key": "color", "label": "Glow color", "type": "color",  "default": "#ff3ea5" },
  { "key": "glow",  "label": "Glow size",  "type": "number", "default": 24, "min": 0, "max": 80 },
  { "key": "mode",  "label": "Mode",       "type": "select", "default": "a", "options": ["a", "b"] },
  { "key": "on",    "label": "Enabled",    "type": "toggle", "default": true },
  { "key": "name",  "label": "Name",       "type": "text",   "default": "" }
] }
```

- JS: `Vinyl.settings.get('glow')`, `Vinyl.settings.onChange((key, value) => ...)`.
- CSS: every option is a variable `--pl-<plugin folder name>-<key>` (toggles are `1`/`0`), e.g. `text-shadow: 0 0 calc(var(--pl-my-plugin-glow) * 1px) var(--pl-my-plugin-color)`.

## Sandbox and permissions

Plugins run in a sandbox: an isolated frame with no access to Vi's page, your saved data (Spotify login, playlists) or Vi's backend, and no network of its own. Everything goes through the `Vinyl` API, and Vi checks each call against `permissions` in `manifest.json`:

| Permission | Allows |
|---|---|
| `source` | `Vinyl.registerPlugin(...)` (add a music source) |
| `network:<host>` | `Vinyl.fetch` to that host and its subdomains (never to private/local addresses) |
| `audio:any` | the audio link a source returns may be on any website (otherwise it must be on a `network:` host) |
| `style` | `Vinyl.addStyle` and `style.css` (no `@import`, `@font-face` or remote `url()`) |
| `events` | `Vinyl.on('track' / 'state', ...)` |

`Vinyl.storage` and `Vinyl.settings` need no permission (storage is capped at 64 kB per plugin). A plugin without `permissions` can do nothing.

`"trusted": true` in `manifest.json` runs a plugin **without** the sandbox, with full access (needed for `Vinyl.registerProvider`, custom players). Vi shows it in red and keeps it switched off until you enable it.

Notes: in the sandbox `Vinyl.storage.get` and `Vinyl.settings.get` read values captured when the plugin starts. A plugin that never stops running (an endless loop) can still slow Vi down.
