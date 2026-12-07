# Migrate Plyr → Video.js v10 (#3207)

Reference: https://videojs.org/docs/framework/html/guides/migrate-from-plyr
Target package: `@videojs/html` (latest `10.8.0` at time of writing). Note that the old
`video.js` npm package is **not** the new player. Do not install it.

## 1. Current Plyr footprint

| File | What it does with Plyr |
|------|------------------------|
| `package.json` | `"plyr": "3.8.3"` |
| `frontend/views/components/GiAudioPlayer.vue` | `new Plyr(audioEl, { controls: ['play','progress','current-time','mute','volume'], autoplay })`; relays `play/pause/playing/ended`; exposes `play/pause/togglePlay/reset` (`stop()`); **Firefox #3150 hack**: sets `player.config.duration` and dispatches `durationchange` |
| `frontend/views/containers/chatroom/audio-player/AudioPlayerCard.vue` | Wraps `GiAudioPlayer`; uses its own play button (`hideDefaultPlayButton`); `mode='minimal'` in send area; `::v-deep .plyr--audio` |
| `frontend/views/containers/chatroom/video-viewer/GiVideoPlayer.vue` | `new Plyr(videoEl, opts)`; modes `default` (play-large, play, progress, current-time, mute, settings[speed], volume, fullscreen) and `simple` (play, progress, mute, volume); relays `play/pause/ended/enterfullscreen/exitfullscreen`; exposes `getCurrentTime/play/pause/togglePlay/isPlaying`; seeks to `initialTime` on `loadedmetadata` |
| `frontend/views/containers/chatroom/video-viewer/VideoViewerModal.vue` | Uses `$refs.videoPlayer.isPlaying()`; blurs `[data-plyr="fullscreen"]` on fullscreen change |
| `frontend/views/containers/chatroom/file-attachment/AttachmentDownloadItem.vue` | Renders `gi-video-player` (`mode='simple'`) and `audio-player-card` |
| `frontend/views/containers/chatroom/file-attachment/MediaPreviewInTextArea.vue` | Renders `audio-player-card` (send area) |
| `frontend/assets/style/components/plyr/_plyr_default.scss` | 1411-line copy of `plyr.css` 3.7.8 |
| `frontend/assets/style/components/plyr/_plyr_override.scss` | `.plyr_override.for-video / .for-audio` theming and state classes (`hide-default-play-button`, `is-unplayable`, `is-minimal`, `is-taller-than-wider`, narrow-phone control hiding) |
| `frontend/assets/style/main.scss` | `@use "components/plyr/plyr_override"` |

No Cypress spec touches the players, so the e2e suite won't catch regressions. Testing will be manual (see Step 7).

## 2. Feasibility: yes, with known risks

The two components are small and wrapped behind a stable Vue API (props, events, and methods
used through `$refs`), so callers barely change. The real work is **UI parity**. Video.js v10
skins render inside a **shadow root**, so our global `.plyr__*` overrides can't reach them.
Everything we now do with CSS selectors has to move to documented CSS custom properties,
attributes, or ejected skin source.

Risks and open questions to settle in Step 0:

1. **Tag-name collision. ✅ Resolved.** The Vue component `VideoPlayer` was used as
   `video-player` in pug, and video.js registers a `<video-player>` custom element, so inside the
   component the tag would resolve back to the component itself and recurse. `AudioPlayer` /
   `audio-player` risked the same clash with the audio preset. Both are now renamed:
   `GiVideoPlayer.vue` (`gi-video-player`) and `GiAudioPlayer.vue` (`gi-audio-player`). Video.js
   will never ship a `gi-*` element. Don't give our own components `video-*`, `audio-*`, `media-*`
   or `*-video` tag names.
2. **Vue 2 + custom elements.** `video-player`, `video-*-skin`, `audio-*-skin`, `media-*` need
   `Vue.config.ignoredElements` (or Vue will warn "Unknown custom element"). Check whether the
   lit-style reactive properties need `.prop` bindings instead of attributes.
3. **Firefox duration workaround (#3150).** Plyr let us inject `config.duration`. Video.js reads
   duration from the media element's state. We need a new mechanism: check whether the player
   store/time feature allows a duration override; otherwise fall back to a custom time display,
   or keep the decodeAudioData duration and render the time ourselves. **This could block the
   audio part. Prototype it first.**
4. **Styling parity / shadow DOM.** Needed: hide the built-in play button (AudioPlayerCard has
   its own), a minimal send-area variant without volume, disabled progress while unplayable,
   hiding speed/PiP on narrow phones, and theme colors from our CSS variables. The preset skins
   probably can't do all of this. Expect to **eject skin source** (`npx shadcn@latest add @videojs/audio`
   / `@videojs/video`) into the repo, or to compose a custom layout from `media-*` UI components.
   Decide which (see Step 0).
5. **i18n.** Every user-facing label must go through `L()`. Feed translated strings through
   `registerI18n('en', { buttons: {...}, menu: {...} })` (or via `<media-i18n>`), built from `L()`
   at runtime and re-registered when the app locale changes.
6. **Events/methods mapping.** Native media events stay on `<video>`/`<audio>`. Use
   `player.store` (`play()`, `pause()`, `seek()`, `paused`, …) after
   `customElements.whenDefined('video-player')`. Plyr's `enterfullscreen/exitfullscreen` become
   the `fullscreenchange` DOM event. `togglePlay`/`stop` need small helpers.
7. **Bundling/CSP.** Make sure esbuild bundles `@videojs/html` ESM entry points cleanly. Check
   for injected `<style>`/constructable stylesheets or inline workers against our CSP. Compare
   bundle size before and after.
