<template lang='pug'>
.c-attachment-container(ref='container' :class='{ "is-for-download": isForDownload }')

  // Displaying attachments as part of message
  template(v-if='isForDownload')
    .c-non-media-card-container(v-if='hasAttachmentType(config.CHATROOM_ATTACHMENT_TYPES.NON_MEDIA)')
      attachment-download-item(
        v-for='(entry, entryIndex) in sortedAttachments[config.CHATROOM_ATTACHMENT_TYPES.NON_MEDIA]'
        :key='getAttachmentId(entry)'
        :attachment='entry'
        :variant='variant'
        :canDelete='canDelete'
        :isDownloading='ephemeral.downloadInProgress.includes(getAttachmentId(entry))'
        @download='downloadAttachment(entry)'
        @delete='deleteAttachment({ index: entryIndex, type: config.CHATROOM_ATTACHMENT_TYPES.NON_MEDIA })'
      )

    .c-image-card-container(v-if='hasAttachmentType(config.CHATROOM_ATTACHMENT_TYPES.IMAGE)')
      attachment-download-item(
        v-for='(entry, entryIndex) in sortedAttachments[config.CHATROOM_ATTACHMENT_TYPES.IMAGE]'
        :key='getAttachmentId(entry)'
        :attachment='entry'
        :variant='variant'
        :canDelete='canDelete'
        :mediaObjectURL='mediaObjectURLList.image[entryIndex]'
        :isDownloading='ephemeral.downloadInProgress.includes(getAttachmentId(entry))'
        @download='downloadAttachment(entry, mediaObjectURLList.image[entryIndex])'
        @delete='deleteAttachment({ index: entryIndex, type: config.CHATROOM_ATTACHMENT_TYPES.IMAGE })'
      )

    .c-audio-card-container(v-if='hasAttachmentType(config.CHATROOM_ATTACHMENT_TYPES.AUDIO)')
      attachment-download-item(
        v-for='(entry, entryIndex) in sortedAttachments[config.CHATROOM_ATTACHMENT_TYPES.AUDIO]'
        :key='getAttachmentId(entry)'
        :attachment='entry'
        :variant='variant'
        :canDelete='canDelete'
        :mediaObjectURL='mediaObjectURLList.audio[entryIndex]'
        :isDownloading='ephemeral.downloadInProgress.includes(getAttachmentId(entry))'
        @download='downloadAttachment(entry, mediaObjectURLList.audio[entryIndex])'
        @delete='deleteAttachment({ index: entryIndex, type: config.CHATROOM_ATTACHMENT_TYPES.AUDIO })'
      )

    .c-video-card-container(v-if='hasAttachmentType(config.CHATROOM_ATTACHMENT_TYPES.VIDEO)')
      attachment-download-item(
        v-for='(entry, entryIndex) in sortedAttachments[config.CHATROOM_ATTACHMENT_TYPES.VIDEO]'
        :key='getAttachmentId(entry)'
        :attachment='entry'
        :variant='variant'
        :canDelete='canDelete'
        :mediaObjectURL='mediaObjectURLList.video[entryIndex]'
        :isDownloading='ephemeral.downloadInProgress.includes(getAttachmentId(entry))'
        @download='downloadAttachment(entry, mediaObjectURLList.video[entryIndex])'
        @delete='deleteAttachment({ index: entryIndex, type: config.CHATROOM_ATTACHMENT_TYPES.VIDEO })'
      )

  // Displaying attachments as part of <send-area />
  template(v-else)
    send-area-attachments-gallery
      template(v-for='(entry, entryIndex) in attachmentList')
        media-preview-in-text-area(
          v-if='shouldUseMediaCard(entry)'
          :key='getAttachmentId(entry)'
          :attachment='entry'
          @remove='$emit("remove", entry)'
          @click='onMediaPreviewCardClick(fileType(entry), entry.url)'
        )

        .c-default-attachment-preview(
          v-else
          :key='getAttachmentId(entry)'
        )
          .c-default-preview-inner(@click.stop='')
            .c-default-icon
              i.icon-file

            .c-default-preview-file-info
              .c-file-name.has-ellipsis {{ entry.name }}
              .c-file-ext {{ fileExt(entry) }}

          button.c-attachment-remove-btn(
            type='button'
            :aria-label='L("Remove attachment")'
            @click.stop='$emit("remove", entry)'
          )
            i.icon-times

  // NOTE: should call stopPropagation here to keep showing the PinnedMessages dialog
  //       when user tries to download attachment inside the dialog
  a.c-invisible-link(ref='downloadHelper' @click.stop='')
