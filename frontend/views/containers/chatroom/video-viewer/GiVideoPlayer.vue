<template lang="pug">
.c-gi-video-player(
  :class='rootClasses'
  @click.stop=''
)
  //- Video.js (@videojs/html) custom elements. Every tag used here must be listed in
  //- VIDEOJS_ELEMENTS (@view-utils/videojs.ts). Docs: node_modules/@videojs/html/docs/
  video-player.c-player(ref='player')
    media-container.c-container
      video.c-video-el(
        ref='videoEl'
        playsinline
        @loadedmetadata='onVideoSrcLoaded'
        @play='$emit("play")'
        @pause='$emit("pause")'
        @ended='$emit("ended")'
        @error='$emit("error")'
      )
        source(:src='src' :type='mimeType')

      //- Mouse click on the video toggles play/pause. (On touch devices, a tap shows/hides the controls instead.)
      media-gesture(type='tap' pointer='mouse' action='togglePaused')

      media-play-button.c-play-large(v-if='isDefaultMode')
        i.icon-play

      media-controls
        media-controls-content.c-controls
          media-play-button.c-control-btn.c-play-btn
            i.icon-play.c-when-paused
            i.icon-pause.c-when-playing

          media-time-slider.c-slider.c-time-slider
            media-slider-track.c-slider-track
              media-slider-buffer.c-slider-buffer
              media-slider-fill.c-slider-fill
            media-slider-thumb.c-slider-thumb

          media-time.c-time(v-if='isDefaultMode' type='current')

          media-mute-button.c-control-btn.c-mute-btn
            i.icon-volume-up.c-when-unmuted
            i.icon-volume-mute.c-when-muted

          media-volume-slider.c-slider.c-volume-slider
            media-slider-track.c-slider-track
              media-slider-fill.c-slider-fill
            media-slider-thumb.c-slider-thumb

          media-playback-rate-button.c-control-btn.c-rate-btn(v-if='isDefaultMode')

          media-fullscreen-button.c-control-btn.c-fullscreen-btn(v-if='isDefaultMode')
            i.icon-expand.c-when-not-fullscreen
            i.icon-compress.c-when-fullscreen
</template>

<script>
import './video-player-utils.ts'

export default {
  name: 'GiVideoPlayer',
  props: {
    src: {
      type: String,
      required: true
    },
    mimeType: {
      type: String,
      required: true
    },
    mode: {
      type: String,
      validator: v => ['default', 'simple'].includes(v),
      default: 'default'
    },
    initialTime: {
      type: Number, // Floating point number in seconds
      required: false
    },
    isForVideoModal: {
      type: Boolean,
      default: false
    }
  },
  data () {
    return {
      config: {
        unsubscribeStore: null
      },
      ephemeral: {
        isTallerThanWider: false,
        isFullscreen: false,
        isControlsVisible: false
      }
    }
  },
  computed: {
    isDefaultMode () {
      return this.mode === 'default'
    },
    rootClasses () {
      return {
        'is-taller-than-wider': this.ephemeral.isTallerThanWider,
        'for-video-modal': this.isForVideoModal
      }
    }
  },
  methods: {
    getStore () {
      // The player store that holds the playback state and actions:
      // https://videojs.org/docs/framework/html/reference/api/player-store
      return this.$refs.player?.store
    },
    onVideoSrcLoaded () {
      const intrinsicWidth = this.$refs.videoEl.videoWidth
      const intrinsicHeight = this.$refs.videoEl.videoHeight
      this.ephemeral.isTallerThanWider = intrinsicHeight > intrinsicWidth

      if (this.initialTime > 0) {
        this.getStore()?.seek(this.initialTime)
      }

      this.$emit('load')
    },
    getCurrentTime () {
      return this.getStore()?.currentTime || 0
    },
    pause () {
      this.getStore()?.pause()
    },
    play () {
      // store.play() rejects e.g. when the browser blocks playback (NotAllowedError).
      this.getStore()?.play().catch(e => {
        console.warn('GiVideoPlayer.vue: failed to play the video:', e)
      })
    },
    togglePlay () {
      this.isPlaying() ? this.pause() : this.play()
    },
    isPlaying () {
      const store = this.getStore()
      return Boolean(store) && !store.paused
    },
    initStoreSubscription () {
      const store = this.getStore()
      if (!store) { return }

      this.ephemeral.isFullscreen = store.isFullscreen
      this.ephemeral.isControlsVisible = store.controlsVisible

      this.config.unsubscribeStore = store.subscribe(this.onStoreChange)
    },
    onStoreChange () {
      const store = this.getStore()

      // Check if the fullscreen mode is entered or exited.
      if (store.isFullscreen !== this.ephemeral.isFullscreen) {
        this.$emit(store.isFullscreen ? 'enterfullscreen' : 'exitfullscreen')
        this.ephemeral.isFullscreen = store.isFullscreen
      }

      if (store.controlsVisible !== this.ephemeral.isControlsVisible) {
        this.$emit('controls-visibility-change', store.controlsVisible)
        console.log('!@# controls-visibility-change', store.controlsVisible)
        this.ephemeral.isControlsVisible = store.controlsVisible
      }
    }
  },
  mounted () {
    this.initStoreSubscription()
  },
  beforeDestroy () {
    this.config.unsubscribeStore?.()
    this.config.unsubscribeStore = null
  }
}
</script>

