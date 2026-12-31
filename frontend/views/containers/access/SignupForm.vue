<template lang='pug'>
form(data-test='signup' @submit.prevent='')
  label.field
    i18n.label Username
    input.input(
      :class='{error: v$.form.username.$error && !v$.form.username.$pending}'
      autocapitalize='off'
      name='username'
      ref='username'
      v-model.trim='form.username'
      @input='debounceField("username")'
      @blur='updateField("username")'
      data-test='signName'
      v-error:username='{ attrs: { "data-test": "badUsername" } }'
    )

  .c-password-fields-container
    password-form(:label='L("Password")' name='password' :v$='v$')

    password-form(:label='L("Confirm Password")' name='passwordConfirm' :v$='v$')

  label.checkbox
    input.input(
      type='checkbox'
      name='terms'
      v-model='form.terms'
      data-test='signTerms'
      @click.stop=''
    )
    i18n(
      :args='{ a_: `<a class="link" target="_blank" href="${linkToTerms}">`, _a: "</a>"}'
    ) I agree to the {a_}terms and conditions{_a}

  banner-scoped(ref='formMsg' allow-a)

  .buttons.is-centered
    button-submit(
      @click='signup'
      data-test='signSubmit'
      :disabled='v$.form.$invalid || v$.form.$pending'
    ) {{ L('Create an account') }}
</template>

<script>
import sbp from '@sbp/sbp'
import { L } from '@common/common.js'
import { helpers, maxLength, minLength, required } from '@vuelidate/validators'
import { setupValidation } from '@view-utils/setupValidation.ts'
import PasswordForm from '@containers/access/PasswordForm.vue'
import BannerScoped from '@components/banners/BannerScoped.vue'
import ButtonSubmit from '@components/ButtonSubmit.vue'
import {
  IDENTITY_PASSWORD_MIN_CHARS as passwordMinChars,
  IDENTITY_USERNAME_MAX_CHARS as usernameMaxChars
} from '@model/contracts/shared/constants.js'
import { requestNotificationPermission } from '@model/notifications/nativeNotification.ts'
import validationsDebouncedMixins from '@view-utils/validationsDebouncedMixins.ts'
import {
  allowedUsernameCharacters,
  noConsecutiveHyphensOrUnderscores,
  noLeadingOrTrailingHyphen,
  noLeadingOrTrailingUnderscore,
  noUppercase,
  noWhitespace
} from '@model/contracts/shared/validators.ts'
import { Secret } from '@chelonia/lib/Secret'
import ALLOWED_URLS from '@view-utils/allowedUrls.ts'

export const usernameValidations = {
  [L('A username is required.')]: required,
  [L('A username cannot contain whitespace.')]: noWhitespace,
  [L('A username can only contain letters, digits, hyphens or underscores.')]: allowedUsernameCharacters,
  [L('A username cannot exceed {maxChars} characters.', { maxChars: usernameMaxChars })]: maxLength(usernameMaxChars),
  [L('A username cannot contain uppercase letters.')]: noUppercase,
  [L('A username cannot start or end with a hyphen.')]: noLeadingOrTrailingHyphen,
  [L('A username cannot start or end with an underscore.')]: noLeadingOrTrailingUnderscore,
  [L('A username cannot contain two consecutive hyphens or underscores.')]: noConsecutiveHyphensOrUnderscores
}

export default {
  name: 'SignupForm',
  emits: ['signup-status'],
  setup: setupValidation,
  mixins: [
    validationsDebouncedMixins
  ],
  props: {
    // ButtonSubmit component waits until the `click` listener (which is `signup` function) is finished
    // This prop is something we could add to wait for it to be finished in `signup` process
    postSubmit: {
      type: Function,
      default: () => {}
    }
  },
  components: {
    PasswordForm,
    BannerScoped,
    ButtonSubmit
  },
  mounted () {
    // NOTE: nextTick is needed because debounceField is called once after the form is mounted
    this.$nextTick(() => {
      this.$refs.username.focus()
    })
  },
  data () {
    return {
      form: {
        username: '',
        password: '',
        passwordConfirm: '',
        terms: false,
        pictureBase64: ''
      },
      linkToTerms: ALLOWED_URLS.TERMS_PAGE,
      usernameAsyncValidation: {
        username: null,
        result: null,
        timer: null,
        resolveFn: null
      }
    }
  },
  methods: {
    async signup () {
      if (this.v$.form.$invalid || this.v$.form.$pending) {
        this.$refs.formMsg.danger(L('The form is invalid.'))
        return
      }
      try {
        this.$emit('signup-status', 'submitting')
        await sbp('gi.app/identity/signupAndLogin', {
          username: this.form.username,
          password: new Secret(this.form.password)
        })
        await this.postSubmit()
        this.$emit('signup-status', 'success')
        // Request notification permissions now (within short time window of user action:
        // https://github.com/whatwg/notifications/issues/108 )
        requestNotificationPermission({ enableIfGranted: true })
      } catch (e) {
        console.error('Signup.vue submit() error:', e)
        this.$refs.formMsg?.danger(e.message)
        this.$emit('signup-status', 'error')
      }
    }
  },
  // we use dynamic validation schema to support accessing this.usernameAsyncValidation
  validations () {
    return {
      form: {
        username: {
          ...usernameValidations,
          [L('This username is already being used.')]: helpers.withAsync((value) => {
            // Vuelidate also runs async rules again on $touch() and $reset(). Don't start a new lookup if the username is the same.
            if (value === this.usernameAsyncValidation.username) return this.usernameAsyncValidation.result
            this.usernameAsyncValidation.username = value
            this.usernameAsyncValidation.result = true
            if (!value) return true
            if (this.usernameAsyncValidation.timer) {
              clearTimeout(this.usernameAsyncValidation.timer)
            }
            if (this.usernameAsyncValidation.resolveFn) {
              this.usernameAsyncValidation.resolveFn(true)
              this.usernameAsyncValidation.resolveFn = null
            }
            this.usernameAsyncValidation.result = new Promise((resolve) => {
              this.usernameAsyncValidation.resolveFn = resolve
              this.usernameAsyncValidation.timer = setTimeout(async () => {
                try {
                  resolve(!await sbp('namespace/lookup', value, { skipCache: true }))
                } catch (e) {
                  console.warn('unexpected exception in SignupForm validation:', e)
                  resolve(true)
                }
              }, 1000)
            })
            return this.usernameAsyncValidation.result
          })
        },
        password: {
          [L('A password is required.')]: required,
          [L('Your password must be at least {minChars} characters long.', { minChars: passwordMinChars })]: minLength(passwordMinChars)
        },
        passwordConfirm: {
          [L('Passwords do not match.')]: (value, form) => value === form.password
        },
        terms: {
          [L('You need to agree to the terms and conditions.')]: (value) => {
            return Boolean(value)
          }
        }
      }
    }
  }
}
</script>

<style lang="scss" scoped>
@import "@assets/style/_variables.scss";

.c-password-fields-container {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  margin-top: 1.5rem;

  @include tablet {
    flex-direction: row;
    align-items: flex-start;
    gap: 1.5rem;
  }

  @include phone {
    margin-bottom: 1.5rem;
  }
}
</style>
