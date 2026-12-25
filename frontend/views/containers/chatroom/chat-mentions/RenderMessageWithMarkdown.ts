import sbp from '@sbp/sbp'
import { L } from '@common/common.js'
import { renderMarkdown } from '@view-utils/markdown-utils.ts'
import { validateURL, logExceptNavigationDuplicated } from '@view-utils/misc.ts'
import { OPEN_TOUCH_LINK_HELPER } from '@utils/events.js'
import { htmlStringToDomObjectTree } from './chat-mentions-utils.ts'
import RenderMessageText from './RenderMessageText.vue'
import CodeFence from './CodeFence.vue'
import { EMOJI_REGEX } from '@utils/constants.ts'

// reference (Vue render function): https://v2.vuejs.org/v2/guide/render-function
const RenderMessageWithMarkdown: any = {
  name: 'RenderMessageWithMarkdown',
  props: {
    text: {
      type: String,
      required: true,
      default: ''
    },
    edited: Boolean,
    isReplyingMessage: Boolean
  },
  render: function (createElement: any): any {
    const { text, edited = false, isReplyingMessage = false } = this.$props
    const isOnlyEmojis = text.replace(EMOJI_REGEX, '').trim().length === 0
    const domTree = htmlStringToDomObjectTree(renderMarkdown(text))

    // Turns a dom tree object structure into the equivalent recursive createElement(...) call structure.
    const recursiveCall = (entry: any): any => {
      if (entry.tagName) {
        const hasChildren = Array.isArray(entry.children)
        const isCodeElement = entry.tagName === 'CODE'
        const routerOptions = { isInAppRouter: false, route: '', href: '' }

        if (entry.tagName === 'A' && entry.attributes.href) {
          const { href } = entry.attributes
          const { url, isHttpValid } = validateURL(href, true)
          const appRouteBase = this.$router.options.base
          const appOrigin = document.location.origin + appRouteBase

          if (isHttpValid && url.href.startsWith(appOrigin)) {
            const path = url.pathname.split(appRouteBase)[1]
            // A string, because the router would encode the hash of a route object again.
            routerOptions.route = path + url.search + url.hash
            routerOptions.href = this.$router.resolve(routerOptions.route).href
            routerOptions.isInAppRouter = true
          }
        }

        // Special handling for code fence block.
        if (entry.tagName === 'PRE' && entry.children?.length === 1 && entry.children[0].tagName === 'CODE') {
          const codeContent = entry.children[0].text
          return createElement(CodeFence, {
            props: {
              content: codeContent
            }
          })
        }

        const opts = routerOptions.isInAppRouter
          ? {
              class: 'link',
              attrs: { href: routerOptions.href },
              on: {
                click: (e) => {
                  routerOptions.route && this.$router.push(routerOptions.route).catch(logExceptNavigationDuplicated)
                  e?.preventDefault()
                },
                touchhold: (e) => {
                  routerOptions.href && sbp('okTurtles.events/emit', OPEN_TOUCH_LINK_HELPER, routerOptions.href)
                  e?.preventDefault()
                }
              }
            }
          : { attrs: entry.attributes || {} }

        return createElement(
          entry.tagName.toLowerCase(),
          opts,
          hasChildren
            ? entry.children.map(child => recursiveCall(child))
            : isCodeElement ? entry.text : undefined
        )
      } else if (entry.text) {
        return createElement(
          RenderMessageText,
          {
            attrs: entry.attributes || {},
            props: {
              text: entry.text,
              tag: 'span'
            }
          }
        )
      }
    }

    return createElement(
      'div',
      {
        class: {
          'c-replying': isReplyingMessage,
          'custom-markdown-content': true,
          'has-only-emojis': isOnlyEmojis
        },
        attrs: { ...(this.$attrs || {}) } // In Vue 3, this.$attrs contain event listeners too as a form of on[eventName] (e.g. onClick)
      },
      [
        ...domTree.map(entry => recursiveCall(entry)),
        edited && createElement(
          'span',
          {
            class: { 'c-edited': true }
          },
          L('(edited)')
        )
      ].filter(Boolean)
    )
  }
}

export default RenderMessageWithMarkdown
