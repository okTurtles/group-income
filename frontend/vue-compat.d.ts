// The build resolves `vue` to `@vue/compat` (see the aliases in Gruntfile.js), which adds
// a default export with Vue 2's global API to what `vue` exports.
// Reference: https://github.com/vuejs/core/tree/main/packages/vue-compat#installation
declare module 'vue' {
  import type { CompatVue } from '@vue/runtime-dom'
  const Vue: CompatVue
  export default Vue
  export * from '@vue/runtime-dom'
  const { configureCompat } = Vue
  export { configureCompat }
}
