<template lang='pug'>
.c-send-wrapper(
  :class='{"is-public": isPublicChannel}'
)
  .c-typing-indicator(v-if='typingIndicatorSentence' v-safe-html='typingIndicatorSentence')

  .c-public-helper(v-if='isPublicChannel')
    i.icon-exclamation-triangle.is-prefix
    i18n.has-text-bold This channel is public and everyone on the internet can see its content.

  fieldset.c-send.inputgroup(
    :class='{ "is-editing": isEditing }'
    :disabled='loading || isSavingEdit'
    data-test='messageInputWrapper'
  )
    .c-segment-selection(
      v-if='ephemeral.segmentInsertion.options.length'
      :class='{ "is-above-replying-message": !!replyingMessage }'
      ref='segmentInsertionWrapper'
    )
      template(v-if='ephemeral.segmentInsertion.type === "member"')
        .c-mention-user(
          v-for='(user, index) in ephemeral.segmentInsertion.options'
          :key='user.memberID'
          :data-segment-index='index'
          :class='{ "is-selected": index === ephemeral.segmentInsertion.index }'
          @click.stop='onClickSegmentItem(index)'
        )
          avatar(:src='user.picture' size='xs')
          .c-username {{user.username}}
          .c-display-name(
            v-if='user.displayName !== user.username'
          ) ({{user.displayName}})

      template(v-else-if='ephemeral.segmentInsertion.type ==="channel"')
        .c-mention-channel(
          v-for='(channel, index) in ephemeral.segmentInsertion.options'
          :key='channel.id'
          :data-segment-index='index'
          :class='{ "is-selected": index === ephemeral.segmentInsertion.index }'
          @click.stop='onClickSegmentItem(index)'
        )
          i(:class='[channel.privacyLevel === "private" ? "icon-lock" : "icon-hashtag", "c-channel-icon"]')
          .c-channel-name {{ channel.name }}

      template(v-else-if='ephemeral.segmentInsertion.type ==="emoji"')
        .c-emoji-insertion(
          v-for='(emoji, index) in ephemeral.segmentInsertion.options'
          :data-segment-index='index'
          :key='emoji.id'
          :class='{ "is-selected": index === ephemeral.segmentInsertion.index }'
          @click.stop='onClickSegmentItem(index)'
        )
          emoji-shortcut-item-display(:data='emoji')

    .c-jump-to-latest(
      v-if='scrolledUp && !replyingMessage && !disableJumpToLatest'
      @click='$emit("jump-to-latest")'
    )
      i18n Jump to latest message
      button.is-icon-small
        i.icon-arrow-down

    .c-reply-wrapper
      .c-reply(v-if='replyingMessage')
        i18n(:args='{ replyingTo, text: swapMentionIDForDisplayname(replyingMessage.text) }') Replying to {replyingTo}: "{text}"
        button.c-clear.is-icon-small(
          :aria-label='L("Stop replying")'
          @click='stopReplying'
        )
          i.icon-times

    textarea.textarea.c-send-textarea(
      ref='textarea'
      :placeholder='L("Write your message...")'
      :style='textareaStyles'
      :maxlength='config.messageMaxChar'
      @click='textAreaFocus'
      @focus='textAreaFocus'
      @blur='textAreaBlur'
      @keydown.enter.exact='handleKeyDownEnter'
      @keydown.tab.exact='handleKeyDownTab'
      @keydown.ctrl='isNextLine'
      @keydown='handleKeydown'
      @keyup='handleKeyup'
      @input='config.debouncedHandleInput'
      @paste='handlePaste'
      v-bind='$attrs'
    )

    chat-attachment-preview(
      v-if='ephemeral.attachments.length'
      key='attachment-preview'
      :attachmentList='ephemeral.attachments'
      :ownerID='ourIdentityContractId'
      @remove='removeAttachment'
    )

    .c-send-actions(ref='actions')
      template(v-if='isEditing')
        .c-edit-toolbar
          .addons.c-markdown-addons
            tooltip(
              :text='L("Bold")'
              :deactivated='ephemeral.isPhone'
              v-bind='tooltipTriggerCommonProps'
            )
              button.is-icon(
                :aria-label='L("Bold style text")'
                @mousedown.prevent='transformTextSelectionToMarkdown("bold")'
              )
                i.icon-bold
            tooltip(
              :text='L("Italic")'
              :deactivated='ephemeral.isPhone'
              v-bind='tooltipTriggerCommonProps'
            )
              button.is-icon(
                :aria-label='L("Italic style text")'
                @mousedown.prevent='transformTextSelectionToMarkdown("italic")'
              )
                i.icon-italic
            tooltip(
              :text='L("Code")'
              :deactivated='ephemeral.isPhone'
              v-bind='tooltipTriggerCommonProps'
            )
              button.is-icon(
                :aria-label='L("Add code")'
                @mousedown.prevent='transformTextSelectionToMarkdown("code")'
              )
                i.icon-code
            tooltip(
              :text='L("Strikethrough")'
              :deactivated='ephemeral.isPhone'
              v-bind='tooltipTriggerCommonProps'
            )
              button.is-icon(
                :aria-label='L("Add strikethrough")'
                @mousedown.prevent='transformTextSelectionToMarkdown("strikethrough")'
              )
                i.icon-strikethrough
            tooltip(
              :text='L("Link")'
              :deactivated='ephemeral.isPhone'
              v-bind='tooltipTriggerCommonProps'
            )
              button.is-icon(
                :aria-label='L("Add link")'
                @mousedown.prevent='transformTextSelectionToMarkdown("link")'
              )
                i.icon-link

          .addons.c-other-addons
            tooltip(
              v-if='ephemeral.showButtons'
              :text='L("Add reaction")'
              :deactivated='ephemeral.isPhone'
              v-bind='tooltipTriggerCommonProps'
            )
              button.is-icon(
                :aria-label='L("Add reaction")'
                @click='openEmoticon'
              )
                i.icon-smile-beam

            tooltip(
              :text='L("Attach file")'
              v-bind='tooltipTriggerCommonProps'
            )
              button.is-icon.c-file-attachment-btn(
                :aria-label='L("Attach file")'
                @click='openFileAttach'
              )
                i.icon-paper-clip
                input(
                  ref='fileAttachmentInputEl'
                  type='file'
                  multiple
                  data-test='attachments'
                  tabindex='-1'
                  aria-hidden='true'
                  @change='fileAttachmentHandler($event.target.files)'
                )

        .c-edit-actions
          i18n.is-small.is-outlined(
            tag='button'
            data-test='cancelEditing'
            @click='cancelEditing'
          ) Cancel

          i18n.button.is-small.is-loader(
            tag='button'
            data-test='saveEditing'
            :data-loading='isSavingEdit'
            @click='sendMessage'
          ) Save changes

      .c-edit-action-wrapper(v-else)
        .addons(v-if='ephemeral.showButtons')
          tooltip(
            :text='L("Bold")'
            :deactivated='ephemeral.isPhone'
            v-bind='tooltipTriggerCommonProps'
          )
            button.is-icon(
              :aria-label='L("Bold style text")'
              @mousedown.prevent='transformTextSelectionToMarkdown("bold")'
            )
              i.icon-bold
          tooltip(
            :text='L("Italic")'
            :deactivated='ephemeral.isPhone'
            v-bind='tooltipTriggerCommonProps'
          )
            button.is-icon(
              :aria-label='L("Italic style text")'
              @mousedown.prevent='transformTextSelectionToMarkdown("italic")'
            )
              i.icon-italic
          tooltip(
            :text='L("Code")'
            :deactivated='ephemeral.isPhone'
            v-bind='tooltipTriggerCommonProps'
          )
            button.is-icon(
              :aria-label='L("Add code")'
              @mousedown.prevent='transformTextSelectionToMarkdown("code")'
            )
              i.icon-code
          tooltip(
            :text='L("Strikethrough")'
            :deactivated='ephemeral.isPhone'
            v-bind='tooltipTriggerCommonProps'
          )
            button.is-icon(
              :aria-label='L("Add strikethrough")'
              @mousedown.prevent='transformTextSelectionToMarkdown("strikethrough")'
            )
              i.icon-strikethrough
          tooltip(
            :text='L("Link")'
            :deactivated='ephemeral.isPhone'
            v-bind='tooltipTriggerCommonProps'
          )
            button.is-icon(
              :aria-label='L("Add link")'
              @mousedown.prevent='transformTextSelectionToMarkdown("link")'
            )
              i.icon-link

        .primary-ctas
          .addons(v-if='ephemeral.showButtons')
            tooltip(
              :text='L("Create poll")'
              v-bind='tooltipTriggerCommonProps'
            )
              button.is-icon(
                data-test='createPoll'
                :aria-label='L("Create poll")'
                @click='openCreatePollModal'
              )
                i.icon-poll
            tooltip(
              :text='L("Add reaction")'
              v-bind='tooltipTriggerCommonProps'
            )
              button.is-icon(
                :aria-label='L("Add reaction")'
                @click='openEmoticon'
              )
                i.icon-smile-beam
            tooltip(
              :text='L("Attach file")'
              v-bind='tooltipTriggerCommonProps'
            )
              button.is-icon.c-file-attachment-btn(
                :aria-label='L("Attach file")'
                @click='openFileAttach'
              )
                i.icon-paper-clip
                input(
                  ref='fileAttachmentInputEl'
                  type='file'
                  multiple
                  data-test='attachments'
                  tabindex='-1'
                  aria-hidden='true'
                  @change='fileAttachmentHandler($event.target.files)'
                )
            tooltip(
              v-if='ephemeral.voiceRecording.supported'
              :text='L("Record voice message")'
              v-bind='tooltipTriggerCommonProps'
            )
              button.is-icon(
                :aria-label='L("Record voice message")'
                @click='openVoiceRecorder'
              )
                i.icon-microphone

          button.c-send-button(
            id='mobileSendButton'
            type='submit'
            data-test='sendMessageButton'
            :class='{ isActive }'
            @click='sendMessage'
          )
            .icon-paper-plane

    .textarea.c-send-mask(
      ref='mask'
      :style='textareaMaskStyles'
    )

    voice-recorder(
      v-if='ephemeral.voiceRecording.isOpen'
      key='voice-recorder'
      @recording-completed='onRecordingCompleted'
      @close='closeVoiceRecorder'
    )

    create-poll.c-poll(ref='poll' @created-poll='$emit("jump-to-latest")')
