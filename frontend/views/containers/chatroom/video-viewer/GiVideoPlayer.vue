<template lang="pug">
.c-gi-video-player(
  :class='rootClasses'
  @click.stop=''
)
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
        @waiting='onMediaWaiting'
        @canplay='onMediaCanPlay'
        @seeked='onMediaCanPlay'
        @playing='onMediaCanPlay'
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
            media-slider-value.c-slider-value(type='pointer')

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
      ephemeral: {
        isTallerThanWider: false,
        isLoading: false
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
        'for-video-modal': this.isForVideoModal,
        'is-loading': this.ephemeral.isLoading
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
    onMediaWaiting () {
      // Playback stopped because the next data isn't available yet. (Shows the loading stripes on the time slider.)
      this.ephemeral.isLoading = true
    },
    onMediaCanPlay () {
      this.ephemeral.isLoading = false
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
    }
  }
}
</script>

<style lang="scss" scoped>
@import "@assets/style/_variables.scss";
@import "@assets/style/components/_gi-media-player.scss";

$phone_narrow: 430px;

// Styles shared with GiAudioPlayer.vue (Reference: @assets/style/components/_gi-media-player.scss)
@include gi-player-common;
@include gi-player-slider;
@include gi-player-slider-tooltip;

.c-gi-video-player {
  @include gi-video-player-theme;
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
  background-color: var(--player-container-bg-color);
}

.c-video-el {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: contain;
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
  background-color: var(--player-feature-color);
  color: var(--player-controls-text-color);
  font-size: 1.25rem;
  cursor: pointer;
  transform: translate(-50%, -50%);

  &:not([data-paused]) {
    display: none;
  }

  &:focus-visible {
    outline: 2px solid var(--player-controls-text-color);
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
  background: var(--player-controls-bg);
  color: var(--player-controls-text-color);
  transition: opacity 250ms ease-in-out;

  // Hide the controls while the user is idle, but keep them while one of them has focus.
  &:not([data-visible]):not(:focus-within) {
    opacity: 0;
    pointer-events: none;
  }
}

.c-control-btn {
  &:hover,
  &:focus-visible {
    background-color: var(--player-feature-color);
  }

  &:focus-visible {
    outline: 2px solid var(--player-controls-text-color);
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
</style>
