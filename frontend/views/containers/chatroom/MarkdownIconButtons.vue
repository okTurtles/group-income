<template lang='pug'>
  .addons.c-markdown-icon-buttons
    tooltip(
      :text='L("Bold")'
      v-bind='tooltipTriggerCommonProps'
    )
      button.is-icon(
        :aria-label='L("Bold style text")'
        @mousedown.prevent='emitFormatEvent("bold")'
      )
        i.icon-bold
    tooltip(
      :text='L("Italic")'
      v-bind='tooltipTriggerCommonProps'
    )
      button.is-icon(
        :aria-label='L("Italic style text")'
        @mousedown.prevent='emitFormatEvent("italic")'
      )
        i.icon-italic
    tooltip(
      :text='L("Code")'
      v-bind='tooltipTriggerCommonProps'
    )
      button.is-icon(
        :aria-label='L("Add code")'
        @mousedown.prevent='emitFormatEvent("code")'
      )
        i.icon-code
    tooltip(
      :text='L("Strikethrough")'
      v-bind='tooltipTriggerCommonProps'
    )
      button.is-icon(
        :aria-label='L("Add strikethrough")'
        @mousedown.prevent='emitFormatEvent("strikethrough")'
      )
        i.icon-strikethrough
    tooltip(
      :text='L("Link")'
      v-bind='tooltipTriggerCommonProps'
    )
      button.is-icon(
        :aria-label='L("Add link")'
        @mousedown.prevent='emitFormatEvent("link")'
      )
        i.icon-link
</template>

<script>
import Tooltip from '@components/Tooltip.vue'

export default {
  name: 'MarkdownIconButtons',
  components: {
    Tooltip
  },
  props: {
    isPhone: {
      type: Boolean,
      default: false
    }
  },
  computed: {
    tooltipTriggerCommonProps () {
      return {
        direction: 'top',
        triggerElementSelector: 'button.is-icon',
        deactivated: this.isPhone
      }
    }
  },
  methods: {
    emitFormatEvent (formatType) {
      this.$emit('format', formatType)
    }
  }
}
</script>