</template>

<script>
import sbp from '@sbp/sbp'
import AttachmentDownloadItem from './AttachmentDownloadItem.vue'
import MediaPreviewInTextArea from './MediaPreviewInTextArea.vue'
import SendAreaAttachmentsGallery from './SendAreaAttachmentsGallery.vue'
import Tooltip from '@components/Tooltip.vue'
import { MESSAGE_VARIANTS, CHATROOM_ATTACHMENT_TYPES } from '@model/contracts/shared/constants.js'
import { getFileExtension, getFileType, checkBrowserVideoMimeTypeSupport } from '@view-utils/filters.ts'
import { Secret } from '@chelonia/lib/Secret'
import { OPEN_MODAL, DELETE_ATTACHMENT } from '@utils/events.js'
import { uniq } from 'turtledash'
import { L, LError } from '@common/common.js'

export default {
  name: 'ChatAttachmentPreview',
  inject: ['chatMainConfig'],
  components: {
    Tooltip,
    AttachmentDownloadItem,
    MediaPreviewInTextArea,
    SendAreaAttachmentsGallery
  },
  props: {
    attachmentList: {
      type: Array,
      required: true
    },
    variant: {
      type: String,
      validator (value) {
        return Object.values(MESSAGE_VARIANTS).indexOf(value) !== -1
      }
    },
    isGroupCreator: Boolean,
    isForDownload: Boolean,
    isMsgSender: Boolean,
    ownerID: String,
    createdAt: [Date, String]
  },
  data () {
    return {
      mediaObjectURLList: {
        [CHATROOM_ATTACHMENT_TYPES.IMAGE]: [],
        [CHATROOM_ATTACHMENT_TYPES.VIDEO]: [],
        [CHATROOM_ATTACHMENT_TYPES.AUDIO]: []
      },
      settledImgURLList: [],
      config: {
        CHATROOM_ATTACHMENT_TYPES
      },
      ephemeral: {
        downloadInProgress: [], // array of entry ids that are currently being downloaded to user's device
        isDestroyed: false // guards async URL loads that resolve after the component is destroyed
      }
    }
  },
  computed: {
    sortedAttachments () {
      const collections = {
        [CHATROOM_ATTACHMENT_TYPES.NON_MEDIA]: [],
        [CHATROOM_ATTACHMENT_TYPES.IMAGE]: [],
        [CHATROOM_ATTACHMENT_TYPES.VIDEO]: [],
        [CHATROOM_ATTACHMENT_TYPES.AUDIO]: []
      }

      for (const entry of this.attachmentList) {
        const fType = getFileType(entry.mimeType)
        collections[fType].push(entry)
      }

      return collections
    },
    hasImgAttachments () {
      return this.sortedAttachments[CHATROOM_ATTACHMENT_TYPES.IMAGE].length > 0
    },
    hasVideoAttachments () {
      return this.sortedAttachments[CHATROOM_ATTACHMENT_TYPES.VIDEO].length > 0
    },
    hasAudioAttachments () {
      return this.sortedAttachments[CHATROOM_ATTACHMENT_TYPES.AUDIO].length > 0
    },
    hasMediaAttachments () {
      return this.hasImgAttachments || this.hasVideoAttachments || this.hasAudioAttachments
    },
    isPending () {
      return this.variant === MESSAGE_VARIANTS.PENDING
    },
    isFailed () {
      return this.variant === MESSAGE_VARIANTS.FAILED
    },
    canDelete () {
      return this.isMsgSender || this.isGroupCreator
    }
  },
  mounted () {
    if (this.hasMediaAttachments) {
      this.initMediaObjectURLLists()
    }
    sbp('okTurtles.events/on', DELETE_ATTACHMENT, this.deleteAttachment)
  },
  beforeDestroy () {
    this.ephemeral.isDestroyed = true
    sbp('okTurtles.events/off', DELETE_ATTACHMENT, this.deleteAttachment)

    if (this.isForDownload) {
      // make sure to revoke all media object URLs when the component is destroyed
      this.revokeAllMediaObjectURLs()
    }
  },
  methods: {
    initMediaObjectURLLists () {
      const types = [
        CHATROOM_ATTACHMENT_TYPES.IMAGE,
        CHATROOM_ATTACHMENT_TYPES.VIDEO,
        CHATROOM_ATTACHMENT_TYPES.AUDIO
      ]

      for (const mediaType of types) {
        if (this.sortedAttachments[mediaType].length === 0) { continue }

        const attachmentList = this.sortedAttachments[mediaType]

        Promise.all(attachmentList.map(attachment => this.retrieveMediaObjectURL(attachment, mediaType))).then(urls => {
          if (this.ephemeral.isDestroyed || this.sortedAttachments[mediaType] !== attachmentList) {
            // The component is gone, or the list changed while loading (the sortedAttachments watcher reloads the URLs then).
            urls.forEach(url => url && URL.revokeObjectURL(url))
            return
          }
          this.mediaObjectURLList[mediaType] = urls
        })
      }
    },
    async retrieveMediaObjectURL (attachment, mediaType) {
      // Images are downloaded right away. Videos and audio only use the local cache, and get '' if not cached yet
      // (they are downloaded when the user plays them; see loadMediaObjectURL()).
      try {
        if (mediaType === CHATROOM_ATTACHMENT_TYPES.IMAGE) {
          return (await this.getAttachmentObjectURL(attachment)) || ''
        } else if (attachment.url) {
          return attachment.url
        } else if (attachment.downloadData?.manifestCid) {
          const cachedArrayBuffer = await sbp('gi.db/filesCache/temporary/load', attachment.downloadData.manifestCid)
          return cachedArrayBuffer ? URL.createObjectURL(new Blob([cachedArrayBuffer])) : ''
        }
        return ''
      } catch (err) {
        console.error('[ChatAttachmentPreview/retrieveMediaObjectURL] Error:', err)
        return ''
      }
    },
    hasAttachmentType (type) {
      return this.sortedAttachments[type].length > 0
    },
    fileExt ({ name }) {
      return getFileExtension(name, true)
    },
    fileType ({ mimeType }) {
      return getFileType(mimeType)
    },
    deleteAttachment ({ index, url, type }) {
      // If index is not explicitly provided, look up the index by the URL.
      if (index === undefined &&
        [CHATROOM_ATTACHMENT_TYPES.IMAGE, CHATROOM_ATTACHMENT_TYPES.VIDEO, CHATROOM_ATTACHMENT_TYPES.AUDIO].includes(type) &&
        url) {
        index = this.mediaObjectURLList[type].indexOf(url)
      }

      if (index >= 0) {
        const attachment = this.sortedAttachments[type][index]
        if (attachment.downloadData) {
          this.$emit('delete-attachment', attachment.downloadData.manifestCid)
        }
      }
    },
    async getAttachmentObjectURL (attachment) {
      if (attachment.url) {
        return attachment.url
      } else if (attachment.downloadData) {
        const manifestCid = attachment.downloadData.manifestCid
        const cachedArrayBuffer = await sbp('gi.db/filesCache/temporary/load', manifestCid)

        if (cachedArrayBuffer) {
          return URL.createObjectURL(new Blob([cachedArrayBuffer]))
        } else {
          const blob = await sbp('chelonia/fileDownload', new Secret(attachment.downloadData))
          const arrayBuffer = await blob.arrayBuffer()
          sbp('gi.db/filesCache/temporary/save', manifestCid, arrayBuffer)
          return URL.createObjectURL(blob)
        }
      }
    },
    revokeAllMediaObjectURLs () {
      Object.values(this.mediaObjectURLList).forEach(urlList => {
        urlList.forEach(url => URL.revokeObjectURL(url))
      })
    },
    async loadMediaObjectURL (attachment, mediaType) {
      const downloadData = attachment.downloadData

      if (downloadData?.manifestCid) {
        const manifestCid = downloadData.manifestCid
        const cachedArrayBuffer = await sbp('gi.db/filesCache/temporary/load', manifestCid)
        const blobToUse = cachedArrayBuffer
          ? new Blob([cachedArrayBuffer], { type: attachment.mimeType })
          : (await sbp('chelonia/fileDownload', new Secret(downloadData)))

        const index = this.sortedAttachments[mediaType]
          .findIndex(a => a.downloadData?.manifestCid === downloadData.manifestCid)

        if (index >= 0) {
          this.mediaObjectURLList[mediaType] = this.mediaObjectURLList[mediaType].map((url, i) => {
            if (i !== index) { return url }

            if (url) {
              URL.revokeObjectURL(url)
            }
            return URL.createObjectURL(blobToUse)
          })
        }

        if (!cachedArrayBuffer) {
          const arrayBuffer = await blobToUse.arrayBuffer()
          sbp('gi.db/filesCache/temporary/save', manifestCid, arrayBuffer)
        }
      }
    },
    async downloadAttachment (attachment, objectURL = null) {
      // NOTE: objectURL argument here -
      // objectURLs of some media attachments are generated immediately during component initialization.
      // eg.1: Image attachments are downloaded and displayed immediately.
      // eg.2: If user has downloaded/played some audio/videos before, their blobs are stored as temp caches in indexedDB so that
      //       users don't have to download them again for the session. ObjectURLs of these temp caches are also generated immediately
      //       during component initialization so they look just playable without presenting download button.
      //
      // In these cases, we can just use these pre-generated objectURLs for downloading.
      if (!attachment.downloadData) { return }

      // reference: https://blog.logrocket.com/programmatically-downloading-files-browser/
      try {
        this.ephemeral.downloadInProgress.push(this.getAttachmentId(attachment))
        const url = objectURL || (await this.getAttachmentObjectURL(attachment))

        const aTag = this.$refs.downloadHelper
        aTag.setAttribute('href', url)
        aTag.setAttribute('download', attachment.name)

        aTag.click()

        if (!objectURL) {
          setTimeout(() => {
            URL.revokeObjectURL(url)
          }, 500)
        }
      } catch (err) {
        console.error('error caught while downloading a file: ', err)
        sbp('gi.ui/prompt', {
          heading: L('Download error'),
          question: L('Failed to download the file. Error details: {reportError}', LError(err)),
          primaryButton: L('Close')
        })
      } finally {
        this.ephemeral.downloadInProgress = this.ephemeral.downloadInProgress.filter(id => id !== this.getAttachmentId(attachment))
      }
    },
    getStretchedDimension ({ width, height }) {
      // NOTE: 320px = 20rem of max-height (.loading-box), 224px = 14rem on mobile
      const maxHeight = this.chatMainConfig.isPhone ? 224 : 320
      // NOTE: 16px = 2 * 0.5rem of padding (.c-preview-img)
      //       2px = 2 * 1px of border width (.c-default-attachment-preview)
      const maxWidth = this.$refs.container.clientWidth - 16 - 2
      const zoomRatio = Math.min(maxWidth / width, maxHeight / height, 1)
      const widthInPixel = zoomRatio * width
      const heightInPixel = zoomRatio * height

      return {
        width: `${widthInPixel}px`,
        height: `${heightInPixel}px`
      }
    },
    onMediaPreviewCardClick (type, url) {
      const func = ({
        image: this.openImageViewer,
        video: this.openVideoViewer
      })[type]

      func && func(url)
    },
    openVideoViewer (objectURL, additionalData = null) {
      if (objectURL) {
        this.openMediaViewer(CHATROOM_ATTACHMENT_TYPES.VIDEO, objectURL, additionalData)
      }
    },
    openImageViewer (objectURL) {
      if (objectURL) {
        this.openMediaViewer(CHATROOM_ATTACHMENT_TYPES.IMAGE, objectURL)
      }
    },
    openMediaViewer (type, objectURL, additionalData = null) {
      const modalName = ({
        [CHATROOM_ATTACHMENT_TYPES.IMAGE]: 'ImageViewerModal',
        [CHATROOM_ATTACHMENT_TYPES.VIDEO]: 'VideoViewerModal'
      })[type]

      if (!modalName) { return }

      const objURLKey = type === CHATROOM_ATTACHMENT_TYPES.IMAGE ? 'imgUrl' : 'videoUrl'
      const attachmentDetailsList = this.sortedAttachments[type]
        .map((entry, index) => {
          const mediaURL = entry.url || this.mediaObjectURLList[type][index] || ''

          return mediaURL
            ? {
                name: entry.name,
                ownerID: this.ownerID,
                createdAt: this.createdAt || new Date(),
                size: entry.size,
                mimeType: entry.mimeType,
                id: mediaURL,
                [objURLKey]: mediaURL,
                manifestCid: entry.downloadData?.manifestCid
              }
            : null
        }).filter(Boolean)
      const initialIndex = attachmentDetailsList.findIndex(attachment => attachment[objURLKey] === objectURL)
      const clickedAttachment = initialIndex >= 0 ? attachmentDetailsList[initialIndex] : null

      if (type === CHATROOM_ATTACHMENT_TYPES.VIDEO &&
        clickedAttachment &&
        !checkBrowserVideoMimeTypeSupport(clickedAttachment.mimeType)) {
        sbp('gi.ui/toast', 'chat-main', {
          message: L('This video format is not supported by your browser. Please use a different browser to view it.'),
          variant: 'warning',
          position: 'bottom-center',
          duration: 7000,
          closeable: true
        })
      } else {
        sbp(
          'okTurtles.events/emit', OPEN_MODAL, modalName,
          null,
          {
            [type === CHATROOM_ATTACHMENT_TYPES.IMAGE ? 'images' : 'videos']: attachmentDetailsList,
            initialIndex: initialIndex === -1 ? 0 : initialIndex,
            canDelete: this.isMsgSender || this.isGroupCreator, // delete-attachment action can only be performed by the sender or the group creator
            ...(additionalData || {})
          }
        )
      }
    },
    onImageSrcSettled (url) {
      this.settledImgURLList = uniq([...this.settledImgURLList, url])

      if (this.sortedAttachments[CHATROOM_ATTACHMENT_TYPES.IMAGE].length === this.settledImgURLList.length) {
        this.$nextTick(() => this.$emit('image-attachments-render-complete'))
      }
    },
    getAttachmentId (attachment) {
      return attachment.downloadData?.manifestCid || attachment.url || attachment.name.replace(/\s+/g, '_')
    },
    getAttachmentListForEditing () {
      return this.attachmentList.map(attachment => {
        const fileType = getFileType(attachment.mimeType)
        // mediaObjectURLList has no entry for non-media files, and its URLs follow the order of sortedAttachments[fileType].
        const urlList = this.mediaObjectURLList[fileType]
        const index = this.sortedAttachments[fileType].indexOf(attachment)

        return {
          ...attachment,
          url: attachment.url || urlList?.[index] || ''
        }
      })
    },
    shouldUseMediaCard (attachment) {
      // Determine if the attachment should be displayed as a media card in the text area gallery.
      // Media attachments without an object URL (e.g. video/audio that are not yet downloaded) are displayed as a default card UI.
      return this.fileType(attachment) !== CHATROOM_ATTACHMENT_TYPES.NON_MEDIA && attachment.url
    }
  },
  watch: {
    sortedAttachments (to, from) {
      // Keeps mediaObjectURLList in sync when attachments are removed (deleteAttachment) or added/removed (editMessage).
      if (!this.isForDownload) { return }

      const mediaTypes = [CHATROOM_ATTACHMENT_TYPES.IMAGE, CHATROOM_ATTACHMENT_TYPES.VIDEO, CHATROOM_ATTACHMENT_TYPES.AUDIO]
      for (const mediaType of mediaTypes) {
        const fromIds = from[mediaType].map(this.getAttachmentId)
        const toList = to[mediaType]
        const toIds = toList.map(this.getAttachmentId)
        const currentObjectURLList = this.mediaObjectURLList[mediaType]
        // If the URL list doesn't match the previous attachment list, its URLs are still being loaded by
        // initMediaObjectURLLists() (which discards them once the list changes), so all URLs are loaded again here.
        const isURLListInSync = currentObjectURLList.length === fromIds.length

        if (isURLListInSync && fromIds.length === toIds.length && fromIds.every((id, i) => id === toIds[i])) { continue }

        // Keep the URLs of the attachments that are still in the list, and revoke the ones of the removed attachments.
        const urlById = new Map(isURLListInSync ? fromIds.map((id, i) => [id, currentObjectURLList[i]]) : [])
        const newObjectURLList = toIds.map(id => urlById.get(id) || '')
        currentObjectURLList
          .filter(url => url && !newObjectURLList.includes(url))
          .forEach(url => URL.revokeObjectURL(url))
        this.mediaObjectURLList[mediaType] = newObjectURLList

        // Load the URLs of the newly added attachments.
        toList.forEach((attachment, index) => {
          const id = toIds[index]
          if (urlById.has(id)) { return }

          this.retrieveMediaObjectURL(attachment, mediaType).then(url => {
            if (!url) { return }

            // The list may have changed while loading, so look the attachment up again.
            const currentIndex = this.ephemeral.isDestroyed
              ? -1
              : this.sortedAttachments[mediaType].findIndex(entry => this.getAttachmentId(entry) === id)
            if (currentIndex < 0 || this.mediaObjectURLList[mediaType][currentIndex]) {
              URL.revokeObjectURL(url)
              return
            }
            this.mediaObjectURLList[mediaType].splice(currentIndex, 1, url)
          })
        })
      }
    }
  },
  provide () {
    return {
      attachmentUtils: {
        getStretchedDimension: this.getStretchedDimension,
        getAttachmentObjectURL: this.getAttachmentObjectURL,
        openImageViewer: this.openImageViewer,
        openVideoViewer: this.openVideoViewer,
        onImageSrcSettled: this.onImageSrcSettled,
        loadMediaObjectURL: this.loadMediaObjectURL
      }
    }
  }
}
</script>

