// Shared playback logic for BaseVideoPlayer.vue and BaseAudioPlayer.vue, which both wrap
// a Video.js (@videojs/html) <video-player>/<audio-player> element referenced as $refs.player.

const mediaPlayerMixin = {
  methods: {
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
