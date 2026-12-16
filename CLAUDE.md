# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

An Obsidian community plugin that inserts [7TV](https://7tv.app/) emotes into notes via a `:name:` autocomplete suggester, with optional local caching of emote images under `_7tv-emotes-cache/`. Plugin id `7tv-emotes`, runs on desktop and mobile.

See `AGENTS.md` for Obsidian community-plugin policy rules (manifest constraints, mobile compatibility, security/privacy expectations) and the official Obsidian plugin guidelines at <https://docs.obsidian.md/Plugins/Releasing/Plugin+guidelines> — both apply on top of anything here. Submission is through the Obsidian Community directory (<https://community.obsidian.md>), not a pull request: an automated scanner reviews the manifest, the release assets, the source (with `eslint-plugin-obsidianmd`) and whether `npm run build` reproduces. Read the guidelines page before publishing a release. Rules most load-bearing for this codebase are summarized in [Obsidian plugin guidelines](#obsidian-plugin-guidelines) below.

## Commands

- `npm run dev` — esbuild watch build (inline sourcemaps, no minification). Output: `main.js` in the repo root.
- `npm run build` — production build. Runs `tsc -noEmit -skipLibCheck` first, then `esbuild.config.mjs production` (minified, no sourcemaps).
- `npm version <x.y.z>` — bumps `package.json`, then runs `version-bump.mjs` to sync `manifest.json` (and `versions.json` when `minAppVersion` changes). Drives the release version flow; do not hand-edit those files in tandem. The GitHub release tag must equal the manifest version exactly (no `v` prefix; `.npmrc` already sets that) and attach `main.js`, `manifest.json` and `styles.css` as separate files.
- `npm run update-streamers` — regenerates `streamers.json` (see [Streamer source](#streamer-source)). Takes about six minutes and needs network access.
- `npm run lint` — ESLint 9 with `eslint-plugin-obsidianmd` (`eslint.config.mjs`), the same rules the community directory's scanner runs. Keep it at zero errors. The remaining warnings are deliberate: `setWarning` and `setDynamicTooltip` are deprecated but their replacements need Obsidian 1.13, above `minAppVersion`, and `getSettingDefinitions()` is likewise 1.13+.

No test framework is configured. Verification is manual: copy `main.js` + `manifest.json` + `styles.css` into a vault's `.obsidian/plugins/7tv-emotes/` and reload Obsidian.

## Build pipeline

`esbuild.config.mjs` bundles `index.ts` → `main.js` as CJS targeting ES2018. Externals include `obsidian`, `electron`, `@codemirror/*`, `@lezer/*`, and Node builtins — anything else gets inlined. `tsconfig.json` targets ES6 with `strictNullChecks` and `noImplicitAny` on; `allowJs` is true.

## Architecture

### Entry point and lifecycle

- `main.ts` is a one-line re-export: `export { default } from './index'`. The real plugin class is `SevenTVPlugin` in `index.ts` (~470 lines), which extends Obsidian's `Plugin`.
- `index.ts` owns: settings load/save, emote map refresh, the on-demand cache directory (`_7tv-emotes-cache/`), the pre-cache pipeline with cancellation, and an observer (`onStateChange(listener)` → unsubscribe fn) that UI consumers subscribe to for live updates.

### Subsystems under `src/`

- `api.ts` — single REST client function `fetchEmotesForTwitchId()`. Hits `https://7tv.io/v3/users/twitch/{id}` and reads the emotes embedded in that response (a few MB); only if they are missing does it also fetch `…/emote-sets/{setId}`. 15 s timeout per request. Returns `Map<emoteName, emoteId>` and **throws** on failure, so callers can tell a failed fetch from an empty set. All 7TV traffic flows through here.
- `EmoteSuggest.ts` — Obsidian `EditorSuggest` triggered by `/:([a-zA-Z0-9_]+):?$/`. On select, delegates to `plugin.insertEmoteByStrategy()` so HTML output respects the active cache strategy.
- `EmoteEditorExtension.ts` — CodeMirror 6 extension for Live Preview. Decorates rendered emotes as atomic ranges and swaps back to `:name:` text when the cursor is on the emote (the "compact display" toggle).
- `SettingsTab.ts` — settings UI. Subscribes to `plugin.onStateChange()` on `display()` and unsubscribes on `hide()`; treat that lifecycle as the contract when adding new UI state.
- `DownloadProgressTracker.ts` — status-bar element used during pre-cache (batch counter, progress bar, throughput, failures, cancel).
- `SimpleConfirmationModal.ts`, `StreamerSuggestModal.ts` — modal dialogs.
- `utils.ts` — HTML generation lives here. `createEmoteHtml()` is the single emote markup shape (a `<span>` wrapping an `<img>` with the CDN URL), used for every cache strategy. `parseEmoteRef()` recovers `{ id, resolution }` from markup or a URL. HTML attribute values go through `escapeHtmlAttribute()`.
- `logger.ts` — `PluginLogger` with levels `none | basic | verbose | debug`. All log lines prefixed `[7TV]`; route plugin logging through it rather than `console.*`.
- `streamers.ts` — the bundled streamer list and its lookup maps (see [Streamer source](#streamer-source)).
- `types.ts` — `SevenTVSettings`, `CacheStrategy` (`'on-demand' | 'no-cache'`), `LogLevel`.

### Rendering strategies (important)

Notes always store the same markup regardless of `cacheStrategy`: a `<span class="seven-tv-emote">` whose `<img>` points at the CDN (`https://cdn.7tv.app/emote/{id}/{res}.webp`). **Never write `getResourcePath()` output into a note** — Obsidian's `app://{random}/…` host is regenerated on every launch, so a baked cache URL breaks on the next restart (and `<picture>` does not fall back to a later `<source>` when the first fails to load).

The local cache is applied at render time by `SevenTVPlugin.hydrateEmoteElement()`, called from the reading-view markdown post-processor and from the Live Preview widget in `EmoteEditorExtension.ts`:
- `no-cache`: leaves the CDN URL.
- `on-demand`: swaps `img.src` to the cached vault file if it exists (with an `error` handler that falls back to the CDN); otherwise keeps the CDN URL and queues a background download.

`hydrateEmoteElement()` also strips `<source>` elements from the legacy `<picture>` markup older versions wrote, and the `repair-emote-markup` command rewrites that markup in notes. Live Preview with compact display off and source mode are rendered by Obsidian itself, so they show whatever the note's markup says (the CDN URL).

When changing rendering, keep `createEmoteHtml()`, `parseEmoteRef()`, `EMOTE_PATTERN` in `EmoteEditorExtension.ts`, and `hydrateEmoteElement()` in agreement.

Live Preview detail (observed on Obsidian 1.15.1): Obsidian renders the inline emote HTML with its own widget whenever the cursor is not touching it, and `view.visibleRanges` leaves out ranges another decoration has replaced. `findEmoteRanges()` therefore only sees an emote while the cursor touches it, which is enough for the `:name:` swap and the atomic range but means `EmoteImageWidget` is almost never what is on screen. Emote markup that `parseEmoteRef()` cannot read is skipped entirely and left to Obsidian. The cache swap in Live Preview is instead done by `RenderedEmoteHydrator` in `EmoteEditorExtension.ts`, a `MutationObserver` on the editor's content DOM that hydrates every `.seven-tv-emote` element as it appears, whichever widget produced it. It runs with compact display on or off.

### Emote refresh

`SevenTVPlugin.refreshEmotesForUser()` is the only place the emote map is replaced. Refreshes can overlap (switching streamers quickly, typing an ID) and finish in any order, so each call takes a sequence number and only the latest may apply its result: it resolves `true` when applied, `false` when superseded, and rejects when the fetch failed. A failed refresh of the channel that is already loaded keeps its emotes; a failed switch to another channel clears them. Show success notices only when it resolved `true`. The manual Twitch ID field debounces its fetch (`MANUAL_ID_DEBOUNCE_MS`) and flushes it when the settings tab closes. It accepts any all-digit ID; do not add a minimum length, because old Twitch accounts have IDs of five digits or fewer.

### Pre-cache pipeline

`SevenTVPlugin` batches emote downloads in groups of 3 using `Promise.allSettled`, tracks bytes/speed/failures via `DownloadProgressTracker`, and uses a single `AbortController` so the `cancel-pre-cache` command and the cancel button stop work cleanly. Timeout ids are tracked in a `Set` and cleared on unload.

### Streamer source

Built-in streamers come from `streamers.json` at the repo root, which `src/streamers.ts` imports so esbuild compiles it into `main.js`. It has to be bundled: Obsidian installs only `main.js`, `manifest.json` and `styles.css`, so a loose data file never reaches users, and the Vault API cannot read files under `.obsidian/` anyway.

Each entry is `[displayName, twitchId]`, or `[displayName, twitchId, login]` when the Twitch login is not just the display name in lower case (display names can be in any script). The login is the streamer's key: `selectedStreamerId` in settings holds one, and the picker also matches on it. `getBuiltInStreamers()` builds the lookup maps once, on first use. The list is not stored in settings; `loadSettings()` strips the `builtInStreamers` copy that versions before 1.1.0 wrote to `data.json`. Users can always enter a numeric Twitch ID instead of picking from the list.

Do not edit `streamers.json` by hand. Regenerate it with `npm run update-streamers` (`scripts/update-streamers.mjs`, no dependencies beyond Node), then `npm run build`:
1. Candidates are the top channels on twitchtracker.com's `most-followers` and `ranking` pages (login from the link, so non-Latin display names work), plus logins in `scripts/streamers-extra.txt`, which is where to add a streamer by hand.
2. Logins are resolved to Twitch IDs in bulk through `api.ivr.fi`.
3. 7TV's GraphQL API (`7tv.io/v4/gql`, `userByConnection`) says how many emotes each channel's active set has; channels not on 7TV or with no emotes are dropped.

7TV's `search` is the fallback for logins step 2 cannot resolve; it is limited to 100 searches a minute, which is why it is not the main route. The script refuses to overwrite the list with one less than half its size unless `--force` is given.

## Conventions

- All 7TV HTTP calls go through `src/api.ts`. Don't sprinkle `fetch` elsewhere.
- All emote HTML goes through `src/utils.ts` helpers. Don't build emote markup ad-hoc.
- CSS class names are prefixed `seven-tv-*` (see `styles.css`).
- After mutating settings or pre-cache state, fire the state-change notification so the settings tab and status bar refresh.
- Resource registration: prefer Obsidian's `this.register*()` helpers so unload cleans up automatically; the explicit `Set<number>` for timeout ids exists because those aren't covered by the built-in registry.

## Obsidian plugin guidelines

Canonical source: <https://docs.obsidian.md/Plugins/Releasing/Plugin+guidelines>. The full list is enforced at release review; the items below are the ones this plugin's design depends on or has historically had to think about.

- **Never put HTML taken from a note into the page.** A note is untrusted input: its author may not be the person opening it, and markup such as an `onerror` attribute runs as code once it is in the live document. That holds for `DOMParser` plus `adoptNode` just as much as for `innerHTML`, and an `<img>` starts loading (and firing handlers) as soon as it belongs to the live document, even before it is attached. Versions up to 1.1.0 did this in `EmoteImageWidget`. Read the emote id, resolution and name out of the markup with `parseEmoteRef()` and `extractEmoteName()`, then build elements with `createSpan()` / `createEl()`.
- **No `innerHTML` / `outerHTML` / `insertAdjacentHTML` with user-defined input.** Emote names returned by the 7TV API are user-controlled. The `createEmoteHtml()` helper in `src/utils.ts` produces an HTML *string* and relies on `escapeHtmlAttribute()` — any change to how that output is mounted (e.g., swapping in `el.innerHTML = ...`) must keep escaping intact, or be rewritten to use `createEl()` / `createDiv()` / `createSpan()` and `el.empty()`.
- **Use `this.app`, not the global `app`/`window.app`.** Applies inside `SevenTVPlugin` and anything that holds a plugin reference.
- **Mobile compatibility (`isDesktopOnly: false`).** No regex lookbehind, no Node/Electron-only APIs. The current suggester regex `/:([a-zA-Z0-9_]+):?$/` is safe; keep it that way.
- **Vault API over Adapter API; resolve paths by lookup, not iteration.** Cache-folder reads/writes should go through `getFileByPath()` / `getFolderByPath()` / `getAbstractFileByPath()` and `normalizePath()` rather than walking `vault.getFiles()`.
- **Settings tab UI.** No top-level heading (don't title the tab "7TV Emotes" inside itself); use `setHeading()` for section headers; sentence case for all labels ("Cache strategy", not "Cache Strategy"); omit the word "settings" from section names.
- **No hardcoded inline styles.** Keep styling in `styles.css` under the `seven-tv-*` prefix and reference Obsidian CSS variables where possible.
- **Commands: no default hotkeys.** `cancel-pre-cache` and `repair-emote-markup` are registered without one — keep it that way for any new commands.
- **Resource cleanup on unload.** Already covered by the `this.register*()` convention above; the `AbortController` and the timeout-id `Set` are the manual cases to remember.
- **Logging discipline.** The console should only show errors by default. Route through `PluginLogger` (`logger.ts`) so the user's configured `LogLevel` gates output instead of bare `console.log`.
