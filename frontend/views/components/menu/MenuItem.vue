<template lang='pug'>
//
  MenuItem is a wrapper around ListItem with extra styles
  and to update MenuSelect when an option was selected.
list-item.c-menuItem(disable-radius='' v-bind='$attrs' @click='handleSelect')
  slot
</template>
<script>
import ListItem from '@components/ListItem.vue'
export default {
  name: 'MenuItem',
  inject: ['Menu'],
  components: { ListItem },
  inheritAttrs: false,
  methods: {
    handleSelect () {
      this.Menu.handleSelect(this.$attrs['item-id']) // Use $attrs to access passed props
    }
  }
}
</script>
<style lang="scss" scoped>
@import "@assets/style/_variables.scss";

.c-menuItem {
  width: 100%;

  :deep(.c-item-link) {
    height: 2rem;
    font-family: "Lato";

    i {
      color: $general_0;
    }

    &.is-active,
    &:hover,
    &:focus {
      background-color: $general_2;

      &::before {
        content: none;
      }
    }
  }
}
</style>
