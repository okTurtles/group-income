<template lang='pug'>
  modal-template(
    class='has-background'
    ref='modal'
    :a11yTitle='L("Log in")'
    modalName='LoginModal'
    :loading='ephemeral.isLoggingIn'
  )
    template(#title='')
      i18n Log in

    login-form(@login-status='onLoginStatusChange')

    template(#footer='')
      p
        i18n Not on Group Income yet?
        | &nbsp;
        i18n.link(tag='button' @click='showSignupModal' data-test='goToSignup') Create an account
</template>

<script>
import sbp from '@sbp/sbp'
import { REPLACE_MODAL } from '@utils/events.js'
import LoginForm from '@containers/access/LoginForm.vue'
import ModalTemplate from '@components/modal/ModalTemplate.vue'

export default {
  name: 'LoginModal',
  components: {
    ModalTemplate,
    LoginForm
  },
  data () {
    return {
      ephemeral: {
        isLoggingIn: false
      }
    }
  },
  methods: {
    onPostSubmit () {
      // Closing the modal also navigates, to remove the modal's query from the URL. Vue Router navigations are
      // asynchronous and a new one cancels the pending one, so `push()` must come before close().
      const next = this.$route.query.next ?? '/'
      this.$refs.modal.close()
      this.$router.push(next).catch(console.error)
    },
    onLoginStatusChange (status) {
      switch (status) {
        case 'submitting':
          this.ephemeral.isLoggingIn = true
          break
        case 'success': {
          this.ephemeral.isLoggingIn = false
          this.$nextTick(this.onPostSubmit)
          break
        }
        default: // 'error' status
          this.ephemeral.isLoggingIn = false
      }
    },
    showSignupModal () {
      sbp('okTurtles.events/emit', REPLACE_MODAL, 'SignupModal')
    }
  }
}
</script>
