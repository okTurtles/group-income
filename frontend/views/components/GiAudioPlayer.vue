<template lang="pug">
.c-gi-audio-player(:class='rootClasses')
  audio-player.c-player(ref='player')
    media-container.c-container
      audio(
        ref='audioEl'
        playsinline
        :autoplay='autoPlay'
        @loadedmetadata='onAudioSrcLoaded'
        @error='onAudioError'
        @play='onAudioPlay'
        @pause='$emit("pause")'
        @playing='onAudioPlaying'
        @ended='$emit("ended")'
        @waiting='onMediaWaiting'
        @canplay='onMediaCanPlay'
        @seeked='onMediaCanPlay'
      )
        source(:src='src' :type='mimeType' @error='onAudioError')

      .c-controls
        media-play-button.c-control-btn.c-play-btn(v-if='!hideDefaultPlayButton')
          i.icon-play.c-when-paused
          i.icon-pause.c-when-playing

        media-time-slider.c-slider.c-time-slider(:disabled.prop='isUnplayable')
          media-slider-track.c-slider-track
            media-slider-buffer.c-slider-buffer
            media-slider-fill.c-slider-fill
          media-slider-thumb.c-slider-thumb
          media-slider-value.c-slider-value(type='pointer')

        template(v-if='!isUnplayable')
          media-time.c-time(v-if='ephemeral.hasStarted' type='remaining')
          media-time.c-time(v-else type='duration')

        template(v-if='!isMinimalMode')
          media-mute-button.c-control-btn.c-mute-btn
            i.icon-volume-up.c-when-unmuted
            i.icon-volume-mute.c-when-muted

          media-volume-slider.c-slider.c-volume-slider
            media-slider-track.c-slider-track
              media-slider-fill.c-slider-fill
            media-slider-thumb.c-slider-thumb
</template>

<script>
import './audio-player-utils.ts'
import { measureAudioDuration } from '@containers/chatroom/voice-recording/voice-recording-utils.ts'
import { isFirefox } from '@view-utils/filters.ts'