8. **Accessibility (WCAG AA).** Check keyboard control, focus rings (`--media-focus-ring-color`),
   and ARIA labels in the new skins. Keep the fullscreen-button blur behaviour, or drop it if
   it's no longer needed.
9. **Known gaps (from the guide).** The controls auto-hide delay can't be configured, there is no
   full-window fullscreen fallback, and native `controls` must be removed from the media
   (#1160). None of these is a blocker for us.

## 3. Plan

Each step should be its own commit and leave the app working.

### Step 0: Spike / decisions (no commit, or a throwaway branch)
- `npm i @videojs/html@10.8.0`, render a bare `<video-player><video-neutral-skin><video src>` and an
  audio equivalent in a scratch page inside the app (Vue 2 + esbuild), and confirm:
  - esbuild bundles it; nothing breaks under CSP; record the bundle-size delta.
  - `Vue.config.ignoredElements` silences the warnings; reactivity of `src` swaps works.
  - **Firefox duration override (risk 3)** is possible. If not, design the fallback.
- Decide **preset skin + CSS vars** vs **ejected skin source** vs **custom `media-*` layout**
  for (a) the chat audio player, (b) the simple video card, (c) the video modal.
- Add a short findings section to this file before moving on.

### Step 1: Dependency + global setup
- Add `@videojs/html` (exact pin, as with other deps). Keep `plyr` for now.
- Register `Vue.config.ignoredElements` for `video-player`, `audio-player`(if any),
  `/^video-.*-skin$/`, `/^audio-.*-skin$/`, `/^media-/`.
- Add a small i18n bridge (e.g. `frontend/views/utils/videojsI18n.ts`) that calls
  `registerI18n` with `L()` strings and re-runs on locale change.
- Gates: `npm run eslint`, `npm run typecheck`.

### Step 2: Migrate `GiVideoPlayer.vue`
- Template: `video-player` → chosen skin → `video(playsinline)` (no `controls`) with
  `source(:src :type)`. Map modes:
  - `default`: play-large, play, progress, time, mute/volume, speed menu, fullscreen.
  - `simple`: play, progress, mute/volume (no settings, no fullscreen).
- Keep the public API the same: `getCurrentTime()` / `play()` / `pause()` / `togglePlay()` /
  `isPlaying()` over `player.store`; `initialTime` → `store.seek()` on `loadedmetadata`; emit
  `play/pause/ended/load/error`; emit `enterfullscreen`/`exitfullscreen` from `fullscreenchange`.
- Keep `isTallerThanWider` handling. Use `aspect-ratio` on the skin in place of `.plyr` rules.
- Drop or replace the `options` prop. No caller passes it, so remove it.
- Add a `beforeDestroy` cleanup (the current component never destroys its Plyr instance).

### Step 3: Update `VideoViewerModal.vue`
- Replace the `[data-plyr="fullscreen"]` blur with the new skin's fullscreen button (if it can be
  reached through the shadow root), or drop it if focus behaves fine now.
- Re-check the Space-key handler and the CTA hide/show logic on play/pause and mouse leave.

### Step 4: Migrate `GiAudioPlayer.vue` (+ `AudioPlayerCard.vue`)
- Template: audio skin or custom layout with play (hidden via `hideDefaultPlayButton`),
  progress, current time, mute, volume. Minimal mode drops volume and shrinks the time label.
- Port the Firefox #3150 duration fix using the mechanism chosen in Step 0.
- Keep the API: `play/pause/togglePlay/reset` (reset = pause + `seek(0)`); relay
  `play/pause/playing/ended`; `audio-metadata-loaded`/`audio-load-failed`.
- `autoPlay` prop → `autoplay` attribute on `<audio>`.
- Replace `::v-deep .plyr--audio` in `AudioPlayerCard.vue`.
- Make sure `is-unplayable` (disabled / measuring) still blocks seeking and hides the time.

### Step 5: Theming
- Map our variables onto `--media-accent-color: var(--primary_0)`, `--media-border-radius`,
  `--media-border-color`, `--media-focus-ring-color`, `--media-font-family: inherit`,
  `--media-scale-unit: 1rem`, and so on. Check both light and dark themes (audio skins follow
  `color-scheme`, so make sure ours is set correctly).
- Move responsive control hiding (narrow phones) into skin source or attributes.
- New styles go in a new file `frontend/assets/style/components/_media_player.scss` (or into the
  components' scoped styles).

### Step 6: Remove Plyr
- Delete `frontend/assets/style/components/plyr/` and its `@use` in `main.scss`.
- `npm uninstall plyr`; grep to confirm `plyr` appears nowhere in `frontend/`.
- Run a production build (`NODE_ENV=production grunt build`) to check that clean-css doesn't
  break any new selectors (see past `:has()` issue) and that skin styles survive minification.

### Step 7: Verification (manual matrix)
Chrome, Firefox, Safari (desktop) + iOS Safari, Android Chrome:
- Voice message: record → preview in send area (minimal) → send → play in timeline. Firefox
  duration correct (#3150). Safari playback of webm/mp4 voice notes (see past Safari `<source type>` findings).
- Audio file attachment: load-on-click, spinner, error state, pause/resume via the card button.
- Video attachment card (simple mode) and video viewer modal (default mode): play, seek,
  volume, speed menu, fullscreen enter/exit (CTA + focus behaviour), prev/next video,
  `initialTime` carry-over from card to modal, portrait video layout.
- Keyboard-only use, screen reader labels, translated labels in a non-English locale.
- Light/dark theme.
- Gates: `npm run eslint`, `npm run typecheck`, `npm run stylelint`. Optionally add a small
  Cypress smoke test (player renders, play button exists) since there is none today.

### Step 8: Follow-ups (outside this PR)
- Same migration in groupincome.org, podcast, okturtles.org (per the issue note).