<style lang="scss" scoped>
@import "@assets/style/_variables.scss";

$phone_narrow: 430px;
$controls-color: #fff;
$slider-track-height: 0.3125rem;

// Video.js UI components bring no styles of their own. They expose their state as data-* attributes
// (e.g. [data-paused], [data-muted], [data-fullscreen], [data-visible]) and the slider progress as
// CSS custom properties (--media-slider-fill, --media-slider-buffer).
// (Reference: https://videojs.org/docs/framework/html/guides/build-your-own-skin)

.c-gi-video-player {
  position: relative;
  aspect-ratio: 16/9;

  &.for-video-modal.is-taller-than-wider {
    // If the video is taller than wider, no need to squash it into 16/9 ratio container.
    height: 100%;
  }
}

.c-player {
  display: block;
  width: 100%;
  height: 100%;
}

.c-container {
  position: relative;
  display: block;
  width: 100%;
  height: 100%;
  max-height: 100%;
  overflow: hidden;
  border-radius: inherit;
  background-color: #000;
}

.c-video-el {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: contain;
}

// Video.js hides some controls by itself when the feature isn't available on the device, using the 'hidden' attribute (e.g. volume on iOS).
// Make sure our display rules below don't override it.
[hidden] {
  display: none !important;
}

// Icons inside the buttons, shown per state.
.c-play-btn:not([data-paused]) .c-when-paused,
.c-play-btn[data-paused] .c-when-playing,
.c-mute-btn:not([data-muted]) .c-when-muted,
.c-mute-btn[data-muted] .c-when-unmuted,
.c-fullscreen-btn:not([data-fullscreen]) .c-when-fullscreen,
.c-fullscreen-btn[data-fullscreen] .c-when-not-fullscreen {
  display: none;
}

.c-play-large {
  position: absolute;
  top: 50%;
  left: 50%;
  z-index: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 4rem;
  height: 4rem;
  padding-left: 0.25rem; // optical centering of the play icon
  border-radius: 50%;
  background-color: $primary_0;
  color: $controls-color;
  font-size: 1.25rem;
  cursor: pointer;
  transform: translate(-50%, -50%);

  &:not([data-paused]) {
    display: none;
  }

  &:focus-visible {
    outline: 2px solid $controls-color;
    outline-offset: 2px;
  }
}

.c-controls {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 2;
  display: flex;
  align-items: center;
  column-gap: 0.25rem;
  padding: 1.5rem 0.5rem 0.5rem;
  background: linear-gradient(to top, rgba(0, 0, 0, 0.75), rgba(0, 0, 0, 0));
  color: $controls-color;
  transition: opacity 250ms ease-in-out;

  // Hide the controls while the user is idle, but keep them while one of them has focus.
  &:not([data-visible]):not(:focus-within) {
    opacity: 0;
    pointer-events: none;
  }
}

.c-control-btn {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  min-width: 2rem;
  height: 2rem;
  border-radius: $radius;
  font-size: $size_5;
  cursor: pointer;

  &:hover,
  &:focus-visible {
    background-color: $primary_0;
  }

  &:focus-visible {
    outline: 2px solid $controls-color;
    outline-offset: -2px;
  }
}

.c-rate-btn {
  padding: 0 0.375rem;

  &::after {
    content: attr(data-rate) "\00D7"; // e.g. "1.5×"
  }

  // On narrow screens, give the time slider more room by hiding the less essential playback-rate control.
  @include until($phone_narrow) {
    display: none;
  }
}

.c-time {
  flex-shrink: 0;
  padding: 0 0.25rem;
  font-size: $size_5;
  font-variant-numeric: tabular-nums;
}

// Time slider + volume slider
.c-slider {
  position: relative;
  display: flex;
  align-items: center;
  height: 1.25rem;
  cursor: pointer;
  touch-action: none;
}

.c-time-slider {
  flex-grow: 1;
  min-width: 0;
  margin: 0 0.5rem;
}

.c-volume-slider {
  flex: 0 1 5.625rem;
  min-width: 3.75rem;
  max-width: 5.625rem;
  margin: 0 0.3125rem;

  @include phone {
    min-width: 0;
    max-width: 3.75rem;
  }
}

.c-slider-track {
  position: relative;
  width: 100%;
  height: $slider-track-height;
  border-radius: calc(#{$slider-track-height} / 2);
  background-color: rgba(255, 255, 255, 0.25);
}

.c-slider-buffer,
.c-slider-fill {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 0;
  border-radius: inherit;
}

.c-slider-buffer {
  width: var(--media-slider-buffer);
  background-color: rgba(255, 255, 255, 0.25);
}

.c-slider-fill {
  width: var(--media-slider-fill);
  background-color: $primary_0;
}

.c-slider-thumb {
  position: absolute;
  left: var(--media-slider-fill);
  width: 0.8125rem;
  height: 0.8125rem;
  border-radius: 50%;
  background-color: $controls-color;
  box-shadow: 0 1px 1px rgba(35, 40, 47, 0.15), 0 0 0 1px rgba(35, 40, 47, 0.2);
  transform: translateX(-50%);

  &:focus-visible {
    outline: 2px solid $primary_0;
    outline-offset: 2px;
  }
}
</style>
