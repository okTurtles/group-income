# Migrate Plyr → Video.js v10 (#3207)

Reference: https://videojs.org/docs/framework/html/guides/migrate-from-plyr
Target package: `@videojs/html`, pinned to `10.6.0` (see Step 1 for why not the latest, `10.8.0`). Note that the old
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

## 2. Feasibility: yes, confirmed by the Step 0 spike

The two components are small and wrapped behind a stable Vue API (props, events, and methods
used through `$refs`), so callers barely change. The real work is **UI parity**. The Step 0 spike
answered every open question; nothing blocks the migration. See **Step 0 findings** below for
the evidence and the details later steps rely on.

Risks and their status:

1. **Tag-name collision. ✅ Resolved.** The Vue component `VideoPlayer` was used as
   `video-player` in pug, and video.js registers a `<video-player>` custom element, so inside the
   component the tag would resolve back to the component itself and recurse. `AudioPlayer` /
   `audio-player` had the same clash: the spike confirmed `<audio-player>` is a real video.js
   element. Both are now renamed: `GiVideoPlayer.vue` (`gi-video-player`) and `GiAudioPlayer.vue`
   (`gi-audio-player`). Video.js will never ship a `gi-*` element. Don't give our own components
   `video-*`, `audio-*`, `media-*` or `*-video` tag names.
2. **Vue 2 + custom elements. ✅ Resolved.** `Vue.config.ignoredElements` with an exact tag
   list gives zero Vue warnings. Bindings that should land on the element as JS properties use
   `.prop` (`:label.prop`, `:disabled.prop`), and they stay reactive. Changing `src` on
   `<video>`/`<audio>` updates the player store (duration and size) without a remount.
