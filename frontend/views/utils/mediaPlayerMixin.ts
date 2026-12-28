// Shared playback logic for BaseVideoPlayer.vue and BaseAudioPlayer.vue.
//
// NOTE: a component using this mixin must have these two refs in its template.
// - ref='player': on the Video.js (@videojs/html) <video-player> or <audio-player> custom element.
// - ref='mediaEl': on the native <video> or <audio> element inside it.

import { pick } from 'turtledash'

type MediaSetting = 'volume' | 'muted' | 'playbackRate'

// Video.js doesn't remember the user's settings, so we keep them in localStorage, shared by all the players.
const SETTINGS_STORAGE_KEY = 'media-player-settings'

const loadSettings = (): Partial<Record<MediaSetting, number | boolean>> => {
  return JSON.parse(localStorage.getItem(SETTINGS_STORAGE_KEY) || '{}')
}

const mediaPlayerMixin = {
  mounted () {
    // The minimal player has no mute/volume controls, so a restored mute couldn't be undone.
    if (!this.isMinimalMode) {
      this.restoreSettings(['volume', 'muted'])
    }
  },
  methods: {
    restoreSettings (keys: MediaSetting[]) {
      try {
        Object.assign(this.$refs.mediaEl, pick(loadSettings(), keys))
      } catch (e) {
        console.warn(`${this.$options.name}.vue: failed to restore the player settings:`, e)
      }
    },
    saveSettings (keys: MediaSetting[]) {
      try {
        const settings = loadSettings()
        keys.forEach(key => { settings[key] = this.$refs.mediaEl[key] })
        localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings))
      } catch (e) {
        console.warn(`${this.$options.name}.vue: failed to save the player settings:`, e)
      }
    },
    getStore (): any {
      // The player store that holds the playback state and actions:
      // https://videojs.org/docs/framework/html/reference/api/player-store
      return this.$refs.player?.store
    },
    play () {
      // store.play() rejects e.g. when the browser blocks playback (NotAllowedError).
      this.getStore()?.play().catch((e: Error) => {
        console.warn(`${this.$options.name}.vue: failed to play the media:`, e)
      })
    },
    pause () {
      this.getStore()?.pause()
    },
    togglePlay () {
      this.isPlaying() ? this.pause() : this.play()
    },
    isPlaying (): boolean {
      const store = this.getStore()
      return Boolean(store) && !store.paused
    }
  }
}

export default mediaPlayerMixin
