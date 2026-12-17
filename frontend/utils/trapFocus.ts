const trapFocus = {
  data (): { focusableElements: string, focusedElement: HTMLElement | null } {
    return {
      // focusedElement used when $el is not available (ex: the tooltip)
      focusedElement: null,
      focusableElements: 'a[href], area[href], ' +
        'input:not([disabled]), select:not([disabled]), textarea:not([disabled]), ' +
        'button:not([disabled]), iframe, object, embed, [tabindex="0"], [contenteditable]'
    }
  },
  methods: {
    focusEl (el: HTMLElement = this.$el) {
      // prepare the element to be focused programmatically
      el.setAttribute('tabindex', '-1')
      // ...and focus it for keyboard/screen reader users
      el.focus()
    },
    trapFocus (e: KeyboardEvent) {
      const el = this.focusedElement || this.$el
      // Trap focus on modal while navigating through clickable elements only
      if (e.key === 'Tab') {
        // look for focusableChilds each time tab is pressed
        // to catch any element that may have changed disabled attr.
        // ex: submit button gets enabled or a form step changed.
        const focusableChilds: HTMLElement[] = Array.from(el.querySelectorAll(this.focusableElements))
        const firstFocusChild = focusableChilds[0]
        const lastFocusChild = focusableChilds[focusableChilds.length - 1]

        if (e.shiftKey) { // Shift + Tab
          if (document.activeElement === firstFocusChild || document.activeElement === el) {
            // tab backwards, so go back to last element
            e.preventDefault()
            lastFocusChild?.focus()
          }
        } else if (document.activeElement === lastFocusChild) {
          // tab forwards, so go back to first element
          e.preventDefault()
          firstFocusChild.focus()
        }
      }
    }
  }
}

export default trapFocus
