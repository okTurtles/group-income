export function installVuePlugins (app) {
  // Setup vue2-touch-events
  if ('ontouchstart' in window || 'msMaxTouchPoints' in navigator) {
    import('vue2-touch-events').then(Vue2TouchEvents => app.use(Vue2TouchEvents.default))
  } else app.directive('touch', {})
}