export default {
  name: 'GiAudioPlayer',
  props: {
    src: {
      type: String,
      required: false
    },
    mimeType: {
      type: String,
      required: false
    },
    autoPlay: {
      type: Boolean,
      default: false
    },
    mode: {
      type: String,
      validator: v => ['default', 'minimal'].includes(v), // 'minimal' mode is intended for use in send area
      default: 'default'
    },
    disabled: {
      type: Boolean,
      default: false
    },
    hideDefaultPlayButton: {
      type: Boolean,
      default: false
    }
  },
  data () {
    return {
      ephemeral: {
        hasStarted: false,
        isLoading: false,
        isMeasuringDuration: false,
        isDestroyed: false
      }
    }
  },
  computed: {
    isMinimalMode () {
      return this.mode === 'minimal'
    },
    isUnplayable () {
      return this.disabled || this.ephemeral.isMeasuringDuration
    },
    rootClasses () {
      return {
        'is-unplayable': this.isUnplayable,
        'is-loading': this.ephemeral.isLoading,
        'is-minimal': this.isMinimalMode
      }
    }
  },
  methods: {
    getStore () {
      // The player store that holds the playback state and actions:
      // https://videojs.org/docs/framework/html/reference/api/player-store
      return this.$refs.player?.store
    },
    async onAudioSrcLoaded (e) {
      // Resolving a Firefox specific issue #3150 which is:
      // Firefox reports a wrong duration (very small values such as 0.00067s) for audio files it can't measure,
      // which leads to a UI bug in the audio player.
      //
      // As a workaround, we choose a reasonably small threshold value and
      // treat anything below this value as an incorrect browser-reported duration.
      // Then we use AudioContext.decodeAudioData() API to compute the duration of the audio file.
      const MIN_BELIEVABLE_DURATION = 0.1
      const audioEl = e.target

      if (!isFirefox() || audioEl.duration >= MIN_BELIEVABLE_DURATION) {
        this.$emit('audio-metadata-loaded')
        return
      }

      this.ephemeral.isMeasuringDuration = true
      const measuredDuration = await measureAudioDuration(audioEl.currentSrc)
      this.ephemeral.isMeasuringDuration = false
      if (this.ephemeral.isDestroyed) { return }

      // Video.js reads audioEl.duration whenever the 'durationchange' event fires (for its displayed duration,
      // the time slider and the seek limit). So override the element's duration with the measured value and fire the event.
      if (measuredDuration) {
        // NOTE: Why using audioEl.duration instead below doesn't work?:
        // 'duration' is not a plain field on an element but a read-only getter defined on HTMLMediaElement.prototype and
        // 'audioEl.duration = 12.3' is simply ignored. Using Object.defineProperty(), we adds 'duration' as an own property of the element.
        // so that audioEl.duration referenced by video.js store returns the value we measure here.
        Object.defineProperty(audioEl, 'duration', { configurable: true, get: () => measuredDuration })
        audioEl.dispatchEvent(new Event('durationchange'))
      }

      this.$emit('audio-metadata-loaded')
    },
    onAudioError (e) {
      // GiAudioPlayer.vue can still be used in the UI when src prop isn't passed yet.
      // If the error is caused by this missing src, just ignore it.
      if (!this.src) { return }
      console.error('GiAudioPlayer.vue caught error:', e.target?.error || e)
      this.$emit('audio-load-failed', e)
    },
    onMediaWaiting () {
      // Playback stopped because the next data isn't available yet. (Shows the loading stripes on the time slider.)
      this.ephemeral.isLoading = true
    },
    onMediaCanPlay () {
      this.ephemeral.isLoading = false
    },
    onAudioPlaying () {
      this.ephemeral.isLoading = false
      this.$emit('playing')
    },
    onAudioPlay () {
      this.ephemeral.hasStarted = true
      this.$emit('play')
    },
    play () {
      // store.play() rejects e.g. when the browser blocks playback (NotAllowedError).
      this.getStore()?.play().catch(e => {
        console.warn('GiAudioPlayer.vue: failed to play the audio:', e)
      })
    },
    pause () {
      this.getStore()?.pause()
    },
    togglePlay () {
      this.isPlaying() ? this.pause() : this.play()
    },
    isPlaying () {
      const store = this.getStore()
      return Boolean(store) && !store.paused
    },
    reset () {
      // Stops the playback and moves the playhead back to the start.
      this.pause()
      this.getStore()?.seek(0)
      this.ephemeral.hasStarted = false
    }
  },
  beforeDestroy () {
    this.ephemeral.isDestroyed = true
  }
}
</script>

<style lang="scss" scoped>
@import "@assets/style/_variables.scss";
@import "@assets/style/components/_gi-media-player.scss";

$minimal-slider-track-height: 0.25rem;
$minimal-slider-thumb-size: 0.625rem;

// Styles shared with GiVideoPlayer.vue (Reference: @assets/style/components/_gi-media-player.scss)
@include gi-player-common;
@include gi-player-slider;
@include gi-player-slider-tooltip;

.c-gi-audio-player {
  @include gi-audio-player-theme;
  position: relative;
  width: 100%;
  min-width: 12.5rem;
  height: auto;

  &.is-minimal {
    min-width: 0;
  }
}

.c-player,
.c-container {
  display: block;
  width: 100%;
}

.c-controls {
  display: flex;
  align-items: center;
  column-gap: 0.25rem;
  border: 1px solid var(--player-controls-bg);
  border-radius: $radius-large;
  background: var(--player-controls-bg);
  color: var(--player-controls-text-color);
}

.c-control-btn {
  &:hover,
  &:focus-visible {
    outline: none;
    background-color: var(--player-control-hover-bg-color);
    color: var(--player-control-hover-text-color);
  }
}

.c-time {
  .is-minimal & {
    color: $text_1;
  }
}

.c-time-slider {
  .is-minimal & {
    margin-left: calc(#{$minimal-slider-thumb-size} / 2);
  }
}

.c-volume-slider {
  flex: 0 1 3.75rem;
  min-width: 0;
  max-width: 3.75rem;
  margin: 0 0.3125rem;

  @include tablet {
    flex-basis: 4.375rem;
    max-width: 4.375rem;
  }
}

.c-slider-track {
  .is-minimal & {
    height: $minimal-slider-track-height;
    border-radius: calc(#{$minimal-slider-track-height} / 2);
  }
}

.c-slider-thumb {
  .is-minimal & {
    width: $minimal-slider-thumb-size;
    height: $minimal-slider-thumb-size;
  }
}
</style>
