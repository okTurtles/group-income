import type { App } from 'vue'

// Register a global custom directive called `v-error`
// to automatically display vuelidate error messages
//
// Config:
//         validations: {
//           form: {
//             incomeAmount: {
//               [L('field is required')]: required,
//               [L('cannot be negative')]: v => v >= 0,
//               [L('cannot have more than 2 decimals')]: decimals(2)
//             },
//
// Markup:
//         i18n.label(tag='label') Enter your income:
//         input.input.is-primary(
//           type='text'
//           v-model='v$.form.incomeAmount.$model'
//           :class='{error: v$.form.incomeAmount.$error}'
//           v-error:incomeAmount='{ tag: "p", attrs: { "data-test": "badIncome" } }'
//         )

export function installVError (app: App) {
  // `as any` because these are Vue 2's hook names, which Vue 3's types don't know.
  app.directive('error', {
    inserted (el, binding, vnode: any) {
      if (!binding.arg) {
        throw new Error(`v-error: missing argument on ${el.outerHTML}`)
      }
      if (!vnode.context.v$.form[binding.arg]) {
        throw new Error(`v-error: vuelidate doesn't have validation for ${binding.arg}`)
      }
      const opts = binding.value || {}
      const pErr = document.createElement(opts.tag || 'span')
      for (const attr in opts.attrs) {
        pErr.setAttribute(attr, opts.attrs[attr])
      }
      pErr.classList.add('error', 'is-hidden')
      el.insertAdjacentElement('afterend', pErr)
    },
    update (el, binding, vnode: any) {
      const field = vnode.context.v$.form[binding.arg]
      // While an async rule is running, the field isn't known to be invalid yet.
      if (field.$error && !field.$pending) {
        // $errors also has the errors of nested fields. The name of a rule is its error message.
        const error = field.$errors.find(({ $propertyPath }) => $propertyPath === field.$path)
        if (error) (el.nextElementSibling as HTMLElement).innerText = error.$validator
        el.nextElementSibling.classList.remove('is-hidden')
      } else {
        el.nextElementSibling.classList.add('is-hidden')
      }
    },
    unbind (el) {
      el.nextElementSibling.remove()
    }
  } as any)
}
