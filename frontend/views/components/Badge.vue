<template lang="pug">
span.c-badge(
  :class='`is-${type}`'
  :aria-label='getAriaLabel()'
  role='alert'
)
  slot
</template>

<script>
import { L } from '@common/common.js'

export default {
  name: 'Badge',
  props: {
    type: {
      default: 'default',
      validator: (type) => ['default', 'compact'].indexOf(type) !== -1
    }
  },
  methods: {
    // A method and not a computed prop, because `$slots` isn't reactive:
    // a computed prop could keep returning the old number.
    getAriaLabel () {
      const num = this.$slots.default ? this.$slots.default()[0].children : ''
      return L('{num} new notifications', { num })
    }
  }
}
</script>

<style lang="scss" scoped>
@import "@assets/style/_variables.scss";

.c-badge {
  display: flex;
  position: absolute;
  top: -0.25rem;
  right: -0.25rem;
  align-items: center;
  background-color: $danger_0;
  border: 1px solid $background;
  border-radius: 50%;
  color: $background;
  font-size: 0.7rem;
  font-weight: 600;
  justify-content: center;
  height: 1rem;
  line-height: 0.2; // Force pixel alignment in Chrome.
  min-width: 1rem; // Allow expansion when several digits must be displayed.
  padding: 0 2px 1px 1px; // Prevent contents from touching rounded corners.

  &.is-compact {
    top: 0;
    right: 0;
    min-width: 0.5rem;
    height: 0.5rem;
    font-size: 0;
  }
}
</style>
