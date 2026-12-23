/*
* Style tag overload because Vue is trying to compile
* the content inside the tag otherwise
*/
export function installVStyle (app) {
  app.component('v-style', {
    render: function (createElement) {
      return createElement('style', this.$slots.default)
    }
  })
}