<style lang='scss' scoped>
@import "@assets/style/_variables.scss";

.c-attachment-container {
  position: relative;
  padding: 0 0.5rem;
  width: 100%;
  max-width: 100%;
  gap: 1rem;

  &.is-for-download {
    padding: 0;
    display: flex;
    flex-direction: column;
    align-items: stretch;
    row-gap: 1rem;
    margin-top: 0.75rem;
  }
}

.c-default-attachment-preview {
  position: relative;
  display: inline-block;
  border: 1px solid $general_0;
  box-shadow: 0 0 4px rgba(29, 28, 29, 0.13);
  border-radius: 0.25rem;
  flex-shrink: 0;
  max-width: 17.25rem;
  min-width: 14rem;
  min-height: 3.5rem;

  .c-default-preview-inner {
    position: relative;
    width: 100%;
    height: 100%;
    border-radius: inherit;
    background-color: $general_2;
    display: grid;
    grid-template-columns: auto 1fr;
    grid-template-rows: 1fr;
    grid-template-areas: "preview-icon preview-info";
    align-items: center;
    padding: 0.5rem;
    gap: 0.5rem;

    .c-default-icon {
      grid-area: preview-icon;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      border-radius: inherit;
      width: 2.5rem;
      height: 2.5rem;
      font-size: 1.25rem;
      color: $primary_0;
      background-color: $primary_2;
    }

    .c-default-preview-file-info {
      grid-area: preview-info;
      position: relative;
      display: block;
      line-height: 1.2;
      width: 100%;

      .c-file-name {
        position: relative;
        font-weight: bold;
        max-width: 13.25rem;
      }
    }
  }

  button.c-attachment-remove-btn {
    @extend %reset-button;
    position: absolute;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    top: 0;
    right: 0;
    transform: translate(50%, -50%);
    z-index: 2;
    width: 1.125rem;
    height: 1.125rem;
    border-radius: 1rem;
    font-weight: 600;
    font-size: 0.75rem;
    background-color: $text_1;
    color: $general_1;
  }
}

.c-invisible-link {
  position: absolute;
  top: -10rem;
  left: -10rem;
  opacity: 0;
  pointer-events: none;
}

.c-non-media-card-container,
.c-audio-card-container,
.c-image-card-container,
.c-video-card-container {
  position: relative;
  display: flex;
  flex-wrap: wrap;
  gap: 1rem;
}

.c-audio-card-container,
.c-video-card-container {
  flex-direction: column;
  flex-wrap: nowrap;
}

.c-image-card-container {
  align-items: flex-end;
}
</style>
