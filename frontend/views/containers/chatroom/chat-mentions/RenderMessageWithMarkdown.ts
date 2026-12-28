import sbp from '@sbp/sbp'
import { h } from 'vue'
import { L } from '@common/common.js'
import { renderMarkdown } from '@view-utils/markdown-utils.ts'
import { validateURL, logExceptNavigationDuplicated } from '@view-utils/misc.ts'
import { OPEN_TOUCH_LINK_HELPER } from '@utils/events.js'
import { htmlStringToDomObjectTree } from './chat-mentions-utils.ts'
import RenderMessageText from './RenderMessageText.vue'
import CodeFence from './CodeFence.vue'
import { EMOJI_REGEX } from '@utils/constants.ts'

// reference (Vue render function): https://vuejs.org/guide/extras/render-function.html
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
  render (): any {
    const { text, edited = false, isReplyingMessage = false } = this.$props
    const isOnlyEmojis = text.replace(EMOJI_REGEX, '').trim().length === 0
    const domTree = htmlStringToDomObjectTree(renderMarkdown(text))

    // Turns a dom tree object structure into the equivalent recursive h(...) call structure.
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
          return h(CodeFence, { content: codeContent })
        }

        const opts = routerOptions.isInAppRouter
          ? {
              class: 'link',
              href: routerOptions.href,
              onClick: (e) => {
                routerOptions.route && this.$router.push(routerOptions.route).catch(logExceptNavigationDuplicated)
                e?.preventDefault()
              },
              onTouchhold: (e) => {
                routerOptions.href && sbp('okTurtles.events/emit', OPEN_TOUCH_LINK_HELPER, routerOptions.href)
                e?.preventDefault()
              }
            }
          : entry.attributes || {}

        return h(
          entry.tagName.toLowerCase(),
          opts,
          hasChildren
            ? entry.children.map(child => recursiveCall(child))
            : isCodeElement ? entry.text : undefined
        )
      } else if (entry.text) {
        return h(
          RenderMessageText,
          {
            ...(entry.attributes || {}),
            text: entry.text,
            tag: 'span'
          }
        )
      }
    }

    return h(
      'div',
      {
        class: {
          'c-replying': isReplyingMessage,
          'custom-markdown-content': true,
          'has-only-emojis': isOnlyEmojis
        }
      },
      [
        ...domTree.map(entry => recursiveCall(entry)),
        edited && h(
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
