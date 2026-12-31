<template lang='pug'>
  modal-template(
    class='has-background'
    ref='modal'
    :a11yTitle='L("Sign up")'
    :loading='ephemeral.isSigningUp'
  )
    template(#title='')
      i18n Sign Up

    signup-form(@signup-status='onSignupStatusChange')

    template(#footer='')
      p
        i18n Already have an account?
        | &nbsp;
        i18n.link(tag='button' @click='showLoginModal' data-test='goToLogin') Log in
</template>

<script>
import sbp from '@sbp/sbp'
import { REPLACE_MODAL } from '@utils/events.js'
import ModalTemplate from '@components/modal/ModalTemplate.vue'
import SignupForm from '@containers/access/SignupForm.vue'

export default {
  name: 'Signup',
  components: {
    ModalTemplate,
    SignupForm
  },
  data () {
    return {
      ephemeral: {
        isSigningUp: false
      }
    }
  },
  methods: {
    onPostSubmit () {
      // The order matters here to ensure 'next=' query works, see the comment in `LoginModal.vue`.
      const next = this.$route.query.next ?? '/'
      this.$refs.modal.close()
      this.$router.push(next).catch(console.error)
    },
    onSignupStatusChange (status) {
      switch (status) {
        case 'submitting':
          this.ephemeral.isSigningUp = true
          break
        case 'success': {
          this.ephemeral.isSigningUp = false
          this.$nextTick(this.onPostSubmit)
          break
        }
        default: // 'error' status
          this.ephemeral.isSigningUp = false
      }
    },
    showLoginModal () {
      sbp('okTurtles.events/emit', REPLACE_MODAL, 'LoginModal')
    }
  }
}
</script>
