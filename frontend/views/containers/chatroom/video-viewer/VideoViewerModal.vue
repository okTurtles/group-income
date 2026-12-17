<template lang="pug">
//- Focus moves into the modal when it opens (v-focus), so that the focus trap (keydownHandler) can keep it inside.
.c-video-viewer-modal(
  role='dialog'
  tabindex='-1'
  :aria-label='L("Video viewer")'
  v-focus=''
  @click.stop='onModalBackgroundClick'
)
  .c-video-viewer-content(
    :class='{ "nav-buttons-hidden": ephemeral.hideCtas.navButtons }'
    @mouseenter='onMouseEnter'
    @mouseleave='onMouseLeave'
  )
    header.c-modal-header(:class='{ "is-hidden": ephemeral.hideCtas.header }')
      template(v-if='currentVideo')
        avatar-user.c-avatar(
          v-if='currentVideo.ownerID'
          :contractID='currentVideo.ownerID'
          size='sm'
        )

        .media-data
          .name.has-ellipsis {{ displayName }}
          .filename-and-size
            .filename.has-ellipsis {{ currentVideo.name }}
            .file-size {{ displayFilesize(currentVideo.size) }}

      button.is-icon-small.c-close-btn(
        type='button'
        @click.stop='close'
      )
        i.icon-times

    section.c-video-viewer-body
      .c-video-viewer-body-inner(v-if='currentVideo')
        .c-unsupported-video-message(v-if='!isCurrentVideoSupported')
          .c-video-warning-inner
            i.icon-exclamation-triangle
            i18n This video format is not supported by your browser. Please use a different browser to view it.

        base-video-player.c-video-player(
          v-else
          ref='videoPlayer'
          :key='currentVideo.videoUrl'
          :src='currentVideo.videoUrl'
          :mimeType='currentVideo.mimeType'
          :initialTime='ephemeral.currentIndex === initialIndex ? initialTime : undefined'
          :isForVideoModal='true'
          @play='onVideoPlay'
          @pause='onVideoPause'
        )

      button.is-icon.c-video-nav-btn.is-prev(
        v-if='showPrevButton'
        @click='selectPrevVideo'
        title='L("Previous video")'
        aria-label='L("Previous video")'
        type='button'
      )
        i.icon-chevron-left

      button.is-icon.c-video-nav-btn.is-next(
        v-if='showNextButton'
        @click='selectNextVideo'
        title='L("Next video")'
        aria-label='L("Next video")'
        type='button'
      )
        i.icon-chevron-right
</template>

<script>
import { mapGetters } from 'vuex'
import sbp from '@sbp/sbp'
import { CLOSE_MODAL } from '@utils/events.js'
import AvatarUser from '@components/AvatarUser.vue'
import BaseVideoPlayer from '@containers/chatroom/video-viewer/BaseVideoPlayer.vue'
import trapFocus from '@utils/trapFocus.ts'
import { formatBytesDecimal, checkBrowserVideoMimeTypeSupport } from '@view-utils/filters.ts'

export default {
  name: 'VideoViewerModal',
  mixins: [trapFocus],
  components: {
    AvatarUser,
    BaseVideoPlayer
  },
  props: {
    videos: Array,
    initialIndex: {
      type: Number,
      required: false,
      default: 0
    },
    canDelete: {
      type: Boolean,
      default: false
    },
    deleting: {
      type: Boolean,
      default: false
    },
    initialTime: {
      type: Number,
      required: false
    }
  },
  data () {
    return {
      ephemeral: {
        videosToShow: [],
        currentIndex: 0,
        hideCtas: {
          header: false,
          navButtons: false
        },
        hideCta: false
      },
      matchMedia: {
        handler: null,
        isDesktop: false
      }
    }
  },
  computed: {
    ...mapGetters([
      'globalProfile',
      'usernameFromID'
    ]),
    currentVideo () {
      return this.ephemeral.videosToShow[this.ephemeral.currentIndex]
    },
    isCurrentVideoSupported () {
      return this.currentVideo && checkBrowserVideoMimeTypeSupport(this.currentVideo.mimeType)
    },
    displayName () {
      if (!this.currentVideo) {
        return ''
      }

      const contractID = this.currentVideo.ownerID
      return this.globalProfile(contractID)?.displayName ||
        this.usernameFromID(contractID)
    },
    showPrevButton () {
      const len = this.ephemeral.videosToShow.length
      return len > 1 && this.ephemeral.currentIndex > 0
    },
    showNextButton () {
      const len = this.ephemeral.videosToShow.length
      return len > 1 && this.ephemeral.currentIndex < len - 1
    }
  },
  methods: {
    displayFilesize (size) {
      return `(${formatBytesDecimal(size)})`
    },
    close () {
      sbp('okTurtles.events/emit', CLOSE_MODAL, 'VideoViewerModal')
    },
    initMatchMedia () {
      this.matchMedia.handler = window.matchMedia('(min-width: 769px) and (hover: hover) and (pointer: fine)')
      this.matchMedia.handler.onchange = (e) => {
        this.matchMedia.isDesktop = e.matches
      }
      this.matchMedia.isDesktop = this.matchMedia.handler.matches
    },
    onMouseEnter () {
      this.ephemeral.hideCtas.header = false
      this.ephemeral.hideCtas.navButtons = false
    },
    onVideoPlay () {
      if (this.matchMedia.isDesktop) {
        this.ephemeral.hideCtas.header = true
      }
      this.ephemeral.hideCtas.navButtons = true
    },
    onVideoPause () {
      this.ephemeral.hideCtas.header = false
      this.ephemeral.hideCtas.navButtons = false
    },
    onMouseLeave () {
      if (this.matchMedia.isDesktop && this.$refs.videoPlayer?.isPlaying()) {
        this.ephemeral.hideCtas.header = true
        this.ephemeral.hideCtas.navButtons = true
      }
    },
    selectNextVideo () {
      if (this.ephemeral.currentIndex < this.ephemeral.videosToShow.length - 1) {
        this.ephemeral.currentIndex += 1
      }
    },
    selectPrevVideo () {
      if (this.ephemeral.currentIndex > 0) {
        this.ephemeral.currentIndex -= 1
      }
    },
    keydownHandler (e) {
      this.trapFocus(e)

      // Pressing Space on a focused button (e.g. the player's own play/mute buttons, or the close button) already activates that button.
      // So only toggle play/pause when the focus isn't on a button.
      const isOnButton = Boolean(e.target.closest?.('button, [role="button"]'))

      // e.repeat: ignore the repeated keydown events fired while the key is held down.
      if (e.code === 'Space' && !e.repeat && !isOnButton) {
        e.preventDefault()
        this.$refs.videoPlayer?.togglePlay()
      }
    },
    onModalBackgroundClick (e) {
      if (!e.target?.closest?.('c-video-viewer-content')) {
        this.close()
      }
    }
  },
  created () {
    if (!Array.isArray(this.videos)) {
      this.$nextTick(() => this.close())
    } else {
      this.ephemeral.currentIndex = this.initialIndex || 0
      this.ephemeral.videosToShow = this.videos

      this.initMatchMedia()
    }
  },
  mounted () {
    document.addEventListener('keydown', this.keydownHandler)
  },
  beforeDestroy () {
    if (this.matchMedia.handler) {
      this.matchMedia.handler.onchange = null
    }
    document.removeEventListener('keydown', this.keydownHandler)
  }
}
</script>

