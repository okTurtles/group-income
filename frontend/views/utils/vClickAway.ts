// Local directive that calls a method when the user clicks outside of the element.
//
// Adapted from 'vue-clickaway' v2.2.2 (https://github.com/simplesmiler/vue-clickaway), which only supports Vue 2.
// Includes only the parts this app needs.
//
// Script:
//         directives: { onClickaway }
//
// Markup:
//         .c-menu(v-on-clickaway='closeMenu')

const listeners: WeakMap<HTMLElement, (ev: MouseEvent) => void> = new WeakMap()

function addListener (el: HTMLElement, callback: (ev: MouseEvent) => void) {
  // The element is often rendered in response to a click, and that same click then reaches the
  // document after the listener below is added. Ignore it, or the element would close as it opens.
  let isInitialClickOver = false
  setTimeout(() => { isInitialClickOver = true }, 0)

  const listener = (ev: MouseEvent) => {
    // composedPath() tells whether 'el' contained the target at the time of the click.
    // 'el.contains()' doesn't work if the target has been removed from the DOM since then.
    if (isInitialClickOver && !ev.composedPath().includes(el)) {
      callback(ev)
    }
  }

  listeners.set(el, listener)
  document.documentElement.addEventListener('click', listener)
}

function removeListener (el: HTMLElement) {
  const listener = listeners.get(el)
  if (listener) {
    document.documentElement.removeEventListener('click', listener)
    listeners.delete(el)
  }
}

export const onClickaway = {
  beforeMount (el: HTMLElement, binding: any) {
    addListener(el, binding.value)
  },
  updated (el: HTMLElement, binding: any) {
    if (binding.value === binding.oldValue) return
    removeListener(el)
    addListener(el, binding.value)
  },
  unmounted (el: HTMLElement) {
    removeListener(el)
  }
}
