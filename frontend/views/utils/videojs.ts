// Shared setup for the Video.js (@videojs/html) players used by BaseVideoPlayer.vue and BaseAudioPlayer.vue.
// Docs for the installed version ship with the package: node_modules/@videojs/html/docs/

import { L } from '@common/common.js'
import { registerI18n } from '@videojs/html/i18n'

// Video.js controls generate their own screen-reader text (aria-label, aria-valuetext) in English.
// Our <html lang> is always "en", so the players always resolve the "en" locale: overriding "en"
// with L() strings translates them into the app's current language.

// Keys: node_modules/@videojs/html/docs/reference/api/translation-phrases.md
// Only keys of the controls in videojs-custom-elements-list.js are listed.
export function registerVideojsTranslations (): void {
  // Failing to translate the players' screen-reader labels shouldn't stop the app from starting
  // (this runs inside the fatal-error try block in main.ts). The players just keep their English labels.
  try {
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
        // NOTE: The double braces below are intentional. L() treats '{{x}}' as escaped and outputs '{x}',
        // the placeholder syntax that Video.js fills in itself. A single-brace '{x}' would be replaced
        // with an empty string by L(), since no value is passed for it.
        position: L('{{current}} of {{duration}}'),
        unknown: L('Media not loaded, unknown time.')
      },
      playback: {
        rate: L('Playback rate {{rate}}')
      },
      menu: {
        playbackRate: L('Playback rate'),
        customRate: L('Custom, {{rate}}')
      },
      volume: {
        label: L('Volume'),
        mutedValue: L('{{percent}}, muted')
      }
    })
  } catch (e) {
    console.error('registerVideojsTranslations: failed to register the Video.js translations:', e)
  }
}
