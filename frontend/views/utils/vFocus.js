// Register a global custom directive called `v-focus`
export function installVFocus (Vue) {
  Vue.directive('focus', {
    // When the bound element is inserted into the DOM...
    inserted: (el, args) => {
      // Focus the element
      if (!args || args.value !== false) el.focus()
    }
  })
}
