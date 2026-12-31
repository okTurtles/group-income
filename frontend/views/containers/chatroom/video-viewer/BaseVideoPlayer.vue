<template lang="pug">
.c-base-video-player(
  :class='rootClasses'
  @click.stop=''
)
  video-player.c-player(ref='player')
    media-container.c-container
      video.c-video-el(
        ref='mediaEl'
        playsinline
        @loadedmetadata='onVideoSrcLoaded'
        @play='$emit("play")'
        @pause='$emit("pause")'
        @ended='$emit("ended")'
        @error='$emit("error")'
        @volumechange='saveSettings(["volume", "muted"])'
        @ratechange='saveSettings(["playbackRate"])'
      )
        source(:src='src' :type='mimeType' @error='$emit("error")')

      //- Mouse click on the video toggles play/pause. (On touch devices, a tap shows/hides the controls instead.)
      media-gesture(type='tap' pointer='mouse' action='togglePaused')
      media-gesture(v-if='isDefaultMode' type='doubletap' pointer='mouse' action='toggleFullscreen')

      media-hotkey(
        v-for='hotkey in hotkeys'
        :key='hotkey.keys'
        :keys='hotkey.keys'
        :action='hotkey.action'
        :value='hotkey.value'
        :target='isForVideoModal ? "document" : "player"'
      )

      media-play-button.c-play-large(v-if='isDefaultMode')
        i.icon-play

      media-controls
        media-controls-content.c-controls
          media-play-button.c-control-btn.c-play-btn
            i.icon-play.c-when-paused
            i.icon-pause.c-when-playing

          media-time-slider.c-slider.c-time-slider(@keydown.space.prevent='onSliderSpaceKeydown')
            media-slider-track.c-slider-track
              media-slider-buffer.c-slider-buffer
              media-slider-fill.c-slider-fill
            media-slider-thumb.c-slider-thumb
            media-slider-value.c-slider-value(type='pointer')

          media-time.c-time(v-if='isDefaultMode' type='current')

          media-mute-button.c-control-btn.c-mute-btn
            i.icon-volume-up.c-when-unmuted
            i.icon-volume-mute.c-when-muted

          media-volume-slider.c-slider.c-volume-slider(@keydown.space.prevent='onSliderSpaceKeydown')
            media-slider-track.c-slider-track
              media-slider-fill.c-slider-fill
            media-slider-thumb.c-slider-thumb

          template(v-if='isDefaultMode')
            //- 'commandfor' makes the button open the menu below, instead of cycling through the rates.
            media-playback-rate-button.c-control-btn.c-rate-btn(:commandfor='config.rateMenuId')
            media-menu.c-rate-menu(
              :id='config.rateMenuId'
              side='top'
              align='end'
              @keydown.capture='onRateMenuKeydown'
            )
              media-menu-content.c-rate-menu-content
                //- Video.js generates a <media-menu-radio-item> for each rate.
                media-playback-rate-radio-group(
                  rates='0.5 0.75 1 1.25 1.5 1.75 2 4'
                  :formatRate.prop='formatRate'
                )

          media-fullscreen-button.c-control-btn.c-fullscreen-btn(v-if='isDefaultMode')
            i.icon-expand.c-when-not-fullscreen
            i.icon-compress.c-when-fullscreen
</template>

<script>
import './video-player-elements.ts'
import { L } from '@common/common.js'
import mediaPlayerMixin from '@view-utils/mediaPlayerMixin.ts'
import { randomHexString } from 'turtledash'

