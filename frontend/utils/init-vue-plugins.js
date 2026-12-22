export function installVuePlugins (Vue) {
  // Setup vue2-touch-events
  if ('ontouchstart' in window || 'msMaxTouchPoints' in navigator) {
    import('vue2-touch-events').then(Vue2TouchEvents => Vue.use(Vue2TouchEvents.default))
  } else Vue.directive('touch', {})
}