</template>

<script>
import sbp from '@sbp/sbp'
import { L, LTags } from '@common/common.js'
import { mapGetters } from 'vuex'
import emoticonsMixins from './EmoticonsMixins.js'
import CreatePoll from './CreatePoll.vue'
import Avatar from '@components/Avatar.vue'
import Tooltip from '@components/Tooltip.vue'
import ChatAttachmentPreview from './file-attachment/ChatAttachmentPreview.vue'
import EmojiShortcutItemDisplay from './EmojiShortcutItemDisplay.vue'
import VoiceRecorder from './voice-recording/VoiceRecorder.vue'
import { makeMentionFromUsername, makeMentionFromUserID, makeChannelMention, swapMentionIDForDisplayname } from '@model/chatroom/utils.js'
import {
  CHATROOM_PRIVACY_LEVEL,
  CHATROOM_MEMBER_MENTION_SPECIAL_CHAR,
  CHATROOM_CHANNEL_MENTION_SPECIAL_CHAR,
  CHATROOM_EMOJI_INSERTION_SPECIAL_CHAR,
  CHATROOM_MAX_MESSAGE_LEN,
  CHATROOM_ATTACHMENT_TYPES
} from '@model/contracts/shared/constants.js'
import { CHAT_ATTACHMENT_SIZE_LIMIT, IMAGE_ATTACHMENT_MAX_SIZE } from '~/frontend/utils/constants.js'
import { CHATROOM_USER_TYPING, CHATROOM_USER_STOP_TYPING } from '@utils/events.js'
import { throttle, cloneDeep, debounce } from 'turtledash'
import {
  injectOrStripSpecialChar,
  injectOrStripLink,
  splitStringByMarkdownCode,
  combineMarkdownSegmentListIntoString
} from '@view-utils/markdown-utils.js'
import { getFileType } from '@view-utils/filters.js'
import { searchEmoji } from './emoji-utils.js'
import { selectMentionOptions, toMentionCandidate } from './mention-utils.js'
import { canUseVoiceRecording, getExtensionFromAudioMimeType } from './voice-recording/voice-recording-utils.js'
import { validateURL } from '@view-utils/misc.js'

const DRAFT_SAVE_DEBOUNCE_DELAY = 450
// The mention popup intentionally caps results for performance (each one renders an avatar component).
const MAX_MENTION_RESULTS = 30
const caretKeyCodes = {
  ArrowLeft: 37,
  ArrowUp: 38,
  ArrowRight: 39,
  ArrowDown: 40,
  Esc: 27,
  End: 35,
  Home: 36
}
const caretKeyCodeValues = Object.fromEntries(Object.values(caretKeyCodes).map(v => [v, true]))
const functionalKeyCodes = {
  Shift: 16,
  Ctrl: 17,
  Alt: 18,
  CapsLock: 20,
  Enter: 13
}
const functionalKeyCodeValues = Object.fromEntries(Object.values(functionalKeyCodes).map(v => [v, true]))
const whitespaceRegex = /\s/ // RegEx Metacharacter \s
const nonWhitespaceRegex = /\S/
// ensures that the emoji shortcode is not preceded by any characters (i.e. at the start of the string or after a space).
const emojiShortCodeRegex = new RegExp(`(^|\\s)${CHATROOM_EMOJI_INSERTION_SPECIAL_CHAR}[a-zA-Z0-9_+-]{2,}${CHATROOM_EMOJI_INSERTION_SPECIAL_CHAR}?$`)

