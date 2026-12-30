// Gives `this.$store` a type in Vue components. Vuex 4 no longer does this by itself.
// Reference: https://vuex.vuejs.org/guide/typescript-support.html#typing-store-property-in-vue-component
import type { Store } from 'vuex'

declare module '@vue/runtime-core' {
  interface ComponentCustomProperties {
    $store: Store<any>
  }
}