3. **Firefox duration workaround (#3150). ✅ Mechanism found.** No store setter exists, but the
   time feature re-reads `media.duration` on every `durationchange`. Defining an own `duration`
   getter on the element instance and dispatching `durationchange` works in Chrome and
   Firefox 162. The real header-less recording bug still needs a manual check (Step 7).
4. **Styling parity. ✅ Decided: custom layout from `media-*` UI components** (not packaged
   skins, not shadcn-ejected skin source). The UI components render in light DOM, so our pug
   templates, scoped SCSS, icon font and `L()` text apply directly. Packaged skins are
   shadow-DOM, accept only CSS custom properties, and are 4× bigger.
5. **i18n. ✅ Resolved.** `registerI18n('en', {...})` built from `L()` relabels every control
   live, with no `<media-i18n>` wrapper needed. Per-control `:label.prop` also works.
6. **Events/methods mapping. ✅ Confirmed.** See the store API in the findings.
7. **Bundling/CSP/size. ✅ Resolved.** esbuild 0.27 bundles it with no warnings or config. The
   repo sets no CSP. The custom layout is about the same size as Plyr.
8. **Accessibility (WCAG AA).** Components add roles, `tabindex` and `aria-*` themselves. We
   still own focus styles and contrast (Step 5) and a keyboard pass (Step 7).
9. **Known gaps (from the guide).** The controls auto-hide delay can't be configured, there is no
   full-window fullscreen fallback, and native `controls` must be removed from the media
   (#1160). None of these is a blocker for us.

## 3. Plan

Each step should be its own commit and leave the app working.

### Step 0: Spike / decisions ✅ Done (2026-12-07)

Run outside the repo: `@videojs/html@10.8.0` (then re-run on `10.6.0`, same results) installed in a scratch folder, bundled with the
project's own esbuild 0.27.3 + Vue 2.6.14 (`vue.esm.js`), and run in headless Chrome and headless
Firefox Developer Edition 162 against ffmpeg-generated test media. All checks passed in both
browsers, except that headless Firefox blocked `play()` (autoplay policy, unrelated to video.js).
**Not tested in the spike: Safari/WebKit.** Cover it in Step 7.

#### Step 0 findings

**Package**
- Install only `@videojs/html`. It pulls in `@videojs/{core,element,media,
  native-hls-video,spf,store,utils}` and the `video.js` 10 stub package (redirects, no player).
  The long `peerDependencies` list (hls/dash/youtube/mux/…) is optional; none of it is needed.
- The package ships its full docs in `node_modules/@videojs/html/docs/` (guides + reference).
  Read those, not the website: they match the installed version exactly.
- Entry points: `@videojs/html/video/player`, `@videojs/html/audio/player`,
  `@videojs/html/ui/<name>` (one per control, e.g. `ui/play-button`, `ui/time-slider`),
  `@videojs/html/i18n` (`registerI18n`).

**Bundle size** (esbuild, minified, production; Plyr figure is JS only, its CSS is extra)

| What | min | gzip |
|---|---|---|
| Plyr 3.8 (current) | 109 KiB | 33 KiB |
| video.js custom layout (both players + the controls we use) | 102 KiB | 31 KiB |
| video.js packaged skins (video + audio) | 428 KiB (646 KiB on 10.6.0) | 92 KiB (138 KiB on 10.6.0) |

**Custom layout skeleton** (light DOM, no shadow root, verified):
```pug
audio-player(ref='player')
  media-container
    audio(ref='audioEl' :src='src' @loadedmetadata='…')
    media-controls
      media-play-button(:label.prop='…') //- children = our icons
      media-time-slider(:disabled.prop='isUnplayable')
        media-slider-track
          media-slider-fill
        media-slider-thumb
      media-time(type='current')
      media-time(type='duration')
      media-mute-button
      media-volume-slider
        //- same track/fill/thumb children
```
- Video: `video-player` › `media-container` › `video(playsinline)` + `media-controls`, plus
  `media-playback-rate-button` and `media-fullscreen-button`. `media-container` is what goes
  fullscreen.
- The components style nothing; we style them. Useful hooks: `media-play-button[data-paused]`,
  `[data-ended]`, `[data-started]`; slider CSS vars `--media-slider-fill`,
  `--media-slider-buffer`, `--media-slider-pointer` (percent strings); `[data-disabled]` on the
  slider; `media-mute-button[data-volume-level]`; `media-controls[data-visible]`;
  `[data-availability]` on optional controls.
- ARIA is automatic: the container is `role=group` "Media player"; buttons are `role=button`
  with a `tabindex`; the slider thumb is `role=slider` with `aria-valuemax`/`aria-valuetext`
  ("0 seconds of 15 seconds"). Note: the ARIA lives on `media-slider-thumb`, not on
  `media-time-slider`.
- Keyboard shortcuts are not automatic: add `media-hotkey(keys='Space' action='togglePaused')`
  etc. if we want them (see `docs/guides/keyboard-shortcuts.md`).

**Vue 2 setup**
- `Vue.config.ignoredElements` = exact list of the tags we use (the docs advise against
  prefix regexes). Spike list: `video-player`, `audio-player`, `media-container`,
  `media-controls`, `media-play-button`, `media-time-slider`, `media-slider-track`,
  `media-slider-buffer`, `media-slider-fill`, `media-slider-thumb`, `media-time`,
  `media-mute-button`, `media-volume-slider`, `media-fullscreen-button`,
  `media-playback-rate-button` (+ `media-hotkey` if used). Result: 0 Vue warnings.
- Use `.prop` for anything non-string or that must be a property (`label`, `disabled`). The
  docs say a plain binding can become an attribute if Vue runs before the element is defined.

**Player store** (`this.$refs.player.store`, available once mounted)
- State: `paused`, `ended`, `started`, `waiting`, `currentTime`, `duration`, `seeking`,
  `volume`, `muted`, `playbackRate`, `playbackRates`, `isFullscreen`, `error`, …
- Actions: `play()` (returns a promise; can reject with `NotAllowedError`), `pause()`,
  `seek(t)` (promise resolving to the actual position; waits for metadata itself),
  `setVolume`, `setMuted`, `setPlaybackRate`, `requestFullscreen`, `exitFullscreen`.
- Subscribe with `store.subscribe(fn)` (returns an unsubscribe function); unsubscribe in
  `beforeDestroy`.
- Mapping for our wrapper APIs: `togglePlay` → `store.paused ? play() : pause()`;
  `reset` (was Plyr `stop`) → `pause()` + `seek(0)`; `isPlaying` → `!store.paused`;
  `getCurrentTime` → `store.currentTime`.
- Events: keep listening to native events on `<audio>`/`<video>` (`play`, `pause`, `playing`,
  `ended`, `loadedmetadata`, `error`). Fullscreen: listen for `fullscreenchange` on `document`
  and read `store.isFullscreen`.

**Firefox #3150 duration fix** (verified in Chrome + Firefox 162):
```js
Object.defineProperty(audioEl, 'duration', { configurable: true, get: () => measuredDuration })
audioEl.dispatchEvent(new Event('durationchange'))
// store.duration -> measuredDuration; media-time(type='duration') shows it; seek() clamps to it
```
Why it works: `core/dist/default/core/store/features/time.js` reads `media.duration` in
`resolveDuration()` on `durationchange`/`loadedmetadata`/`seeking`/`seeked`/`emptied`, and
`seek()` clamps with `media.duration`. If a video.js upgrade changes that file, re-check this.
Couldn't reproduce the bug itself: ffmpeg `-live 1` WebM got a correct estimate in Firefox 162.
Check with a real Firefox voice recording in Step 7.

**i18n**
- Default labels are English: "Play"/"Pause", "Mute"/"Unmute", "Seek", "Volume",
  "Current time", "Duration", "Enter fullscreen", "Playback rate, 1", "Media player", and
  aria-valuetext like "0 seconds of 15 seconds". Full key list:
  `docs/reference/api/translation-phrases.md` (~80 keys; we only need the ones our controls use).
- `registerI18n('en', { buttons: { play: L('Play') }, slider: { seek: L('Seek') }, … })`
  with no `<media-i18n>` wrapper updates already-mounted players live (verified). Our app
  locale is fixed after `translations/init`, so registering once at startup (after init) is
  enough.
- ⚠️ Placeholder clash: video.js phrases use `{seconds}`, `{duration}` etc. Our `L()`/`template()`
  replaces any unknown `{x}` with an empty string. Write those strings with the escape
  `L('Seek forward {{seconds}} seconds')`, which `template()` turns back into `{seconds}`.

**CSP**: the repo sets no Content-Security-Policy (nothing in the frontend, `chelonia.json` or
Gruntfile). For reference, video.js needs `style-src 'unsafe-inline'`, plus `blob:` only for
HLS/DASH, which we don't use.

### Step 1: Dependency + global setup ✅ Done (2026-12-07)
- Added `@videojs/html` **`10.6.0`** (exact pin via `.npmrc` `save-exact`). Not `10.8.0`: the
  repo's `.npmrc` sets `min-release-age=14` days and 10.8.0 came out on 2026-12-05. 10.6.0
  (2026-11-20) was the newest allowed version. All Step 0 checks were re-run on 10.6.0 in Chrome
  and Firefox with identical results, and `time.js` (the duration fix) is unchanged.
  **Follow-up:** bump to the latest allowed version before the PR merges (10.8.0 is allowed
  from 2026-12-19), then re-check the duration fix.
- Lockfile adds only `@videojs/*`, `video.js` (v10 stub), `@lit/*`, `@lit-labs/ssr-dom-shim`,
  `@svta/cml-*`, `signal-polyfill`. `npm audit` reports nothing new for these packages.
- Plyr is kept until Step 6.
- New `frontend/views/utils/videojs.ts`:
  - `VIDEOJS_ELEMENTS`: the exact tag list. **Add a tag there whenever a template starts
    using a new `media-*` element**, or Vue will warn.
  - `registerVideojsTranslations()`: `registerI18n('en', …)` with `L()` strings for the
    keys of those controls, using `{{placeholder}}` escapes (verified against `stringTemplate.ts`).
- `frontend/main.ts`: `Vue.config.ignoredElements = VIDEOJS_ELEMENTS` before
  `Vue.config.errorHandler`; `registerVideojsTranslations()` right after the
  `translations/init` try/catch (outside it, so a label problem can't trigger the "Fatal error"
  alert).
- Browser support: Video.js 10 needs Safari / iOS 16.4+ (`docs/guides/browser-support.md`),
  because it ships ES2022 syntax (e.g. class static blocks) that our esbuild config doesn't
  lower. This doesn't change our browser support: the app already needs Safari / iOS 16.4+
  because of regex lookbehind (`frontend/views/utils/markdown-utils.ts`, and `eventsAfter` in
  `@chelonia/lib` in the service worker), and the project decided in #1970 (2024-06) not to
  support browsers without lookbehind. No action needed. (A lazy-loading variant with a
  native-controls fallback was tried on 2026-12-08 and reverted.)
- The new `L()` strings reach `strings/*.json` at release time, like any other new string.
- Known limitation: spoken durations in `aria-valuetext` ("15 seconds") are formatted by
  video.js for the `en` locale and stay English. That's acceptable; revisit only if needed.
- Gates passed: `npx eslint` on the changed files, `npm run typecheck`. Not run yet in the app:
  nothing renders a video.js element until Step 2.

### Step 2: Migrate `GiVideoPlayer.vue`
- Template: `video-player(ref='player')` › `media-container` › `video(ref='videoEl' playsinline)`
  (no `controls`) with `source(:src :type)`, plus `media-controls` built per mode:
  - `default`: big play overlay (our own button calling `togglePlay`), play, time slider,
    current time, mute + volume, playback rate, fullscreen.
  - `simple`: play, time slider, mute + volume (no rate, no fullscreen).
- Keep the public API the same, implemented over `player.store` (see the mapping in the findings);
  `initialTime` → `store.seek()` on `loadedmetadata`; emit `play/pause/ended/load/error`; emit
  `enterfullscreen`/`exitfullscreen` from `fullscreenchange` + `store.isFullscreen`.
- Keep `isTallerThanWider` handling. Use `aspect-ratio` on `media-container` in place of the `.plyr` rules.
- Remove the `options` prop (no caller passes it).
- Add a `beforeDestroy` cleanup (store unsubscribe; the current component never destroys its
  Plyr instance).

#### Step 2 notes ✅ Done (2026-12-08)
- Layout follows `docs/guides/build-your-own-skin.md`: `media-controls` › `media-controls-content`
  (the controls row; it gets `[data-visible]`). The big play overlay is a second
  `media-play-button` (shown only while `[data-paused]`), not our own button.
- Added to `VIDEOJS_ELEMENTS`: `media-controls-content`, and `media-gesture`
  (`type='tap' pointer='mouse' action='togglePaused'`), which keeps Plyr's click-on-video to
  play/pause. Touch taps show/hide the controls instead.
- Each element is registered by a side-effect import in `GiVideoPlayer.vue`
  (`@videojs/html/video/player`, `@videojs/html/ui/<name>`).
- Fullscreen events come from `store.subscribe()` comparing `store.isFullscreen` (not
  `fullscreenchange`), so they also cover the video-element fullscreen fallback (iOS).
- New icons in `_icons.scss`: `compress`, `volume-mute`, `volume-up` (Font Awesome 5, already in
  our font files).
- Styles: functional styles in the component's scoped SCSS (control bar over the video, sliders
  via `--media-slider-fill` / `--media-slider-buffer`, state icons via `[data-paused]`,
  `[data-muted]`, `[data-fullscreen]`, `[hidden]` respected for unavailable controls). Stylelint
  rejects custom-element type selectors (`selector-type-no-unknown`), so style them via `c-`
  classes. Avoid `:has()` (clean-css issue): idle hiding uses `:not([data-visible]):not(:focus-within)`.
  Polishing is Step 5.
- The playback-rate control is now a button that cycles rates (shows e.g. "1.5×"), not Plyr's
  settings menu.
- Checked in headless Chrome with the component compiled by the project's esbuild Vue plugin:
  0 Vue warnings, all custom elements defined, `play/pause/togglePlay/isPlaying/getCurrentTime`,
  `play`/`pause`/`load` events, `initialTime` (4.5 s → 4.50), mouse click on the video, simple
  mode (no time/rate/fullscreen/overlay), portrait video in the modal, ARIA labels.
  **Not verified: fullscreen** (headless Chrome refuses it: "not granted"). Check
  `enterfullscreen`/`exitfullscreen` by hand in Step 7.
- `VideoViewerModal.vue` still blurs `[data-plyr="fullscreen"]`; it simply never matches now.
  Fixed in Step 3.

### Step 3: Update `VideoViewerModal.vue`
- `[data-plyr="fullscreen"]` blur → `media-fullscreen-button` is light DOM, so
  `matches('media-fullscreen-button')` works. Or drop the blur if focus behaves fine now.
- Re-check the Space-key handler (don't double-toggle if we add a `media-hotkey` for Space) and
  the CTA hide/show logic on play/pause and mouse leave.

### Step 4: Migrate `GiAudioPlayer.vue` (+ `AudioPlayerCard.vue`)
- Template: the custom audio layout from the findings. `hideDefaultPlayButton` →
  `v-if` on `media-play-button`. Minimal mode → `v-if` off the mute/volume controls, plus
  smaller time text.
- `is-unplayable` → `:disabled.prop` on `media-time-slider` and `v-if` on the time display.
- Port the Firefox #3150 fix with the `defineProperty` + `durationchange` snippet. Keep the
  existing guard for "destroyed while measuring".
- Keep the API: `play/pause/togglePlay/reset`; relay `play/pause/playing/ended` from native
  `<audio>` events; `audio-metadata-loaded`/`audio-load-failed`.
- `autoPlay` prop → `autoplay` attribute on `<audio>`.
- Replace `::v-deep .plyr--audio` in `AudioPlayerCard.vue`.

### Step 5: Theming
- No packaged skin, so no `--media-*` theme variables. We style the `media-*` elements
  directly with our own variables (`--primary_0`, `--general_*`, `--text_*`), in the components'
  scoped SCSS (light DOM, so scoped styles reach them). Port the visual rules from
  `_plyr_override.scss` (audio pill with border/radius, focus styles, narrow-phone hiding of
  the rate control).
- Use our icon font (`icon-play`, `icon-pause`, volume icons) inside the buttons, toggled with
  `[data-paused]` / `[data-volume-level]`.
- Check light and dark themes, focus visibility, and contrast (WCAG AA).

### Step 6: Remove Plyr
- Delete `frontend/assets/style/components/plyr/` and its `@use` in `main.scss`.
- `npm uninstall plyr`; grep to confirm `plyr` appears nowhere in `frontend/`.
- Run a production build (`NODE_ENV=production grunt build`) to check that clean-css doesn't
  break any new selectors (see past `:has()` issue) and that the new `media-*` styles survive minification.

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
- **Firefox: wrong duration for some MP4 videos** (found 2026-12-10, not caused by this migration:
  prod Plyr shows the same bug).
  - Symptom: in Firefox, pressing play makes the time slider jump to the end. `video.duration`
    grows together with `currentTime` (e.g. 1.13 → 6.55), while `media-time` looks correct.
  - Sample file: `.claude/migrate-to-videojs/dnd-text-issue.mp4` (git-ignored; a screen recording).
    It's a regular (not fragmented) MP4: video only, `moov` at the end, and a 2-entry edit list
    (`elst` `[(300, 500), (38800, 1000)]` at timescale 6000). The header length is right
    (`mvhd` 6.517 s).
  - Cause (measured in Firefox Developer Edition 163): over a `blob:` URL, which is how the app
    loads attachments, Firefox takes the duration from the first edit-list entry (0.05 s) and
    then raises it to match playback. Over a plain HTTP URL it corrects itself to 6.55 s right away.
    Chrome is fine.
  - Ruled out: the "seek past the end" workaround (`currentTime = 1e101` / `99999` leaves it at
    0.05 s), and measuring with `decodeAudioData` like the #3150 audio fix (this video has no
    audio track).
  - Possible fix: when Firefox reports a duration shorter than the MP4 header says, read the
    length from the blob (`moov` → `mvhd` timescale/duration; the blob is already in memory),
    then give it to the player the same way as the #3150 audio fix: override `duration` on the
    `<video>` element and fire `durationchange` (see Step 0 findings).
    Recordings from other sources (WebM, fragmented MP4) may need their own check.
