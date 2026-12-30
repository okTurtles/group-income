<template lang='pug'>
  button.is-loader(
    :type='type'
    ref='btn'
    v-bind='$attrs'
    @click='submit'
    :data-loading='ephemeral.isSubmitting || undefined'
    :disabled='disabled || ephemeral.isSubmitting'
  )
    slot
    i18n.sr-only(v-if='ephemeral.isSubmitting') Loading
</template>

<script>
/*
Use ButtonSubmit on buttons that will trigger an **async** action.

button-submit(
  @click='handleLogin'
) Login

This will display a spinner (the loading state) on the button while the login is happening.

The button has type="submit" to catch any way of form submission (ex: press Enter).

That way we don't need to use $refs on the parent.

// ❌ DO NOT do this, it's INCORRECT:
form(@submit.prevent='$refs.btnSubmit.click')

// ✅ DO this instead:
form(@submit.prevent='')

`@submit.prevent` prevents the original behavior of a form submit (page reload)
but it will still look for a submit element and its event handler (@click).

In this case ButtonSubmit is the submit element thanks to type="submit".
So, when pressing Enter, buttonSubmit(@click) gets called directly too.

More details about this approach:
https://github.com/okTurtles/group-income/pull/854/files#r388638068
*/
export default {
  name: 'ButtonSubmit',
  inheritAttrs: false,
  props: {
    disabled: Boolean,
    // The parent's @click handler. Vue passes `@click` as a prop called `onClick`, and declaring it here lets us await
    // the handler, which `$emit()` can't do. It also keeps the handler out of `$attrs`. Otherwise it would be attached
    // to the button as well, and run twice per click.
    // Reference: https://vuejs.org/guide/extras/render-function.html#v-on
    onClick: Function,
    type: {
      type: String,
      default: 'submit'
    }
  },
  data: () => ({
    ephemeral: {
      isSubmitting: false
    }
  }),
  methods: {
    async submit (event) {
      if (this.ephemeral.isSubmitting) {
        return
      }
      this.ephemeral.isSubmitting = true

      // Call the original @click handler, and wait for it if it's async.
      try {
        await this.onClick(event)
      } catch (error) {
        console.error('ButtonSubmit exception:', error)
      }

      this.ephemeral.isSubmitting = false
    },
    focus () {
      // Used to focus the btn from the parent (ex:GroupCreationModal)
      this.$refs.btn.focus()
    }
  }
}
</script>
