'use strict'

import { L, LTags } from '@common/common.js'
import dompurify from 'dompurify'
import { h } from 'vue'
import { defaultConfig as defaultDompurifyConfig } from './vSafeHtml.js'

/**
 * Allow 'href' and 'target' attributes to avoid breaking our hyperlinks,
 * but keep sanitizing their values.
 * See https://github.com/cure53/DOMPurify#can-i-configure-dompurify
 */
const dompurifyConfig = {
  ...defaultDompurifyConfig,
  ALLOWED_ATTR: ['class', 'href', 'rel', 'target'],
  ALLOWED_TAGS: ['a', 'b', 'br', 'button', 'em', 'i', 'p', 'small', 'span', 'strong', 'sub', 'sup', 'u'],
  RETURN_DOM_FRAGMENT: false
}

function sanitize (inputString) {
  return dompurify.sanitize(inputString, dompurifyConfig)
}

// Reference: https://vuejs.org/guide/extras/render-function.html#functional-components
function I18n (props, { attrs, slots }) {
  const text = slots.default()[0].children
  const data = { ...attrs }
  const translation = L(text, props.args || {})
  if (!translation) {
    console.warn('The following i18n text was not translated correctly:', text)
    return h(props.tag, data, text)
  }
  // Prevent reverse tabnabbing by including `rel="noopener noreferrer"` when rendering as an outbound hyperlink.
  if (props.tag === 'a' && data.target === '_blank') {
    data.rel = 'noopener noreferrer'
  }
  data.innerHTML = sanitize(translation)
  return h(props.tag, data)
}

I18n.props = {
  args: [Object, Array],
  tag: {
    type: String,
    default: 'span'
  }
}
// The attributes are already passed to `h()` above. Without this, Vue would add them to the element once more,
// and they would override the `rel` that we set.
I18n.inheritAttrs = false
// `@vue/compat` leaves `class` and `style` out of `attrs` by default, as Vue 2 did.
// TODO: remove in Step 12, when `INSTANCE_ATTRS_CLASS_STYLE` is switched off in `main.ts`.
I18n.compatConfig = { INSTANCE_ATTRS_CLASS_STYLE: false }

export function installI18n (app) {
  app.config.globalProperties.L = L
  app.config.globalProperties.LTags = LTags

  app.component('i18n', I18n)
}
