// Keeps 'state.isAppIdle' up to date: it's true when the user hasn't interacted with the app for 'idleTime' ms.
//
// Adapted from 'idle-vue' v2.0.5 (https://github.com/soixantecircuits/idle-vue), which only supports Vue 2, and
// 'idle-js' v0.1.3 (https://github.com/soixantecircuits/idle-js), the library it uses for timing.
// Includes only the parts this app needs.

const ACTIVITY_EVENTS = ['mousemove', 'keydown', 'mousedown', 'touchstart']
let isStarted = false

export function startIdleTracker (store: any, idleTime: number) {
  // This is called on every login, but the tracker keeps running after a logout.
  if (isStarted) return
  isStarted = true

  let timeoutId: ReturnType<typeof setTimeout>

  const restartTimer = () => {
    clearTimeout(timeoutId)
    timeoutId = setTimeout(() => store.commit('setIsAppIdle', true), idleTime)
  }

  // The app counts as idle until the first interaction.
  store.commit('setIsAppIdle', true)
  restartTimer()
  for (const event of ACTIVITY_EVENTS) {
    window.addEventListener(event, () => {
      if (store.state.isAppIdle) store.commit('setIsAppIdle', false)
      restartTimer()
    })
  }
}