export default ({
  name: 'SendArea',
  mixins: [emoticonsMixins],
  inject: ['chatMainConfig'],
  components: {
    Avatar,
    Tooltip,
    CreatePoll,
    ChatAttachmentPreview,
    EmojiShortcutItemDisplay,
    VoiceRecorder
  },
  props: {
    defaultText: String,
    scrolledUp: Boolean,
    loading: {
      type: Boolean,
      default: false
    },
    replyingMessage: {
      type: Object, // { text: '', hash: '' }
      default: function () {
        return null
      }
    },
    replyingTo: String,
    isEditing: {
      type: Boolean,
      default: false
    },
    isSavingEdit: {
      type: Boolean,
      default: false
    },
    disableJumpToLatest: {
      type: Boolean,
      default: false
    }
  },
  data () {
    return {
      ephemeral: {
        actionsWidth: '',
        textWithLines: '',
        // Stored rather than computed from textWithLines, so that typing doesn't re-render the component.
        hasText: false,
        lastDraftText: null,
        maskHeight: '',
        maskCappedText: null,
        showButtons: true,
        isPhone: false,
        segmentInsertion: {
          // pop-up helper to select and insert a special text segment (e.g, channel/user mention, emojis etc.)
          position: -1,
          options: [],
          index: -1,
          type: 'member' // enum of ['member', 'channel', 'emoji']
        },
        attachments: [], // [ { url: instace of URL.createObjectURL , name: string }, ... ]
        staleObjectURLs: [],
        typingUsers: [],
        voiceRecording: {
          supported: false,
          isOpen: false
        }
      },
      config: {
        messageMaxChar: CHATROOM_MAX_MESSAGE_LEN,
        // NOTE: Below is a fix for the issue #2369 and #2577, which are issues related to paste action on mobile devices.
        //       <textarea /> in this component handles two-way binding of the entered text using 'keydown' and 'keyup' events instead of the traditional v-model due to
        //       various functional requirements. But 'paste' action on mobile is not detected by them because they are done via touching the menu on the screen instead, not by pressing keyboard keys.
        //       We can detect this pasted content by running this.updateTextWithLines() for 'input' event. But this does not need to be done for every key stroke, hence the debounce.
        debouncedHandleInput: debounce(this.updateTextArea, 250),
        maskResizeObserver: null
      },
      typingUserTimeoutIds: {},
      throttledEmitUserTypingEvent: throttle(this.emitUserTypingEvent, 500),
      mediaIsPhone: null
    }
  },
  watch: {
    replyingMessage () {
      this.focusOnTextArea()
    },
    loading (newValue, oldValue) {
      if (!newValue) {
        this.$nextTick(() => {
          this.focusOnTextArea()
        })
      }
    },
    isSavingEdit (newValue) {
      if (!newValue) {
        this.$nextTick(() => {
          this.focusOnTextArea()
        })
      }
    },
    'ephemeral.maskHeight' (to, from) {
      // This watcher ensures the edit send-area is scrolled and stays visible after the textarea height grows automatically.
      // It skips the first measurement though as mounted() already scrolls the edit area into view.
      if (!this.isEditing || !from) return
      this.$nextTick(() => this.$el.scrollIntoView({ block: 'nearest' }))
    },
    currentChatRoomId (newVal) {
      if (this.ephemeral.typingUsers.length) {
        this.ephemeral.typingUsers = []
      }

      if (newVal) {
        if (this.$refs.textarea) {
          // Clear the textarea value if the chatroom is changed.
          this.$refs.textarea.value = ''
        }
        this.initializeTextArea()
      }
    }
  },
  created () {
    // The two draft-write queues below are plain instance fields instead of config entries:
    // they are mutable work queues that nothing renders, so they intentionally stay non-reactive.
    // Debounced draft writes that haven't started yet: { [draftKey]: { write, timeoutId } }
    this.pendingDraftWrites = {}
    // The most recently queued draft write per draftKey (writes for the same key run one at a time, in order).
    this.draftWrites = {}

    // TODO #492 create a global Vue Responsive just for media queries.
    this.mediaIsPhone = window.matchMedia('(hover: none) and (pointer: coarse)')
    this.ephemeral.isPhone = this.mediaIsPhone.matches
    this.mediaIsPhone.onchange = (e) => { this.ephemeral.isPhone = e.matches }
    this.checkVoiceRecordingSupport()
  },
  mounted () {
    this.initializeTextArea()
    this.config.maskResizeObserver = new ResizeObserver(() => { this.ephemeral.maskCappedText = null })
    this.config.maskResizeObserver.observe(this.$refs.mask)

    if (this.isEditing) {
      // Make sure the whole edit area (including the Cancel/Save buttons) is visible when edit mode opens.
      // 'nearest' scrolls only if part of it is off-screen, and only by as much as needed.
      this.$nextTick(() => this.$el.scrollIntoView({ block: 'nearest' }))
    }

    window.addEventListener('click', this.onWindowMouseClicked)
    sbp('okTurtles.events/on', CHATROOM_USER_TYPING, this.onUserTyping)
    sbp('okTurtles.events/on', CHATROOM_USER_STOP_TYPING, this.onUserStopTyping)
  },
  beforeDestroy () {
    window.removeEventListener('click', this.onWindowMouseClicked)
    this.config.maskResizeObserver?.disconnect()
    sbp('okTurtles.events/off', CHATROOM_USER_TYPING, this.onUserTyping)
    sbp('okTurtles.events/off', CHATROOM_USER_STOP_TYPING, this.onUserStopTyping)

    this.mediaIsPhone.onchange = null // change handler needs to be destoryed to prevent memory leak.

    // Revoke all object URLs to avoid memory leaks. Draft writes read attachments through these URLs,
    // so start any pending writes now, and revoke the URLs only once every draft write has finished.
    const objectURLs = [
      ...this.ephemeral.staleObjectURLs,
      ...this.ephemeral.attachments.map(attachment => attachment.url)
    ]
    Object.keys(this.pendingDraftWrites).forEach(draftKey => this.flushPendingDraftWrite(draftKey))
    Promise.all(Object.values(this.draftWrites)).then(() => {
      objectURLs.forEach(url => URL.revokeObjectURL(url))
    })
  },
  computed: {
    ...mapGetters([
      'chatRoomMembers',
      'currentChatRoomId',
      'isDirectMessage',
      'chatRoomAttributes',
      'ourContactProfilesById',
      'globalProfile',
      'groupProfiles',
      'ourIdentityContractId',
      'mentionableChatroomsInDetails'
    ]),
    conversationWrapperHeight () {
      return this.chatMainConfig.height
    },
    activeMembers () {
      const activeGroupMemberIds = Object.keys(this.groupProfiles)
      const isInDM = this.isDirectMessage(this.currentChatRoomId)

      return Object.keys(this.chatRoomMembers)
        .filter(memberID => isInDM || activeGroupMemberIds.includes(memberID))
        .map(memberID => {
          const { username, displayName, picture } = this.ourContactProfilesById[memberID] || {}
          return {
            memberID,
            username,
            displayName: displayName || username || memberID,
            picture
          }
        })
    },
    memberMentionCandidates () {
      return this.activeMembers.map(user => toMentionCandidate(user, [user.username, user.displayName]))
    },
    allMentionCandidate () {
      // NOTE: '@all' mention should only be needed when the members are more than 3
      if (this.activeMembers.length <= 2) return null

      const all = makeMentionFromUserID('').all
      const item = {
        memberID: all,
        displayName: all.slice(1),
        picture: '/assets/images/horn.png'
      }
      return toMentionCandidate(item, [item.displayName])
    },
    channelMentionCandidates () {
      return this.mentionableChatroomsInDetails.map(channel => toMentionCandidate(channel, [channel.name]))
    },
    isActive () {
      return !this.ephemeral.voiceRecording.isOpen &&
        (this.hasAttachments || this.ephemeral.hasText)
    },
    textareaMaskStyles () {
      // 'max-height' css is enlarged for edit mode for convenience.
      // In the default mode, the original 12.75rem is kept so that the message content is still visible while typing.
      return this.isEditing
        ? {
            // 100px: Minimum max-height value to prevent the textarea become too small when the browser viewport is small.
            // 80px: Some additional margin - so that send-area cta buttons are not cut off.
            maxHeight: `${Math.max(100, this.conversationWrapperHeight - 80)}px`
          }
        : {}
    },
    textareaStyles () {
      return {
        height: this.ephemeral.maskHeight + 'px',
        ...this.textareaMaskStyles
      }
    },
    isPublicChannel () {
      return this.chatRoomAttributes.privacyLevel === CHATROOM_PRIVACY_LEVEL.PUBLIC
    },
    typingIndicatorSentence () {
      const userArr = this.ephemeral.typingUsers

      if (userArr.length) {
        const getDisplayName = (memberID) => {
          const profile = this.globalProfile(memberID)
          return profile?.displayName || profile?.username || memberID
        }
        const isMultiple = userArr.length > 1
        const usernameCombined = userArr.map(u => getDisplayName(u)).join(', ')

        return isMultiple
          ? L('{strong_}{users}{_strong} are typing', { users: usernameCombined, ...LTags('strong') })
          : L('{strong_}{user}{_strong} is typing', { user: usernameCombined, ...LTags('strong') })
      } else {
        return null
      }
    },
    hasAttachments () {
      return this.ephemeral.attachments.length > 0
    },
    segmentInsertionEnabled () {
      return this.ephemeral.segmentInsertion.options.length > 0
    },
    tooltipTriggerCommonProps () {
      return {
        direction: 'top',
        triggerElementSelector: 'button.is-icon'
      }
    }
  },
  methods: {
    focusOnTextArea () {
      if (this.$refs.textarea) {
        this.$refs.textarea.focus()
      }
    },
    textAreaFocus (event) {
      // Sometimes, on mobile, the virtual hardware keyboard appears
      // over the page. This doesn't seem to be detectable, but scrolling
      // seems to work around it.
      // This issue seems to affect Blink on Android. A delay is needed to
      // compensate for the keyboard animation.
      // NOTE: This test will not work when requesting a 'desktop website', as
      // then the user agent typically will not mention Android.
      if (/android/i.test(navigator.userAgent)) {
        setTimeout(() => this.$el.scrollIntoView(), 500)
      }
    },
    textAreaBlur (event) {
      if (!this.ephemeral.isPhone) {
        return
      }

      if (event?.relatedTarget?.id === 'mobileSendButton') {
        this.sendMessage()
      }
    },
    isNextLine (e) {
      const enterKey = e.keyCode === 13
      if ((e.shiftKey || e.altKey || e.ctrlKey) && enterKey) {
        return this.createNewLine()
      }
    },
    updateSegmentSelectionKeyword () {
      const textAreaValue = this.$refs.textarea.value
      const cursorPosition = this.$refs.textarea.selectionStart
      const textBeforeCursor = textAreaValue.slice(0, cursorPosition) // captures the text before the cursor

      // Check if the string before the cursor ends with emoji insertion shortcut e.g) ':sm' or ':smi' for 'smile'
      const emojiShortcodeMatch = emojiShortCodeRegex.exec(textBeforeCursor)
      const emojiCharIndex = emojiShortcodeMatch ? textBeforeCursor.length - emojiShortcodeMatch[0].trim().length : -1

      if (emojiCharIndex !== -1) {
        const shouldInsertImmediately = textBeforeCursor[textBeforeCursor.length - 1] === CHATROOM_EMOJI_INSERTION_SPECIAL_CHAR
        const mapEmojiItem = (emoji) => ({
          colons: emoji.colons,
          name: emoji.name,
          native: emoji.native,
          id: emoji.id || emoji.colons
        })

        if (shouldInsertImmediately) {
          // Shortcut emoji insertion pop-up is triggered by user typing ':' (with no directly preceding characters) and search is performed as they type the query.
          // If this query string is directly followed by another ':' and there is a matching emoji for the current query string, immediately perform the emoji insertion.
          // e.g.) If user types all the way to ':smiley:', replace this piece with 😃 instantly.
          const queryEmojiColonKeyword = textBeforeCursor.slice(emojiCharIndex)
          const searchQuery = queryEmojiColonKeyword.slice(1, queryEmojiColonKeyword.length - 1)
          const searchResult = searchEmoji(searchQuery)
          let foundEmoji = null

          if (searchResult?.length > 0) {
            const lowerCaseColonKeyword = queryEmojiColonKeyword.toLowerCase()
            foundEmoji = searchResult.find(emoji => emoji.colons === lowerCaseColonKeyword)

            if (foundEmoji) {
              this.ephemeral.segmentInsertion.options = [mapEmojiItem(foundEmoji)]
              this.ephemeral.segmentInsertion.position = emojiCharIndex
              this.ephemeral.segmentInsertion.type = 'emoji'
              this.addSelectedSegment(0)
            }
          }

          if (!foundEmoji) {
            // If there is no matching emoji, close the pop-up if it is open.
            this.endSegmentSelection()
          }
        } else {
          const searchQuery = textBeforeCursor.slice(emojiCharIndex + 1)
          const searchResult = searchEmoji(searchQuery, true)

          if (searchResult?.length > 0) {
            this.ephemeral.segmentInsertion.options = searchResult.map(item => {
              return {
                ...mapEmojiItem(item),
                matchStr: searchQuery.toLowerCase()
              }
            })
            this.ephemeral.segmentInsertion.position = emojiCharIndex
            this.ephemeral.segmentInsertion.index = 0
            this.ephemeral.segmentInsertion.type = 'emoji'

            if (this.$refs.segmentInsertionWrapper) {
              // Since the index is reset to 0, scroll position should be reset to the top as well.
              this.$refs.segmentInsertionWrapper.scrollTo({ left: 0, top: 0 })
            }
          } else {
            // If no matching search results, close the pop-up if it is open.
            this.endSegmentSelection()
          }
        }
      } else {
        const channelCharIndex = textBeforeCursor.lastIndexOf(CHATROOM_CHANNEL_MENTION_SPECIAL_CHAR)
        const memberCharIndex = textBeforeCursor.lastIndexOf(CHATROOM_MEMBER_MENTION_SPECIAL_CHAR)

        if (channelCharIndex === -1 && memberCharIndex === -1) {
          return this.endSegmentSelection()
        }

        const lastIndex = Math.max(channelCharIndex, memberCharIndex)
        const mentionType = channelCharIndex > memberCharIndex ? 'channel' : 'member'

        if (lastIndex > 0 && !whitespaceRegex.test(textBeforeCursor[lastIndex - 1])) {
          return this.endSegmentSelection()
        }

        const textAfterMentionChar = textBeforeCursor.slice(lastIndex + 1)
        if (whitespaceRegex.test(textAfterMentionChar)) {
          return this.endSegmentSelection()
        }

        this.startMention(textAfterMentionChar, lastIndex, mentionType)
      }
    },
    handleKeydown (e) {
      if (caretKeyCodeValues[e.keyCode]) {
        const nChoices = this.ephemeral.segmentInsertion.options.length
        const segmentInsertionWrapperEl = this.$refs.segmentInsertionWrapper
        if (nChoices && segmentInsertionWrapperEl &&
          (e.keyCode === caretKeyCodes.ArrowUp || e.keyCode === caretKeyCodes.ArrowDown)) {
          const offset = e.keyCode === caretKeyCodes.ArrowUp ? -1 : 1
          const newIndex = (this.ephemeral.segmentInsertion.index + offset + nChoices) % nChoices
          this.ephemeral.segmentInsertion.index = newIndex

          const { clientHeight, scrollHeight, scrollTop } = segmentInsertionWrapperEl
          const newIndexItemEl = segmentInsertionWrapperEl.querySelector(`[data-segment-index="${newIndex}"]`)
          if (scrollHeight !== clientHeight && newIndexItemEl) {
            const newItemOffsetTop = newIndexItemEl.offsetTop
            const newItemElHeight = newIndexItemEl.clientHeight
            // If the new item is out of view, scroll to it.
            const shouldScrollDown = newItemOffsetTop + newItemElHeight > scrollTop + clientHeight
            const shouldScrollUp = newItemOffsetTop < scrollTop

            if (shouldScrollDown) {
              const newItemBottomPosition = newItemOffsetTop + newItemElHeight
              segmentInsertionWrapperEl.scrollTo({
                left: 0, top: Math.max(0, newItemBottomPosition - clientHeight)
              })
            }
            if (shouldScrollUp) {
              segmentInsertionWrapperEl.scrollTo({
                left: 0, top: Math.max(0, newItemOffsetTop)
              })
            }
          }

          e.preventDefault()
        } else if (!nChoices && e.keyCode === caretKeyCodes.Esc) {
          this.cancelEditing()
        } else {
          this.endSegmentSelection()
        }
      }
    },
    onClickSegmentItem (index) {
      this.$refs.textarea.focus()
      this.addSelectedSegment(index)
    },
    handleKeyDownEnter (e) {
      const isNotPhone = !this.ephemeral.isPhone

      if (this.segmentInsertionEnabled) {
        this.addSelectedSegment(this.ephemeral.segmentInsertion.index)
      } else if (isNotPhone) {
        this.sendMessage()
      }

      isNotPhone && e.preventDefault()
    },
    handleKeyDownTab (e) {
      if (this.segmentInsertionEnabled) {
        this.addSelectedSegment(this.ephemeral.segmentInsertion.index)
        e.preventDefault()
      }
    },
    handleKeyup (e) {
      if (e.keyCode === 13) {
        e.preventDefault()
      } else {
        this.updateTextArea()
      }

      if (!caretKeyCodeValues[e.keyCode] && !functionalKeyCodeValues[e.keyCode]) {
        this.updateSegmentSelectionKeyword()
      }

      if (this.ephemeral.textWithLines !== this.ephemeral.lastDraftText) {
        this.saveOrDeleteMessageDraft()
      }
    },
    handlePaste (e) {
      const isExternalLink = text => {
        const { isValid, isExternalLink: isExternal } = validateURL(text)
        return isValid && isExternal
      }
      const pastedText = e.clipboardData.getData('text/plain').trim()

      if (e.clipboardData.files.length > 0) {
        this.fileAttachmentHandler(e.clipboardData.files)
      } else if (isExternalLink(pastedText)) {
        // Pasting an external link while a text segment is selected turns the segment into
        // a markdown link: [segment](url). Every other case is left to the browser's default paste.
        const inputEl = this.$refs.textarea
        const selectedText = inputEl.value.slice(inputEl.selectionStart, inputEl.selectionEnd)

        // If the selected text itself is also an external link, then
        // keep the default paste behavior instead of transforming it into a markdown link.
        const trimmedSelection = selectedText.trim()
        if (trimmedSelection && !isExternalLink(trimmedSelection)) {
          // execCommand('insertText') keeps the undo/redo history and fires the 'input' event.
          // MDN doc mentions document.execCommand() is deprecated but it is supported in all modern browsers
          // and there is no alternative to it which preserves undo/redo history like it does. Hence, it is used here.
          const inserted = document.execCommand('insertText', false, `[${selectedText}](${pastedText})`)
          if (inserted) {
            e.preventDefault()
            this.updateTextArea()
          }
        }
      }
    },
    onRecordingCompleted (recordingData) {
      const count = this.hasAttachments ? this.ephemeral.attachments.filter(attachment => attachment.isVoiceRecording).length + 1 : 1
      const name = count > 1
        ? L('Voice Message {count}', { count })
        : L('Voice Message')
      // The recording is an in-memory blob rather than a picked file, so it has no name of its
      // own. Derive the extension from its mime type, otherwise the attachment gets downloaded
      // as an extension-less file that the OS can't associate with an audio player.
      const ext = getExtensionFromAudioMimeType(recordingData.type)

      this.fileAttachmentHandler([{
        ...recordingData,
        isVoiceRecording: true,
        name: ext ? `${name}.${ext}` : name
      }])

      // Defer closing the recorder so that mounting <chat-attachment-preview>
      // (from the line above) and unmounting <voice-recorder> don't happen in
      // the same render tick. Without this split, a weird bug where the current text draft
      // gets injected to .c-send-actions happens.
      this.$nextTick(() => {
        this.closeVoiceRecorder()
      })
    },
    addSelectedSegment (index) {
      const curValue = this.$refs.textarea.value
      const curPosition = this.$refs.textarea.selectionStart
      const {
        options,
        position: segmentStartPosition,
        type: segmentType
      } = this.ephemeral.segmentInsertion
      const selection = options[index]
      let segmentString = ''

      if (segmentType === 'member') {
        const mentionObj = makeMentionFromUsername(selection.username || selection.memberID, true)
        segmentString = selection.memberID === mentionObj.all
          ? mentionObj.all
          : mentionObj.me
      } else if (segmentType === 'channel') {
        segmentString = makeChannelMention(selection.name)
      } else if (segmentType === 'emoji') {
        segmentString = selection.native
      }

      // Insert the selected segment into the input text.
      const value = curValue.slice(0, segmentStartPosition) +
        segmentString +
        (curValue[curPosition] === ' ' ? '' : ' ') + // If there isn't already a space before the cursor, add one.
        curValue.slice(curPosition)
      this.$refs.textarea.value = value

      // Move the cursor in the text-input to the end of the inserted mention string, and hide the selection menu.
      const selectionStart = segmentStartPosition + segmentString.length + 1
      this.moveCursorTo(selectionStart)
      this.endSegmentSelection()
      this.updateTextArea()
    },
    moveCursorTo (index) {
      this.$refs.textarea.setSelectionRange(index, index)
    },
    updateTextWithLines () {
      const newValue = this.$refs.textarea.value
      if (this.ephemeral.textWithLines === newValue) {
        return false
      }

      if (!newValue) {
        // if the textarea has become empty, emit CHATROOM_USER_STOP_TYPING event.
        this.emitUserStopTypingEvent()
      } else if (this.ephemeral.textWithLines.length < newValue.length) {
        // if the user is typing and the textarea value is growing, emit CHATROOM_USER_TYPING event.
        this.throttledEmitUserTypingEvent()
      }

      this.ephemeral.textWithLines = newValue
      this.ephemeral.hasText = nonWhitespaceRegex.test(newValue)
      return true
    },
    updateTextArea () {
      if (!this.$refs.textarea || !this.updateTextWithLines()) {
        // dont calculate again when the value is the same (ex: happens on shift+enter)
        return false
      }

      const text = this.ephemeral.textWithLines
      const cappedText = this.ephemeral.maskCappedText
      // Appending to text that already overflows the height-capped mask cannot change its height.
      // (The overflow check below allows 1px for sub-pixel rounding.)
      if (cappedText !== null && text.startsWith(cappedText)) {
        return
      }

      const isLastLineEmpty = text.endsWith('\n')
      const maskEl = this.$refs.mask

      // TRICK: Use an invisible element (.mask) as placeholder to know the
      // amount of space the user message takes... (taking in account new lines)
      maskEl.textContent = text + (isLastLineEmpty ? '.' : '')
      // ...and apply the mask's height to the textarea so it dynamically grows as the user types
      this.ephemeral.maskHeight = maskEl.offsetHeight - 2
      this.ephemeral.maskCappedText = maskEl.scrollHeight - maskEl.clientHeight > 1 ? text : null
    },
    createNewLine () {
      this.$refs.textarea.value += '\n'
      this.updateTextArea()
    },
    stopReplying () {
      this.$emit('stop-replying')
    },
    sendMessage () {
      if (!this.isActive) { // nothing to send
        return false
      }

      let msgToSend = this.$refs.textarea.value || ''

      /*
        Process member/channel mentions in the form:
          member - @username => @userID
          channel - #channel-name => #channelID
      */

      const genMentionRegExp = (type = 'member') => {
        // This regular expression matches all mentions (e.g. @username, #channel-name) that are standing alone between spaces
        const mentionStart = type === 'member' ? CHATROOM_MEMBER_MENTION_SPECIAL_CHAR : CHATROOM_CHANNEL_MENTION_SPECIAL_CHAR
        const availableMentions = (type === 'member'
          ? this.activeMembers.map(member => member.username)
          : this.mentionableChatroomsInDetails.map(channel => channel.name)
        ).filter(name => !!name)

        // Without any known name to match, an empty alternation would match the
        // bare mention character and strip it from the message.
        if (!availableMentions.length) return null

        return new RegExp(`(?<=\\s|^)${mentionStart}(${availableMentions.join('|')})(?=[^\\w\\d]|$)`, 'g')
      }
      const convertChannelMentionToId = name => {
        const found = this.mentionableChatroomsInDetails.find(entry => entry.name === name)
        return found ? makeChannelMention(found.id, true) : ''
      }
      // Resolve against the very same list the mention was detected with, so
      // that detection and conversion cannot disagree about who a username
      // belongs to. Looking the username up in a different collection is what
      // allowed a mention to be detected but not resolved, and then dropped.
      const convertMemberMentionToId = username => {
        const found = this.activeMembers.find(member => member.username === username)
        return found ? makeMentionFromUserID(found.memberID).me : ''
      }
      const convertAllMentions = str => {
        const memberRegExp = genMentionRegExp('member')
        const channelRegExp = genMentionRegExp('channel')
        // An unresolvable mention is left exactly as typed. Replacing it with an
        // empty string would silently delete part of the message being sent.
        const result = memberRegExp
          ? str.replace(
            memberRegExp, // 1. replace all member mentions.
            (match, username) => convertMemberMentionToId(username) || match
          )
          : str
        return channelRegExp
          ? result.replace( // 2. replace all channel mentions.
            channelRegExp,
            (match, channelName) => convertChannelMentionToId(channelName) || match
          )
          : result
      }

      const msgSplitByCodeMarkdown = splitStringByMarkdownCode(msgToSend)
      msgSplitByCodeMarkdown.forEach((entry, index) => {
        if (entry.type === 'plain' &&
          // Below check: sometimes, the message content ends without closing the block-code and
          // in this case the rest of the code is treated as code content too.
          msgSplitByCodeMarkdown[index - 1]?.text !== '```'
        ) {
          entry.text = convertAllMentions(entry.text)
        }
      })
      msgToSend = combineMarkdownSegmentListIntoString(msgSplitByCodeMarkdown)

      this.$emit(
        'send',
        msgToSend,
        this.hasAttachments
          ? cloneDeep(this.ephemeral.attachments)
          : null,
        this.replyingMessage
      ) // TODO remove first / last empty lines

      if (this.isEditing) {
        this.endSegmentSelection()
        this.emitUserStopTypingEvent()
      } else {
        this.clearTextArea()
      }
    },
    clearTextArea () {
      this.$refs.textarea.value = ''
      this.updateTextArea()
      this.endSegmentSelection()
      if (this.hasAttachments) { this.clearAllAttachments() }

      // The message is being sent, so replace any pending draft-save with a delete.
      // It is queued behind any in-flight write, so that write can't bring the draft back afterwards.
      const draftKey = this.getMessageDraftKey(this.currentChatRoomId)
      this.cancelPendingDraftWrite(draftKey)
      this.queueDraftWrite(draftKey, () => this.clearMessageDraft(draftKey))
      this.ephemeral.lastDraftText = this.ephemeral.textWithLines
    },
    // Puts back a message whose send was refused before it was shown, unless
    // something has been typed or attached since.
    restoreUnsentMessage (text, attachments) {
      if (!this.$refs.textarea || this.$refs.textarea.value || this.ephemeral.attachments.length) return false
      this.$refs.textarea.value = text
      this.updateTextArea()
      if (attachments?.length) this.ephemeral.attachments = attachments
      this.saveOrDeleteMessageDraft()
      return true
    },
    async initializeTextArea () {
      // If there is existing attachments (e.g. switching to a different chatroom while attachments are still in the textarea)
      // clear them and revoke all object URLs first to avoid memory leaks.
      this.clearAllAttachments()
      this.closeVoiceRecorder()
      this.ephemeral.lastDraftText = null

      if (this.defaultText) {
        this.$refs.textarea.value = this.defaultText
      } else {
        const chatroomId = this.currentChatRoomId
        const draft = await this.loadMessageDraft(this.getMessageDraftKey(chatroomId))

        if (!this.$refs.textarea ||
          chatroomId !== this.currentChatRoomId) {
          // NOTE 1: There is a cypress heisen-bug where it enters the chatroom and leaves almost immediately, before this.loadMessageDraft() above is completed.
          //         In that case, the destroyed textarea element causes a runtime error. So checking for the textarea element existence here.
          // NOTE 2: If the user has switched to another chatroom while the draft is being loaded, ignore the rest of initialization process.
          return
        }

        if (draft?.text) {
          this.$refs.textarea.value = draft.text
        }

        if (draft?.attachments) {
          this.ephemeral.attachments = draft.attachments.filter(attachment => Boolean(attachment.fileData))
            .map(attachment => ({
              url: URL.createObjectURL(new Blob([attachment.fileData], { type: attachment.mimeType })),
              name: attachment.name,
              mimeType: attachment.mimeType,
              size: attachment.size,
              needsImageCompression: attachment.needsImageCompression || false,
              isVoiceRecording: attachment.isVoiceRecording || false,
              downloadData: null
            }))
        } else {
          this.ephemeral.attachments = []
        }
      }

      // Get actionsWidth to add a dynamic padding to textarea,
      // so those actions don't be above the textarea's value
      this.ephemeral.actionsWidth = this.isEditing ? 0 : this.$refs.actions.offsetWidth
      this.updateTextArea()
      this.ephemeral.lastDraftText = this.ephemeral.textWithLines
      // The following causes inconsistent focusing on iOS depending on whether
      // iOS determines the action to be a result of user interaction.
      // Commenting this out will result on focus being triggered the 'normal'
      // way, when the chatroom is ready.
      this.focusOnTextArea()
    },
    async objectURLtoArrayBuffer (url) {
      try {
        const blob = await fetch(url).then(r => r.blob())
        return await blob.arrayBuffer()
      } catch (e) {
        console.error('SendArea.vue: Error converting object URL to array buffer - ', e)
        return null
      }
    },
    getMessageDraftKey (chatroomId) {
      const chatroomType = this.isDirectMessage(chatroomId) ? 'dm' : 'channel'
      return `${chatroomType}:${this.ourIdentityContractId}:${chatroomId}`
    },
    saveOrDeleteMessageDraft () {
      if (this.isEditing) return

      // draftKey/text/attachments are captured at call time rather than when the debounced write runs,
      // so that a quick chatroom switch can't save one chatroom's draft under another chatroom's key.
      const draftKey = this.getMessageDraftKey(this.currentChatRoomId)
      const textContent = this.ephemeral.textWithLines.trim()
      const attachments = this.ephemeral.attachments
      const hasContent = textContent.length > 0 || attachments.length > 0
      this.ephemeral.lastDraftText = this.ephemeral.textWithLines

      this.cancelPendingDraftWrite(draftKey)
      this.pendingDraftWrites[draftKey] = {
        write: hasContent
          ? () => this.saveMessageDraft(draftKey, textContent, attachments)
          : () => this.clearMessageDraft(draftKey),
        timeoutId: setTimeout(() => this.flushPendingDraftWrite(draftKey), DRAFT_SAVE_DEBOUNCE_DELAY)
      }
    },
    cancelPendingDraftWrite (draftKey) {
      const pending = this.pendingDraftWrites[draftKey]
      if (pending) {
        clearTimeout(pending.timeoutId)
        delete this.pendingDraftWrites[draftKey]
      }
      return pending
    },
    flushPendingDraftWrite (draftKey) {
      // Starts the pending write for draftKey (if any) without waiting for the debounce delay.
      // Returns a promise that resolves once every queued write for draftKey has finished.
      const pending = this.cancelPendingDraftWrite(draftKey)
      if (pending) {
        this.queueDraftWrite(draftKey, pending.write)
      }
      return this.draftWrites[draftKey]
    },
    queueDraftWrite (draftKey, write) {
      // Writes for the same key run one at a time, so an older write can never finish after a newer one.
      const previousWrite = this.draftWrites[draftKey] || Promise.resolve()
      const currentWrite = previousWrite.then(write).catch(e => {
        console.error('SendArea.vue: Error writing message draft - ', e)
      })
      this.draftWrites[draftKey] = currentWrite
      return currentWrite
    },
    allowDraftSaveRetry (draftKey) {
      // A failed write must not leave the draft considered caught-up: forgetting lastDraftText for
      // the current chatroom lets the next keyup (even a non-editing one) re-attempt the write.
      if (draftKey === this.getMessageDraftKey(this.currentChatRoomId)) {
        this.ephemeral.lastDraftText = null
      }
    },
    async saveMessageDraft (draftKey, textContent, attachments) {
      try {
        const draftData = { text: textContent || '' }

        if (attachments?.length > 0) {
          draftData.attachments = (await Promise.all(
            attachments.map(async attachment => {
              // There is a Safari issue where saving blobs in the indexedDB doesn't work properly.
              // Converting them into Arraybuffers solves the problem.
              const fileData = await this.objectURLtoArrayBuffer(attachment.url)
              if (!fileData) { return null }
              return {
                name: attachment.name,
                mimeType: attachment.mimeType,
                size: attachment.size,
                needsImageCompression: attachment.needsImageCompression || false,
                isVoiceRecording: attachment.isVoiceRecording || false,
                fileData
              }
            })
          )).filter(Boolean)
        }

        await sbp('gi.db/chatDrafts/save', draftKey, draftData)
      } catch (e) {
        console.error('SendArea.vue: Error saving message draft - ', e)
        this.allowDraftSaveRetry(draftKey)
      }
    },
    async loadMessageDraft (draftKey) {
      try {
        // Wait for pending and in-flight writes first, so that a quickly revisited chatroom loads its latest draft.
        await this.flushPendingDraftWrite(draftKey)
        return await sbp('gi.db/chatDrafts/load', draftKey)
      } catch (e) {
        // Silently ignore errors and return an empty string if any error occurs while loading the message draft
        console.error('SendArea.vue: Error loading message draft - ', e)
        return null
      }
    },
    clearMessageDraft (draftKey) {
      return sbp('gi.db/chatDrafts/delete', draftKey).catch((e) => {
        console.error('SendArea.vue: Error clearing message draft - ', e)
        this.allowDraftSaveRetry(draftKey)
      })
    },
    openCreatePollModal () {
      const bbox = this.$el.getBoundingClientRect()
      this.$refs.poll.open({
        right: `${window.innerWidth - bbox.right + 24}px`, // 24 -> 1.5rem padding-left
        bottom: `${innerHeight - bbox.top + 8}px` // 8 -> 0.5rem gap
      })
    },
    openFileAttach (e) {
      if (e.target.matches('input')) { return }

      e.target.blur()
      this.$refs.fileAttachmentInputEl.click()
    },
    fileAttachmentHandler (filesList) {
      let exceedsSizeLimitCount = 0
      filesList = Array.from(filesList)

      // User clicked 'Cancel button'.
      if (!filesList.length) { return }

      const list = this.hasAttachments ? [...this.ephemeral.attachments] : []

      for (const file of filesList) {
        const fileSize = file.size
        const isVoiceRecordingItem = !!file?.isVoiceRecording

        if (fileSize > CHAT_ATTACHMENT_SIZE_LIMIT) {
          exceedsSizeLimitCount++
          if (isVoiceRecordingItem && file.url) {
            URL.revokeObjectURL(file.url)
          }

          continue
        }

        const fileUrl = isVoiceRecordingItem ? file.url : URL.createObjectURL(file)
        const attachment = {
          url: fileUrl,
          name: file.name,
          mimeType: file.type || '',
          size: fileSize,
          downloadData: null, // NOTE: we can tell if the attachment has been uploaded by seeing if this field is non-null.
          isVoiceRecording: isVoiceRecordingItem
        }

        if (getFileType(file.type) === 'image') {
          const img = new Image()
          img.onload = function () {
            const { width, height } = this
            attachment.dimension = { width, height }
          }
          img.src = fileUrl

          // Determine if the image needs lossy-compression before upload.
          attachment.needsImageCompression = fileSize > IMAGE_ATTACHMENT_MAX_SIZE &&
            // Skip the compression for GIF images so they don't lose animation.
            file.type !== 'image/gif'
        }

        list.push(attachment)
      }

      // sort the list so that the media types come first in the array. (videos -> images -> audio -> non-media files)
      const priority = {
        [CHATROOM_ATTACHMENT_TYPES.VIDEO]: 0,
        [CHATROOM_ATTACHMENT_TYPES.IMAGE]: 1,
        [CHATROOM_ATTACHMENT_TYPES.AUDIO]: 2,
        [CHATROOM_ATTACHMENT_TYPES.NON_MEDIA]: 3
      }
      list.sort((a, b) => priority[getFileType(a.mimeType)] - priority[getFileType(b.mimeType)])

      this.ephemeral.attachments = list
      this.$refs.fileAttachmentInputEl.value = '' // clear the input value

      if (exceedsSizeLimitCount > 0) {
        const sizeLimit = (CHAT_ATTACHMENT_SIZE_LIMIT / Math.pow(10, 6)).toFixed(2)
        sbp('gi.ui/toast', 'chat-main', {
          message: exceedsSizeLimitCount === 1
            ? L('1 file exceeds the size limit of {sizeLimit} MB and cannot be uploaded.', { sizeLimit })
            : L('{count} files exceed the size limit of {sizeLimit} MB and cannot be uploaded.', { count: exceedsSizeLimitCount, sizeLimit }),
          variant: 'warning',
          duration: 5000,
          closeable: true,
          position: 'bottom-center'
        })
      }

      this.saveOrDeleteMessageDraft()
    },
    clearAllAttachments () {
      if (this.ephemeral.attachments.length) {
        this.ephemeral.staleObjectURLs.push(...this.ephemeral.attachments.map(({ url }) => url))
        this.ephemeral.attachments = []
      }
    },
    removeAttachment (targetUrl) {
      // when a URL is no longer needed, it needs to be released from the memory.
      // (reference: https://developer.mozilla.org/en-US/docs/Web/API/URL/createObjectURL_static#memory_management)
      const targetIndex = this.ephemeral.attachments.findIndex(entry => targetUrl === entry.url)

      if (targetIndex >= 0) {
        URL.revokeObjectURL(targetUrl)
        this.ephemeral.attachments.splice(targetIndex, 1)
      }

      this.saveOrDeleteMessageDraft()
    },
    selectEmoticon (emoticon) {
      // Making sure the emoticon is added to the cursor position
      const inputEl = this.$refs.textarea
      const valuePrev = inputEl.value.slice(0, inputEl.selectionStart) || ''
      const valueAfter = inputEl.value.slice(inputEl.selectionEnd) || ''
      inputEl.value = valuePrev + emoticon.native + valueAfter

      this.closeEmoticon()
      this.updateTextArea()
      this.saveOrDeleteMessageDraft()
    },
    startMention (keyword, position, mentionType = 'member') {
      const options = mentionType === 'member'
        ? selectMentionOptions(this.memberMentionCandidates, this.allMentionCandidate, keyword, MAX_MENTION_RESULTS)
        : selectMentionOptions(this.channelMentionCandidates, null, keyword, MAX_MENTION_RESULTS)

      const prevOptions = this.ephemeral.segmentInsertion.options
      if (options.length !== prevOptions.length || options.some((item, i) => item !== prevOptions[i])) {
        this.ephemeral.segmentInsertion.options = options
      }
      this.ephemeral.segmentInsertion.type = mentionType
      this.ephemeral.segmentInsertion.position = position
      this.ephemeral.segmentInsertion.index = 0
    },
    endSegmentSelection () {
      this.ephemeral.segmentInsertion.position = -1
      this.ephemeral.segmentInsertion.index = -1
      // Assigning a new empty array re-renders the component even when the list is already empty.
      if (this.ephemeral.segmentInsertion.options.length) {
        this.ephemeral.segmentInsertion.options = []
      }
    },
    onWindowMouseClicked (e) {
      if (!this.$refs.segmentInsertionWrapper) {
        return
      }
      const element = document.elementFromPoint(e.clientX, e.clientY).closest('.c-segment-selection')
      if (!element) {
        this.endSegmentSelection()
      }
    },
    transformTextSelectionToMarkdown (type) {
      // NOTE: should call preventDefault() for 'mousedown' event
      //       to prevents the button from being focused upon click

      const prevFocusElement = document.activeElement // the captured activeElement inside 'mousedown' handler is still a previously focused element.
      const inputEl = this.$refs.textarea
      const selStart = inputEl.selectionStart
      const selEnd = inputEl.selectionEnd
      const inputValue = inputEl.value

      // Check if call-to-action buttons are clicked while a string segment of the input field is selected.
      if (prevFocusElement === inputEl && (selStart !== selEnd)) {
        let result
        switch (type) {
          case 'bold':
          case 'italic':
          case 'code':
          case 'strikethrough': {
            result = injectOrStripSpecialChar(inputValue, type, selStart, selEnd)
            break
          }
          case 'link': {
            result = injectOrStripLink(inputValue, selStart, selEnd)
          }
        }

        inputEl.value = result.output
        this.$refs.textarea.setSelectionRange(result.focusIndex.start, result.focusIndex.end)
      }
    },
    onUserTyping (data) {
      if (data.contractID !== this.currentChatRoomId) return
      const typingUser = data.innerSigningContractID

      if (typingUser && typingUser !== this.ourIdentityContractId) {
        if (!this.ephemeral.typingUsers.includes(typingUser)) {
          this.ephemeral.typingUsers = [...this.ephemeral.typingUsers, typingUser]
        }

        clearTimeout(this.typingUserTimeoutIds[typingUser])
        this.typingUserTimeoutIds[typingUser] = setTimeout(() => this.removeFromTypingUsersArray(typingUser), 30 * 1000)
      }
    },
    onUserStopTyping (data) {
      if (data.contractID !== this.currentChatRoomId) return
      const typingUser = data.innerSigningContractID

      if (typingUser && typingUser !== this.ourIdentityContractId) {
        this.removeFromTypingUsersArray(typingUser)
      }
    },
    removeFromTypingUsersArray (memberID) {
      if (this.ephemeral.typingUsers.includes(memberID)) {
        this.ephemeral.typingUsers = this.ephemeral.typingUsers.filter(u => u !== memberID)
      }

      if (this.typingUserTimeoutIds[memberID]) {
        clearTimeout(this.typingUserTimeoutIds[memberID])
        delete this.typingUserTimeoutIds[memberID]
      }
    },
    emitUserTypingEvent () {
      sbp('gi.actions/chatroom/user-typing-event', {
        contractID: this.currentChatRoomId,
        innerSigningContractID: this.ourIdentityContractId
      }).catch(e => {
        console.error('Error emitting user typing event', e)
      })
    },
    cancelEditing () {
      this.emitUserStopTypingEvent()
      this.$emit('cancelEdit')
    },
    emitUserStopTypingEvent () {
      sbp('gi.actions/chatroom/user-stop-typing-event', {
        contractID: this.currentChatRoomId,
        innerSigningContractID: this.ourIdentityContractId
      }).catch(e => {
        console.error('Error emitting user stopped typing event', e)
      })
    },
    swapMentionIDForDisplayname,
    checkVoiceRecordingSupport () {
      canUseVoiceRecording().then(supported => {
        this.ephemeral.voiceRecording.supported = supported
      })
    },
    openVoiceRecorder () {
      this.ephemeral.voiceRecording.isOpen = true
    },
    closeVoiceRecorder () {
      if (this.ephemeral.voiceRecording.isOpen) {
        this.ephemeral.voiceRecording.isOpen = false
      }
    }
  }
}: Object)
</script>