export default {
  name: 'BaseVideoPlayer',
  emits: ['ended', 'error', 'load', 'pause', 'play'],
  mixins: [mediaPlayerMixin],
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
        rateMenuId: `rate-menu-${randomHexString(10)}` // must be unique, since the rate button finds its menu by id.
      },
      ephemeral: {
        isPortrait: false
      }
    }
  },
  computed: {
    isDefaultMode () {
      return this.mode === 'default'
    },
    rootClasses () {
      return {
        'is-portrait': this.ephemeral.isPortrait,
        'for-video-modal': this.isForVideoModal
      }
    },
    hotkeys () {
      return [
        { keys: 'Space', action: 'togglePaused' },
        { keys: 'm', action: 'toggleMuted' },
        this.isDefaultMode && { keys: 'f', action: 'toggleFullscreen' },
        { keys: 'ArrowRight', action: 'seekStep', value: 10 }, // in seconds
        { keys: 'ArrowLeft', action: 'seekStep', value: -10 },
        { keys: 'ArrowUp', action: 'volumeStep', value: 0.1 },
        { keys: 'ArrowDown', action: 'volumeStep', value: -0.1 }
      ].filter(Boolean)
    }
  },
  methods: {
    onVideoSrcLoaded () {
      const intrinsicWidth = this.$refs.mediaEl.videoWidth
      const intrinsicHeight = this.$refs.mediaEl.videoHeight
      this.ephemeral.isPortrait = intrinsicHeight > intrinsicWidth

      if (this.initialTime > 0) {
        this.getStore()?.seek(this.initialTime)
      }

      this.$emit('load')
    },
    formatRate (rate) {
      return rate === 1 ? L('Normal') : `${rate}\u00D7` // e.g. "1.5×"
    },
    onSliderSpaceKeydown (e) {
      // Video.js ignores the 'Space' hotkey while a slider is focused, and clicking a slider focuses it.
      // Without this, 'Space' would stop working after e.g. clicking on the time slider.
      if (!e.repeat) {
        this.togglePlay()
      }
    },
    onRateMenuKeydown (e) {
      // This is a bug-fix for below two:
      // - 'Esc' key closes the menu. But then it goes on to close the modal as well.
      // - 'Space' key selects the menu item and then closes the menu. But then it re-opens the menu again.
      if (['Escape', ' '].includes(e.key)) {
        window.addEventListener('keyup', e => e.stopPropagation(), { capture: true, once: true })
      }
    },
    getCurrentTime () {
      return this.getStore()?.currentTime || 0
    }
  },
  mounted () {
    // Only the default mode has the playback-rate menu. Without it, the user couldn't change the restored rate back.
    if (this.isDefaultMode) {
      this.restoreSettings(['playbackRate'])
    }
  }
}
</script>

<style lang="scss" scoped>
@import "@assets/style/_variables.scss";
@import "@assets/style/components/_media-player.scss";

$phone_narrow: 430px;

// Styles shared with BaseAudioPlayer.vue (Reference: @assets/style/components/_media-player.scss)
@include media-player-common;

.c-base-video-player {
  @include video-player-theme;
  position: relative;
  aspect-ratio: 16/9;

  &.for-video-modal.is-portrait {
    // If the video is taller than wider, no need to squash it into 16/9 ratio container.
    height: 100%;
  }
}

.c-player {
  display: block;
  width: 100%;
  height: 100%;
  border-radius: inherit;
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
    outline-offset: 3px;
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

  // Hide the controls while the user is idle, but keep them while one of them has keyboard focus.
  &:not([data-visible]):not(:has(:focus-visible)) {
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
    outline: 1px solid var(--player-controls-text-color);
    outline-offset: 2px;
  }
}

.c-rate-btn {
  padding: 0 0.375rem;
  margin-left: 0.25rem;

  &::after {
    content: attr(data-rate) "\00D7"; // e.g. "1.5×"
  }

  &[aria-expanded="true"] {
    background-color: var(--player-feature-color);
  }

  // On narrow screens, give the time slider more room by hiding the less essential playback-rate control.
  @include until($phone_narrow) {
    display: none;
  }
}

.c-rate-menu {
  --media-menu-side-offset: 0.5rem;
  transform: translateY(-0.5rem);
  box-sizing: border-box;
  min-width: 8rem;
  max-height: var(--media-menu-available-height);
  padding: 0.375rem;
  overflow-y: auto;
  border: none;
  border-radius: $radius-large;
  background-color: $background_0;
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.3);
  color: $text_0;
  font-size: $size_5;
  font-family: inherit;

  &:not([data-open]) {
    display: none;
  }

  @include if-forced-color-mode {
    border: 1px solid $text_0;
  }
}

.c-rate-menu-content {
  display: block;
  outline: none;
}

// The items (<media-menu-radio-item>) are created by Video.js, not by our template, so they need :deep().
.c-rate-menu :deep([role="menuitemradio"]) {
  display: flex;
  align-items: center;
  column-gap: 0.5rem;
  height: 2rem;
  padding: 0 0.5rem;
  border-radius: $radius;
  outline: none;
  cursor: pointer;

  // Radio dot
  &::before {
    content: "";
    flex-shrink: 0;
    box-sizing: border-box;
    width: 1rem;
    height: 1rem;
    border: 1px solid currentColor;
    border-radius: 50%;
  }

  &[aria-checked="true"]::before {
    border: 0.3125rem solid var(--player-feature-color);
    background-color: $background_0;
  }

  // Set by Video.js on the item that is hovered, or focused with the arrow keys.
  &[data-highlighted] {
    background-color: var(--player-feature-color);
    color: $background_0;

    &[aria-checked="true"]::before {
      box-shadow: 0 0 0 1px $background_0;
    }

    @include if-forced-color-mode {
      outline: 2px solid $text_0;
      outline-offset: -2px;
    }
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

.c-fullscreen-btn:not([data-fullscreen]) .c-when-fullscreen,
.c-fullscreen-btn[data-fullscreen] .c-when-not-fullscreen {
  display: none;
}
</style>
