<template lang="pug">
menu-parent.c-menu(@select='onItemSelect')
  menu-trigger.is-small.c-trigger-btn(:aria-label='buttonText')
    | {{ buttonText }}
    i.icon-angle-down.is-suffix

  menu-content.c-menu-content(:class='"bound-to-" + boundEdge')
    menu
      template(v-if='options')
        component(
          v-for='item in options'
          :key='item.id || item.name'
          :is='config.components[item.type]'
          v-bind='propObj(item)'
        ) {{ item.name }}

      slot(v-else)
</template>

<script>
import { markRaw } from 'vue'
import {
  MenuParent, MenuContent, MenuTrigger, MenuItem, MenuHeader
} from '@components/menu'

export default {
  name: 'ButtonDropdownMenu',
  emits: ['select'],
  components: {
    MenuParent,
    MenuTrigger,
    MenuContent
  },
  props: {
    buttonText: String,
    options: {
      type: Array
      /**
       * NOTE: Shape of the array must strictly follow below statement.
       *
       * - An item to be mapped to a 'menu-item' component:
       *  { type: 'item', id: string, name: string, icon: string, isDisabled?: boolean }
       *
       * - An item to be mapped to a 'menu-header' component:
       *  { type: 'header', name: string }
       */
    },
    boundEdge: {
      type: String,
      default: 'right',
      validator: val => ['left', 'right'].includes(val)
    }
  },
  methods: {
    propObj (item) {
      return item.type === 'item'
        ? {
            tag: 'button',
            'item-id': item.id,
            icon: item.icon,
            ...(item.isDisabled ? { 'disabled': true } : {})
          }
        : {}
    },
    onItemSelect (itemId) {
      this.$emit('select', itemId)
    }
  },
  data () {
    return {
      config: {
        // Vue makes everything in `data()` reactive, but component definitions never change, so they don't need it and
        // Vue warns about it. `markRaw` tells Vue to leave them as they are.
        // Reference: https://vuejs.org/api/reactivity-advanced.html#markraw
        components: markRaw({
          'item': MenuItem,
          'header': MenuHeader
        })
      }
    }
  }
}
</script>

<style lang="scss" scoped>
@import "@assets/style/_variables.scss";

.c-menu {
  position: relative;
  width: max-content;

  .c-menu-content {
    min-width: 100%;
    max-width: 16rem;
    width: max-content;
    top: 100%;
    margin-top: 0.5rem;
    margin-bottom: 1rem;
    left: unset;
    right: 0;

    &.bound-to-left {
      left: 0;
      right: unset;
    }

    :deep(.c-header) {
      font: {
        size: $size_5;
        weight: 400;
      }
      color: $text_1;
      line-height: 1rem;
    }

    :deep(.c-menuItem) {
      &:not(:last-child) {
        margin-bottom: 0.25rem;
      }

      .c-item-link {
        height: 1.875rem;
      }

      i {
        line-height: 1.2rem;
        width: 1.2rem;
        height: 1.2rem;
      }

      i,
      .c-item-slot {
        font-size: $size_4;
      }
    }
  }
}

.c-trigger-btn {
  i {
    transition: transform 250ms ease-in-out;
  }

  &.is-active > i {
    transform: rotate(180deg);
  }
}
</style>