<style lang="scss" scoped>
@import "@assets/style/_variables.scss";

.c-send-wrapper {
  position: relative;
  padding: 1rem 1rem 1.6rem;

  @include tablet {
    padding: 0 1.25rem 1.6rem 1.25rem;
  }

  &.is-public {
    background-color: var(--warning_1);

    .c-public-helper {
      color: $text_0;
      margin-bottom: 1rem;

      i {
        color: var(--warning_0);
      }
    }

    .inputgroup {
      border-color: var(--warning_0);
    }
  }
}

.c-send {
  position: relative;
  display: block;
  background-color: var(--background_0);
  border: 1px solid var(--general_0);
  border-radius: 0.25rem;
  min-width: 0;

  &-textarea,
  &-mask {
    display: block;
    width: 100%;
    max-height: 12.75rem; // In edit mode, this is overridden by the inline styles.
    font-size: 1rem;
    word-wrap: break-word;
  }

  &-textarea {
    resize: none;
    overflow: hidden;
    height: 2.75rem;
    min-height: 2.75rem;
    background-color: transparent;
    border: none;
    padding: 0.5rem;
    overflow-y: auto;

    &::-webkit-scrollbar {
      display: none;
    }

    &:focus {
      box-shadow: 0 0 0 2px transparent;
    }
  }

  &-mask {
    position: absolute;
    top: 1rem;
    left: 0;
    opacity: 0;
    pointer-events: none;
    height: auto;
    white-space: pre-line;
    min-height: 0;
    overflow-y: hidden;
  }

  &-btn {
    padding: 0.5rem;
    padding-right: 1rem;
    color: $general_2;
    height: 100%;
    border-radius: 0 $radius $radius 0;

    &:focus {
      box-shadow: none;
      color: $text_1;
    }
  }

  &.is-editing {
    margin: 0;
    padding: 0;

    .c-send-actions {
      position: relative;
      margin: 0.5rem 0;
      height: auto;
      display: flex;
      flex-direction: column;
      row-gap: 0.75rem;
      justify-content: flex-end;

      .c-edit-toolbar {
        display: flex;
        width: 100%;
        justify-content: space-between;
        align-items: center;
      }

      .c-other-addons {
        margin-right: 0.25rem;
      }

      .c-edit-actions {
        display: inline-flex;
        margin-right: 0.5rem;
        margin-left: 0.5rem;
        justify-content: flex-end;
        flex-shrink: 0;
      }

      @include from($chat-narrow-screen) {
        flex-direction: row;

        .c-edit-toolbar {
          flex-grow: 1;
        }
      }
    }

    .is-outlined {
      margin-right: 0.5rem;
    }

    &:disabled {
      cursor: not-allowed;

      .c-send-textarea,
      .c-addons-editing,
      .c-edit-actions .is-outlined {
        opacity: 0.5;
        pointer-events: none;
      }
    }
  }
}

