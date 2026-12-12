// Shared setup for the Video.js (@videojs/html) players used by GiVideoPlayer.vue and GiAudioPlayer.vue.
// Docs for the installed version ship with the package: node_modules/@videojs/html/docs/

import { L } from '@common/common.js'
import { registerI18n } from '@videojs/html/i18n'

// List of custom elements (Reference: https://developer.mozilla.org/en-US/docs/Web/API/Web_components) brought in by Video.js
// that are used in our app.
export const VIDEOJS_ELEMENTS: string[] = [
  'video-player',
  'audio-player',
  'media-container',
  'media-controls',
  'media-controls-content',
  'media-gesture',
  'media-play-button',
  'media-time-slider',
  'media-slider-track',
  'media-slider-buffer',
  'media-slider-fill',
  'media-slider-thumb',
  'media-slider-value',
  'media-time',
  'media-mute-button',
  'media-volume-slider',
  'media-playback-rate-button',
  'media-fullscreen-button'
]

// Video.js controls generate their own screen-reader text (aria-label, aria-valuetext) in English.
// Our <html lang> is always "en", so the players always resolve the "en" locale: overriding "en"
// with L() strings translates them into the app's current language.

// Keys: node_modules/@videojs/html/docs/reference/api/translation-phrases.md
// Only keys of the controls in VIDEOJS_ELEMENTS are listed.
export function registerVideojsTranslations (): void {
  // NOTE: Why using 'en' here is correct?
  // Video.js player looks for lang html attribute (instead of navigator.language), which in our case is always "en".
  // So updating "en" table here with what L() function returns will present the texts in the app's current language.
  registerI18n('en', {
    container: {
      label: L('Media player')
    },
    buttons: {
      play: L('Play'),
      pause: L('Pause'),
      replay: L('Replay'),
      mute: L('Mute'),
      unmute: L('Unmute')
    },
    fullscreen: {
      enter: L('Enter fullscreen'),
      exit: L('Exit fullscreen')
    },
    slider: {
      seek: L('Seek')
    },
    time: {
      current: L('Current time'),
      duration: L('Duration'),
      remaining: L('Remaining'),
      position: L('{{current}} of {{duration}}'),
      unknown: L('Media not loaded, unknown time.')
    },
    playback: {
      rate: L('Playback rate {{rate}}')
    },
    volume: {
      label: L('Volume'),
      value: L('Volume {{value}}'),
      muted: L('Muted'),
      mutedValue: L('{{percent}}, muted')
    }
  })
}