<style lang="scss" scoped>
@import "@assets/style/_variables.scss";
@import "@assets/style/components/_media-viewer_utils.scss";

.c-video-viewer-modal {
  @include media-viewer-modal-container($zindex-media-viewer);
  display: flex;
  flex-direction: column;

  &:focus {
    // The modal itself receives focus only programmatically (v-focus), so no focus ring is needed on it.
    outline: none;
  }

  .is-dark-theme & {
    --viewer-bg-color: var(--general_2);
  }

  @include from($tablet) {
    display: block;
  }
}

.c-video-viewer-content {
  @include media-viewer-modal-content;
  background-color: var(--viewer-bg-color);
  display: flex;
  flex-direction: column;
  align-items: stretch;
  justify-content: center;
  flex-grow: 1;

  @include from($tablet) {
    display: block;
    width: 92.5vw;
    height: auto;
    max-height: 90vh;
    max-width: 68rem;
    border-radius: 0.375rem;
  }

  @include if-forced-color-mode {
    border: 1px solid $text_0;
  }
}

.c-modal-header {
  @include media-viewer-modal-header;
  position: absolute;
  transition: transform 350ms ease-in-out;
  flex-shrink: 0;

  &::after {
    background: linear-gradient(rgba(0, 0, 0, 0.7490196078) 10%, rgba(0, 0, 0, 0));
    height: 120%;
  }

  &.is-hidden:not(:focus-within) {
    transform: translateY(-200%);
  }
}

button.c-close-btn {
  position: absolute;
  right: 0.75rem;
  top: 1rem;
  background-color: $general_1;
  color: $text_0;
}

.c-video-viewer-body {
  position: relative;
  width: 100%;
  flex-grow: 1;
  max-height: 100%;
  min-height: 0;
}

.c-video-viewer-body-inner {
  position: relative;
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: stretch;
  justify-content: center;

  @include from($tablet) {
    display: block;
    aspect-ratio: 16/9;
    flex-grow: unset;
  }
}

.c-video-player,
.c-unsupported-video-message {
  display: block;
  width: 100%;
  max-height: 100%;
  aspect-ratio: 16/9;
}

.c-unsupported-video-message {
  display: flex;
  align-items: center;
  justify-content: center;

  .c-video-warning-inner {
    position: relative;
    display: flex;
    flex-direction: column;
    align-items: center;
    max-width: 32rem;
    padding: 0 2rem;
    color: $warning_0;
    row-gap: 0.5rem;
    margin-top: -2rem;
    text-align: center;

    i {
      display: inline-block;
      font-size: $size_1;
    }

    @include desktop {
      padding: 0;
    }
  }
}

button.c-video-nav-btn {
  @include media-viewer-navigation-btn;
  transition:
    opacity 350ms ease-in-out,
    box-shadow 150ms ease-in-out;

  .nav-buttons-hidden & {
    opacity: 0;
    pointer-events: none;
  }

  &.is-prev {
    left: 1.5rem;
  }

  &.is-next {
    right: 1.5rem;
  }

  &:hover,
  &:focus {
    box-shadow: 0 0 0 2px var(--viewer-cta-box-shadow-color);
  }

  @include phone {
    width: 2rem;
    height: 2rem;
    font-size: 0.75rem;

    &.is-prev {
      left: 0.75rem;
    }

    &.is-next {
      right: 0.75rem;
    }
  }
}
</style>
