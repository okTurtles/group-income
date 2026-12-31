import { useVuelidate } from '@vuelidate/core'

/**
Sets up vuelidate for a component with a `validations` option:

  import { setupValidation } from '@view-utils/setupValidation.ts'

  setup: setupValidation,
  validations: { form: { ... } }

The validation state is then available as `v$`.

**NOTE:** Why `v$` instead of the usual `$v`?
Vue 3 doesn't allow `setup()` to return names that start with `$`, so the vuelidate docs use `v$` instead.
Props can't start with `$` either, so use `v$` when passing the validation state to a child component too.
Reference: https://vuelidate-next.netlify.app/migration_guide.html#v-instead-of-v

`setup` has to be set on each component, because Vue 3 ignores `setup()` in mixins.
*/

// `$scope: false` keeps each form's validation separate.
// By default, a parent form is also invalid when a form in one of its child components is.
export const setupValidation = () => ({ v$: useVuelidate({ $scope: false }) })
