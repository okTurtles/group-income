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
        @playing='$emit("playing")'
        @ended='$emit("ended")'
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
@import "@assets/style/components/_media-viewer_utils.scss";

$slider-track-height: 0.3125rem;
$slider-thumb-size: 0.8125rem;
$minimal-slider-track-height: 0.25rem;
$minimal-slider-thumb-size: 0.625rem;

// Video.js UI components bring no styles of their own. They expose their state as data-* attributes
// (e.g. [data-paused], [data-muted], [data-disabled]) and the slider progress as
// CSS custom properties (--media-slider-fill, --media-slider-buffer).
// (Reference: https://videojs.org/docs/framework/html/guides/build-your-own-skin)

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

// Video.js hides some controls by itself when the feature isn't available on the device, using the 'hidden' attribute (e.g. volume on iOS).
// Make sure our display rules below don't override it.
[hidden] {
  display: none !important;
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
    outline: none;
    background-color: var(--player-control-hover-bg-color);
    color: var(--player-control-hover-text-color);
  }
}

.c-time {
  flex-shrink: 0;
  padding: 0 0.25rem;
  font-size: $size_5;
  font-variant-numeric: tabular-nums;

  .is-minimal & {
    color: $text_1;
  }
}

// Time slider + volume slider
.c-slider {
  position: relative;
  display: flex;
  align-items: center;
  height: 1.25rem;
  cursor: pointer;
  touch-action: none;

  &[data-disabled] {
    cursor: default;
    pointer-events: none;
  }
}

.c-time-slider {
  flex-grow: 1;
  min-width: 0;
  margin: 0 0.5rem;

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
  position: relative;
  width: 100%;
  height: $slider-track-height;
  border-radius: calc(#{$slider-track-height} / 2);
  background-color: var(--player-slider-track-bg-color);

  .is-minimal & {
    height: $minimal-slider-track-height;
    border-radius: calc(#{$minimal-slider-track-height} / 2);
  }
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
  background-color: var(--player-slider-track-bg-color);
}

.c-slider-fill {
  width: var(--media-slider-fill);
  background-color: var(--player-feature-color);
}

.c-slider-thumb {
  position: absolute;
  left: var(--media-slider-fill);
  width: $slider-thumb-size;
  height: $slider-thumb-size;
  border-radius: 50%;
  background-color: var(--player-slider-thumb-bg-color);
  box-shadow: var(--player-slider-thumb-shadow);
  transform: translateX(-50%);

  &:focus-visible {
    outline: 2px solid var(--player-feature-color);
    outline-offset: 2px;
  }

  .is-minimal & {
    width: $minimal-slider-thumb-size;
    height: $minimal-slider-thumb-size;
  }
}

.c-mute-btn i {
  font-size: 1.2em;
}

.c-slider-value {
  position: absolute;
  bottom: 100%;
  left: var(--media-slider-pointer);
  z-index: 3;
  margin-bottom: 0.625rem;
  padding: 0.3125rem 0.5rem;
  border-radius: $radius-large;
  background-color: var(--player-tooltip-bg-color);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.15);
  color: var(--player-tooltip-text-color);
  font-size: $size_5;
  line-height: 1.3;
  white-space: nowrap;
  pointer-events: none;
  opacity: 0;
  transform: translate(-50%, 0.625rem) scale(0.8);
  transform-origin: 50% 100%;
  transition: transform 200ms ease 100ms, opacity 200ms ease 100ms;

  // Tooltip arrow
  &::before {
    content: "";
    position: absolute;
    bottom: -4px;
    left: 50%;
    border-top: 4px solid var(--player-tooltip-bg-color);
    border-right: 4px solid transparent;
    border-left: 4px solid transparent;
    transform: translateX(-50%);
  }

  .c-time-slider[data-pointing] &,
  .c-time-slider[data-dragging] & {
    opacity: 1;
    transform: translate(-50%, 0) scale(1);
  }
}

// Icons inside the buttons are toggled by the data-* attributes (e.g. [data-paused]) which are internally set by Video.js.
.c-play-btn:not([data-paused]) .c-when-paused,
.c-play-btn[data-paused] .c-when-playing,
.c-mute-btn:not([data-muted]) .c-when-muted,
.c-mute-btn[data-muted] .c-when-unmuted {
  display: none;
}
</style>
