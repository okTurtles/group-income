<template lang='pug'>
message-base(
  v-bind='$props'
  @add-emoticon='addEmoticon($event)'
  @reply='$emit("reply")'
  @retry='$emit("retry")'
  @reply-message-clicked='$emit("scroll-to-replying-message")'
  @message-edited='editMessage'
  @message-is-editing='triggerEdit'
  @pin-to-channel='$emit("pin-to-channel")'
  @unpin-from-channel='$emit("unpin-from-channel")'
  @delete-attachment='deleteAttachment'
  @delete-message='$emit("delete-message")'
  :shouldRenderMarkdown='true'
)

</template>

<script>
import MessageBase from './MessageBase.vue'
import { MESSAGE_VARIANTS } from '@model/contracts/shared/constants.js'

export default {
  name: 'Message',
  // Declare the events this component emits, so that Vue doesn't also attach the parent's listeners for them
  // to the root component (`message-base`). It emits events with the same names, so the parent's handlers would run twice.
  // Reference: https://vuejs.org/guide/components/attrs.html#v-on-listener-inheritance
  emits: [
    'add-emoticon',
    'delete-attachment',
    'delete-message',
    'edit-message',
    'message-is-editing',
    'pin-to-channel',
    'reply',
    'retry',
    'scroll-to-replying-message',
    'unpin-from-channel'
  ],
  components: {
    MessageBase
  },
  props: {
    height: Number,
    messageHash: String,
    from: String,
    type: String,
    text: String,
    attachments: Array,
    who: String,
    currentUserID: String,
    avatar: [Object, String],
    datetime: {
      type: Date,
      required: true
    },
    updatedDate: {
      type: String,
      required: false
    },
    edited: Boolean,
    isEditing: Boolean,
    isSavingEdit: Boolean,
    uploadingAttachments: Boolean,
    variant: {
      type: String,
      validator (value) {
        return Object.values(MESSAGE_VARIANTS).indexOf(value) !== -1
      }
    },
    emoticonsList: {
      type: Object,
      default: function () {
        return null
      }
    },
    pinnedBy: String,
    isSameSender: Boolean,
    isGroupCreator: Boolean,
    isMsgSender: Boolean,
    isFocused: Boolean,
    replyingMessage: String
  },
  methods: {
    triggerEdit (status) {
      this.$emit('message-is-editing', status)
    },
    editMessage (newMessage) {
      this.$emit('edit-message', newMessage)
    },
    deleteAttachment (manifestCid) {
      this.$emit('delete-attachment', manifestCid)
    },
    moreOptions () {
      console.log('TODO MORE OPTIONS')
    },
    copyToClipBoard () {
      navigator.clipboard.writeText(this.text)
    },
    addEmoticon (emoticon) {
      this.$emit('add-emoticon', emoticon)
    }
  }
}
</script>

<style lang="scss" scoped>
@import "@assets/style/_variables.scss";
</style>