.inputgroup.is-editing .c-send-mask {
  top: 0;
}

.primary-ctas {
  display: flex;
  align-items: center;

  .addons {
    margin-right: 0.5rem;
  }
}

.inputgroup .addons {
  position: relative;
  margin-left: 0.25rem;

  &.c-addons-editing {
    display: flex;
    width: 100%;
  }

  button.is-icon:focus {
    box-shadow: none;
    border: none;
  }

  button.is-icon:first-child:last-child {
    width: 1.825rem;
  }
}

.c-file-attachment-btn {
  position: relative;
  overflow: hidden;

  input {
    position: absolute;
    width: 100%;
    height: 100%;
    opacity: 0;
    cursor: pointer;
  }
}

.c-edit-action-wrapper {
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.icon-smile-beam::before {
  font-weight: 400;
}

.c-reply-wrapper {
  display: table;
  table-layout: fixed;
  width: 100%;
  position: absolute;
  top: -2.1rem;
}

.c-reply {
  display: table-cell;
  background-color: $general_2;
  padding: 0.4rem 2rem 0.5rem 0.5rem;
  border-radius: 0.3rem 0.3rem 0 0;
  margin-bottom: -0.2rem;
  white-space: nowrap;
  text-overflow: ellipsis;
  overflow: hidden;
  font-size: 0.75rem;
  font-size: $size_5;
  color: $text_1;
}

.c-jump-to-latest {
  display: flex;
  align-items: center;
  justify-content: center;
  background-color: $general_2;
  padding: 0.2rem;
  border-radius: 0.3rem 0.3rem 0 0;
  font-size: $size_5;
  color: $text_1;
  text-align: center;
  cursor: pointer;
  position: absolute;
  left: 0;
  right: 0;
  top: -2.125rem;
}

.c-segment-selection {
  background-color: $general_2;
  border: 1px solid var(--general_0);
  border-radius: 0.3rem 0.3rem 0 0;
  position: absolute;
  left: 0;
  right: 0;
  top: 0;
  transform: translateY(-100%);
  overflow-y: auto;
  overflow-x: hidden;
  max-height: 12.25rem;

  &.is-above-replying-message {
    top: -2.3rem;
    border-radius: 0.3rem;
  }

  .c-mention-user,
  .c-mention-channel {
    display: flex;
    align-items: center;
  }

  .c-emoji-insertion {
    display: block;
  }

  .c-mention-user,
  .c-mention-channel,
  .c-emoji-insertion {
    padding: 0.2rem 0.4rem;
    cursor: pointer;

    &.is-selected {
      background-color: $primary_2;
    }
  }

  .c-username,
  .c-display-name,
  .c-channel-name {
    margin-left: 0.3rem;
  }

  .c-display-name {
    color: $text_1;
  }

  .c-channel-icon {
    font-size: 0.875em;
  }
}

.c-clear {
  position: absolute;
  right: 0.2rem;
  top: 0.2rem;
}

.c-send-button {
  color: $white;
  background: $general_0;
  margin-right: 0.5rem;
  margin-bottom: 0.5rem;
  height: 2rem;
  width: 2rem;
  display: flex;
  justify-content: center;
  align-items: center;
  border-radius: 0.25rem;
  padding: 0;
  min-height: 0;

  &.isActive:not(:disabled) {
    background: $primary_0;

    &:hover {
      color: $general_1;
      cursor: pointer;
    }
  }
}

.c-typing-indicator {
  position: absolute;
  bottom: 0.2rem;
  left: 1rem;
  display: block;
  font-size: 0.675rem;
  padding: 0.25rem 0.25rem;
}

@media (hover: none) and (pointer: coarse) {
  // fix for some mobile-specific issue: https://github.com/okTurtles/group-income/issues/1934
  .c-send-textarea {
    padding-bottom: 1rem;
    height: 3.25rem;
  }

  .c-send-actions {
    button.is-icon:focus,
    button.is-icon:hover:not(:disabled) {
      color: $general_0 !important;
    }
  }
}
</style>
