export function installVuePlugins (app) {
  // Setup vue3-touch-events
  if ('ontouchstart' in window || 'msMaxTouchPoints' in navigator) {
    // The library's default `swipeTolerance` is 100px, which makes swiping a message to reply feel hard.
    import('vue3-touch-events').then(Vue3TouchEvents => app.use(Vue3TouchEvents.default, { swipeTolerance: 30 }))
  } else app.directive('touch', {})
}
