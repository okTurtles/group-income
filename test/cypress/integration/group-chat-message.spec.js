import { CHATROOM_GENERAL_NAME } from '../../../frontend/model/contracts/shared/constants.js'
import { CONNECTION_STATUS_CHANGED, OPEN_TOUCH_LINK_HELPER } from '../../../frontend/utils/events.js'
import { randomUserSuffix } from '../support/lib.js'

const API_URL = Cypress.config('baseUrl')
/**
 * Should import from this function from '../../../frontend/model/contracts/shared/functions.js'
 * But Cypress doesn't render files using Flowtype annotations
 * So copied that function and use it here
 * TODO: figure out how to import functions with type annotations in Cypress
 */
function makeMentionFromUsername (username) {
  return {
    me: `@${username}`,
    all: '@all'
  }
}

// Replaces a selector in the tab. `gi.actions/*` calls normally go to the
// service worker; a selector registered in the tab takes priority.
function overrideSelector (selector, makeStub) {
  cy.window().its('sbp').then(sbp => {
    if (!sbp('sbp/selectors/fn', selector)) sbp('sbp/selectors/unsafe', [selector])
    sbp('sbp/selectors/overwrite', { [selector]: makeStub(sbp) })
  })
}

function restoreSelector (selector) {
  cy.window().its('sbp').then(sbp => {
    if (sbp('sbp/selectors/fn', selector)) sbp('sbp/selectors/unregister', [selector])
  })
}

const groupName = 'Dreamers'
const additionalChannelName = 'bulgaria-hackathon'
const userId = randomUserSuffix()
const user1 = `user1${userId}`
const user2 = `user2${userId}`
const pollData = {
  question: 'What is your favourite coin?',
  options: ['Bitcoin', 'Ethereum', 'Solana', 'Not mentioned here']
}
let invitationLinkAnyone
let me

describe('Send/edit/remove/reply/pin/unpin messages & add/remove reactions inside group chat', () => {
  function switchUser (username) {
    cy.giSwitchUser(username)
    me = username
  }

  function openMessageEditor ({ fromMoreOptionsMenu = false } = {}) {
    cy.get('.c-message-menu').within(() => {
      cy.get('.c-actions').invoke('attr', 'style', 'display: flex').invoke('show').should('be.visible')
      if (fromMoreOptionsMenu) {
        cy.getByDT('menuTrigger').click({ force: true })
        cy.getByDT('editMessage').click({ force: true })
      } else {
        cy.get('.c-actions button[aria-label="Edit"]').click()
      }
    })
  }

  function editMessage (nth, message) {
    cy.getByDT('conversationWrapper').find(`[data-index="${nth - 1}"] > .c-message`).within(() => {
      openMessageEditor()
      cy.getByDT('messageInputWrapper').within(() => {
        cy.get('textarea').type(`{selectall}{del}${message}{enter}`)
      })
      cy.get('.c-text').should('contain', message)
      cy.get('.c-edited').should('contain', '(edited)')
    })
    cy.getByDT('conversationWrapper').find(`[data-index="${nth - 1}"] > .c-message.sent`).should('exist')
  }

  function editMessageWithFailedFirstSave (nth, message, { fromMoreOptionsMenu = false } = {}) {
    const messageSelector = `[data-index="${nth - 1}"] > .c-message`
    let pendingSave = null

    overrideSelector('gi.actions/chatroom/editMessage', () => () => new Promise((resolve, reject) => {
      pendingSave = { resolve, reject }
    }))

    cy.getByDT('conversationWrapper').find(messageSelector).within(() => {
      openMessageEditor({ fromMoreOptionsMenu })
      cy.getByDT('messageInputWrapper').within(() => {
        cy.get('textarea').type(`{selectall}{del}${message}`)
        cy.getByDT('saveEditing').click()
        cy.get('textarea').should('be.disabled').and('have.value', message)
        cy.getByDT('cancelEditing').should('be.disabled')
        cy.getByDT('saveEditing').should('be.disabled').and('have.attr', 'data-loading', 'true')
      })
    })

    cy.wrap(null)
      .should(() => { expect(pendingSave, 'edit request').to.not.equal(null) })
      .then(() => pendingSave.reject(new Error('Simulated failure while saving an edited message')))

    const failedSaveToast = ['.c-toast-container[data-area="chat-main"] .c-toast-card', "Couldn't save your changes. Please try again."]
    cy.contains(...failedSaveToast).find('.c-toast-close').click()
    cy.contains(...failedSaveToast).should('not.exist')

    cy.getByDT('conversationWrapper').find(messageSelector).within(() => {
      cy.getByDT('messageInputWrapper').within(() => {
        cy.get('textarea').should('not.be.disabled').and('have.value', message)
        cy.getByDT('cancelEditing').should('not.be.disabled')
        cy.getByDT('saveEditing').should('not.be.disabled').and('not.have.attr', 'data-loading')
      })
    })

    restoreSelector('gi.actions/chatroom/editMessage')

    cy.getByDT('conversationWrapper').find(messageSelector).within(() => {
      cy.getByDT('saveEditing').click()
      cy.getByDT('messageInputWrapper').should('not.exist')
      cy.get('.c-text').should('contain', message)
      cy.get('.c-edited').should('contain', '(edited)')
    })
    cy.getByDT('conversationWrapper').find(`[data-index="${nth - 1}"] > .c-message.sent`).should('exist')
  }

  function deleteMessage (nth, countAfter) {
    cy.getByDT('conversationWrapper').within(() => {
      // cy.get(`[data-index="${nth - 1}"]:visible > .c-message .c-message-menu .c-actions`).invoke('attr', 'style', 'display: flex').invoke('show')
      // cy.get(`[data-index="${nth - 1}"] > .c-message .c-message-menu .c-actions:visible`).getByDT('menuTrigger').click({ force: true })
      cy.get(`[data-index="${nth - 1}"]:visible > .c-message .c-message-menu .c-actions`).getByDT('menuContent').getByDT('deleteMessage').eq(0).click({ force: true })
      // cy.get(`[data-index="${nth - 1}"]:visible > .c-message .c-message-menu .c-actions`).invoke('hide').should('be.hidden')
    })

    cy.getByDT('modal').within(() => {
      cy.getByDT('modal-header-title').should('contain', 'Delete message')
      cy.getByDT('submitPrompt').click()
    })

    cy.getByDT('conversationWrapper').within(() => {
      cy.get(`[data-index="${nth - 1}"] > .c-message`).should('have.class', 'c-disappeared')
    })

    cy.getByDT('conversationWrapper').invoke('attr', 'data-length').should('eq', String(countAfter))
  }

  function pinMessage (nth, makeSureVisible = false) {
    if (makeSureVisible) {
      cy.getByDT('conversationWrapper').find(`[data-index="${nth - 1}"]`).scrollIntoView()
    }

    cy.getByDT('conversationWrapper').find(`[data-index="${nth - 1}"] > .c-message .c-actions [data-test="menuContent"] [data-test="pinToChannel"]`).click({ force: true })
    cy.getByDT('conversationWrapper').find(`[data-index="${nth - 1}"] > .c-message .c-pinned-wrapper`).should('contain', 'Pinned by you')
  }

  function unpinMessage (nth) {
    cy.getByDT('numberOfPinnedMessages').click()
    cy.getByDT('pinnedMessages').find(`.c-body>.c-pinned-message:nth-child(${nth})`).within(() => {
      cy.getByDT('unpinFromChannel').click()
    })

    cy.getByDT('modal').within(() => {
      cy.getByDT('modal-header-title').should('contain', 'Remove pinned message')
      cy.getByDT('submitPrompt').click()
    })
  }

  function sendEmoticon (nth, emojiCode, emojiCount) {
    cy.getByDT('conversationWrapper').find(`[data-index="${nth - 1}"] > .c-message`).within(() => {
      cy.get('.c-message-menu').within(() => {
        cy.get('.c-actions').invoke('attr', 'style', 'display: flex').invoke('show').should('be.visible')
        cy.get('.c-actions button[aria-label="Add reaction"]').click()
        cy.get('.c-actions').invoke('hide').should('be.hidden')
      })
    })
    cy.getByDT('emojiPicker').find(`button.emoji-mart-emoji[data-title="${emojiCode}"]`).eq(0).click()

    cy.getByDT('conversationWrapper').within(() => {
      cy.get(`[data-index="${nth - 1}"] > .c-message .c-emoticons-list`).should('exist')
      cy.get(`[data-index="${nth - 1}"] > .c-message .c-emoticons-list>.c-emoticon-wrapper`).should('have.length', emojiCount + 1)
    })
  }

  function deleteEmotion (nthMesage, nthEmoji, emojiCount) {
    const expectedEmojiCount = !emojiCount ? 0 : emojiCount + 1
    cy.getByDT('conversationWrapper').find(`[data-index="${nthMesage - 1}"] > .c-message`).within(() => {
      cy.get('.c-emoticons-list').should('exist')
      cy.get('.c-emoticons-list>.c-emoticon-wrapper').should('have.length', emojiCount + 2)
      cy.get(`.c-emoticons-list>.c-emoticon-wrapper:nth-child(${nthEmoji})`).click()
    })

    cy.getByDT('conversationWrapper').within(() => {
      cy.get(`[data-index="${nthMesage - 1}"] > .c-message .c-emoticons-list>.c-emoticon-wrapper`).should('have.length', expectedEmojiCount)
    })
  }

  function checkMessageBySender (index, sender, message) {
    cy.getByDT('conversationWrapper').within(() => {
      cy.get('.c-message').eq(index).find('.c-who > span:first-child').should('contain', sender)
      cy.get('.c-message').eq(index).find('.c-text').should('contain', message)
    })
  }

  function replyToMessage (nth, message) {
    cy.get(`[data-test="conversationWrapper"] [data-index="${nth - 1}"] > .c-message .c-message-menu .c-actions button[aria-label="Reply"]`).click({ force: true })

    cy.getByDT('messageInputWrapper').within(() => {
      cy.get('textarea').should('exist')
      cy.get('.c-reply-wrapper').should('exist')
    })

    cy.giSendMessage(me, message)
  }

  function votePoll (nthForMessage, nthForOption) {
    cy.get(`[data-index="${nthForMessage - 1}"] > .c-message`).within(() => {
      cy.get('fieldset').within(() => {
        cy.get(`label.c-poll-option:nth-child(${nthForOption})`).click()
      })

      cy.get('.c-buttons-container').within(() => {
        cy.getByDT('submit').click()
      })
    })
  }

  function changeVote (nthForMessage, nthForOption) {
    cy.get(`[data-index=${nthForMessage - 1}] > .c-message`).within(() => {
      cy.get('.c-poll-container .c-poll-menu').within(() => {
        cy.getByDT('menuTrigger').click()
        cy.getByDT('menuContent').should('be.visible').within(() => {
          cy.getByDT('changeVote').click()
        })
      })
    })

    votePoll(nthForMessage, nthForOption, true)
  }

  it(`user1 creates '${groupName}' group and sends/edits messages in "${CHATROOM_GENERAL_NAME}"`, () => {
    cy.visit('/')
    cy.giSignup(user1, { bypassUI: true })
    me = user1

    cy.giCreateGroup(groupName, { bypassUI: true })

    cy.giRedirectToGroupChat()
    cy.getByDT('channelName').should('contain', CHATROOM_GENERAL_NAME)
    cy.getByDT('channelsList').within(() => {
      cy.get('ul').children().should('have.length', 1)
    })
    cy.giCheckIfJoinedChatroom(CHATROOM_GENERAL_NAME, me)

    cy.giSendMessage(me, `Welcome to the ${groupName}!`)
    cy.giSendMessage(me, 'We are going to make the world better!')
    editMessage(3, 'We are helping each other to make the world better!')

    cy.getByDT('dashboard').click()
    cy.giGetInvitationAnyone().then(url => {
      invitationLinkAnyone = url
    })

    cy.giLogout()
  })

  it(`user2 joins ${groupName} group and sends/deletes/edits messages in "${CHATROOM_GENERAL_NAME}"`, () => {
    cy.giAcceptGroupInvite(invitationLinkAnyone, {
      username: user2,
      existingMemberUsername: user1,
      groupName: groupName,
      shouldLogoutAfter: false,
      bypassUI: true
    })
    me = user2

    cy.giRedirectToGroupChat()
    cy.giSendMessage(me, 'Oh, yes. I have joined the group now.')
    deleteMessage(5, 4)
    cy.giSendMessage(me, 'Anyone here?')
    editMessage(5, 'Hello everyone. Thanks for inviting me to this group.')
  })

  it('user2 sees totally 5 messages', () => {
    cy.getByDT('conversationWrapper').invoke('attr', 'data-length').should('eq', '5')

    checkMessageBySender(0, user1, `Joined ${CHATROOM_GENERAL_NAME}`)
    checkMessageBySender(1, user1, `Welcome to the ${groupName}!`)
    checkMessageBySender(2, user1, 'We are helping each other to make the world better!')
    checkMessageBySender(3, user2, `Joined ${CHATROOM_GENERAL_NAME}`)
    checkMessageBySender(4, user2, 'Hello everyone. Thanks for inviting me to this group.')
  })

  it('user2 confirms a copied link with a toast', () => {
    const toasts = '.c-toast-container[data-area="chat-main"]'
    // Not chained on `cy.get(toasts)`: `.contains()` would then search inside
    // the container, where the container's own selector doesn't match
    const copiedToast = [`${toasts} .c-toast-card`, 'Copied to clipboard']

    cy.window().then(win => {
      // The stub keeps the test independent of the clipboard permission and of the window focus
      if (win.navigator.clipboard) cy.stub(win.navigator.clipboard, 'writeText').resolves()
      win.sbp('okTurtles.events/emit', OPEN_TOUCH_LINK_HELPER, 'https://example.com/')
    })
    cy.get('.c-touch-link-helper.is-active .c-panel-menu-item').contains('Copy link').click()
    cy.get('.c-touch-link-helper').should('not.have.class', 'is-active')

    cy.get(toasts).should('have.attr', 'aria-live', 'polite')
    cy.contains(...copiedToast)
    cy.contains('[data-test="bannerGeneral"]', 'Copied to clipboard').should('not.exist')
    // It closes by itself, without covering the send area for the next tests
    cy.contains(...copiedToast).should('not.exist')
  })

  it('user2 gets general banner messages through a live region that is always rendered', () => {
    const liveRegion = '[data-test="bannerLiveRegion"]'
    const danger = 'Test danger banner'

    cy.get(liveRegion)
      .should('have.attr', 'role', 'status')
      .and('have.attr', 'aria-live', 'polite')
      .and('have.attr', 'aria-atomic', 'true')
    cy.window().its('sbp').then(sbp => sbp('gi.ui/dangerBanner', `${danger} <a class="link" href="#">with a link</a>`))
    cy.getByDT('bannerGeneral').should('contain', danger).and('not.have.attr', 'aria-live')
    // Plain text: a link in the hidden region would be an invisible tab stop
    cy.get(liveRegion).should('have.text', `${danger} with a link`)
    cy.window().its('sbp').then(sbp => sbp('gi.ui/clearBanner'))
    cy.contains('[data-test="bannerGeneral"]', danger).should('not.exist')
    cy.get(liveRegion).should('exist').and('not.contain', danger)
  })

  it('user2 restarts the reconnection cycle from the connection banner', () => {
    // `CONNECTION_STATUS_SELECTOR` and `CONNECTION_RESTART_SELECTOR`, which
    // are in a file with Flow annotations
    const statusSelector = 'sw/connection/status'
    const restartSelector = 'sw/connection/restart'
    const banner = '[data-test="bannerGeneral"]'
    const restarts = []
    // The service worker's status as the banner gets it, until restored: a
    // connection waiting out a back-off
    overrideSelector(statusSelector, () => () => {
      const now = Date.now()
      return { at: now, source: 'chelonia', state: 'reconnecting', since: now, wanted: 1, missing: [], pending: [], oldestPendingSince: null, unsubscribedSince: null, degraded: false, refused: false, heals: 0 }
    })
    overrideSelector(restartSelector, () => (reason) => {
      restarts.push(reason)
      return 'nothing-to-do'
    })
    // Applied right away, as broadcast by the service worker
    const broadcastStatus = () => cy.window().its('sbp').then(sbp => {
      return Promise.resolve(sbp(statusSelector)).then(status => sbp('okTurtles.events/emit', CONNECTION_STATUS_CHANGED, status))
    })
    broadcastStatus()

    cy.contains(banner, 'Trying to reconnect...')
    cy.getByDT('bannerAction').should('have.text', 'Retry now').and('have.attr', 'type', 'button').click()
    // Inactive while the restart runs, for at least a second, but not
    // `disabled`, which would move the focus to the body
    cy.getByDT('bannerAction').should('have.attr', 'aria-disabled', 'true').and('not.have.attr', 'disabled')
    cy.focused().should('have.attr', 'data-test', 'bannerAction')
    cy.wrap(null).should(() => {
      expect(restarts, 'restarts requested').to.deep.equal(['retry-button'])
    })
    // The banner follows the status, still reconnecting
    cy.getByDT('bannerAction').should('not.have.attr', 'aria-disabled')
    cy.focused().should('have.attr', 'data-test', 'bannerAction')

    restoreSelector(restartSelector)
    restoreSelector(statusSelector)
    broadcastStatus()
    cy.contains(banner, 'Trying to reconnect...').should('not.exist')
    cy.getByDT('bannerAction').should('not.exist')
  })

  it('user2 replaces a connection whose subscriptions are refused from the connection banner', () => {
    const statusSelector = 'sw/connection/status'
    const restartSelector = 'sw/connection/restart'
    const banner = '[data-test="bannerGeneral"]'
    const refused = 'Some updates are not arriving. New messages may not show up.'
    const restarts = []
    // An open connection on which the server keeps refusing a subscription,
    // until restored
    overrideSelector(statusSelector, () => () => {
      const now = Date.now()
      return { at: now, source: 'chelonia', state: 'open', since: now - 60e3, wanted: 2, missing: ['zRefusedContract'], pending: [], oldestPendingSince: null, unsubscribedSince: now - 60e3, degraded: false, refused: true, heals: 4 }
    })
    overrideSelector(restartSelector, () => (reason) => {
      restarts.push(reason)
      return 'reconnecting'
    })
    // Applied right away, as broadcast by the service worker
    const broadcastStatus = () => cy.window().its('sbp').then(sbp => {
      return Promise.resolve(sbp(statusSelector)).then(status => sbp('okTurtles.events/emit', CONNECTION_STATUS_CHANGED, status))
    })
    broadcastStatus()

    cy.contains(banner, refused)
    cy.getByDT('bannerAction').should('have.text', 'Retry now').and('have.attr', 'type', 'button').click()
    cy.wrap(null).should(() => {
      expect(restarts, 'restarts requested').to.deep.equal(['retry-button'])
    })
    // Still refused: the banner stays, with its button
    cy.getByDT('bannerAction').should('not.have.attr', 'aria-disabled')
    cy.contains(banner, refused)

    restoreSelector(restartSelector)
    restoreSelector(statusSelector)
    broadcastStatus()
    cy.contains(banner, refused).should('not.exist')
    cy.getByDT('bannerAction').should('not.exist')
  })

  it('user2 mentions user1 and adds/removes reactions to the message', () => {
    cy.giSendMessage(me, `Hi ${makeMentionFromUsername(user1).me}. When is the best time for you to help me with learning more about this group?`)

    sendEmoticon(3, '+1', 1)
    sendEmoticon(3, 'joy', 2)
    sendEmoticon(3, 'grinning', 3)

    sendEmoticon(6, 'joy', 1)

    deleteEmotion(3, 2, 2)
  })

  it('user1 sees mentions and three reactions, and he sends two mentions and one reaction too', () => {
    switchUser(user1)
    cy.getByDT('groupChatLink').get('.c-badge.is-compact[aria-label="2 new notifications"]').contains('2')
    cy.giRedirectToGroupChat()
    cy.giSendMessage(me, `Hi ${makeMentionFromUsername(user2).me}. Anytime!`)
    cy.giSendMessage(me, `Hi ${makeMentionFromUsername(user2).all}. No matter what, I will always be by your side.`)
    cy.get('[data-test="groupChatLink"] .c-badge.is-compact').should('not.exist')

    cy.getByDT('conversationWrapper').within(() => {
      cy.get('[data-index="2"] > .c-message .c-emoticons-list>.c-emoticon-wrapper').should('have.length', 3)
      cy.get('[data-index="5"] > .c-message .c-emoticons-list>.c-emoticon-wrapper').should('have.length', 2)
    })

    sendEmoticon(6, '+1', 2)

    cy.getByDT('conversationWrapper').within(() => {
      cy.get('[data-index="5"] > .c-message .c-emoticons-list>.c-emoticon-wrapper').should('have.length', 3)
      cy.get('[data-index="5"] > .c-message .c-emoticons-list>.c-emoticon-wrapper.is-user-emoticon').should('have.length', 1)
    })
  })

  it('user2 checks two mentions and sends/deletes attachments', () => {
    switchUser(user2)
    cy.getByDT('groupChatLink').get('.c-badge.is-compact[aria-label="2 new notifications"]').contains('2')
    cy.giRedirectToGroupChat()
    cy.get('[data-test="groupChatLink"] .c-badge.is-compact').should('not.exist')

    const fileNames = [
      ['1.png', '2.png', '3.png'], // Prefix Path: cypress/fixtures/
      ['imageTest.png', 'test.json']
    ]

    cy.getByDT('attachments').attachFile(fileNames[0])
    cy.giSendMessage(me, 'Sending three profile pictures which are designed by Apple. Cute, right?')

    cy.getByDT('attachments').attachFile(fileNames[1])
    cy.giSendMessage(me, 'Sending two files; one is image, and the other is JSON file.')

    cy.getByDT('conversationWrapper').within(() => {
      cy.get('[data-index="8"] > .c-message .c-attachment-container').find('.c-attachment-download-item').eq(1).within(() => {
        cy.get('.c-attachment-actions-wrapper').invoke('attr', 'style', 'display: block').invoke('show')
        cy.get('.c-attachment-actions button[aria-label="Delete"]').click({ force: true })
        cy.get('.c-attachment-actions-wrapper').invoke('hide')
      })
    })

    cy.getByDT('modal').within(() => {
      cy.getByDT('modal-header-title').should('contain', 'Delete file')
      cy.get('legend.label').should('contain', 'Are you sure you want to delete this file permanently?')
      cy.getByDT('submitPrompt').click()
    })

    cy.getByDT('conversationWrapper').find('[data-index="8"] >.c-message').within(() => {
      cy.get('.c-attachment-container').find('.c-attachment-download-item').should('have.length', 2)
    })
  })

  it('user2 pins 3 messages and unpins 1 message', () => {
    pinMessage(9, true)
    pinMessage(8, true)
    pinMessage(10, true)
    cy.getByDT('numberOfPinnedMessages').should('contain', '3 Pinned')
    unpinMessage(1)
    cy.getByDT('numberOfPinnedMessages').should('contain', '2 Pinned')
  })

  it('user2 creates a poll', () => {
    const { question, options } = pollData
    cy.getByDT('messageInputWrapper').within(() => {
      cy.getByDT('createPoll').click()
    })

    cy.getByDT('createPollWrapper').within(() => {
      cy.getByDT('question').within(() => {
        cy.get('input').type(`${question}{enter}`)
      })

      cy.getByDT('options').within(() => {
        for (let i = 1; i <= options.length; i++) {
          cy.getByDT('addOption').click()
          cy.get('.c-option-list > .c-option-item').should('have.length', i + 1)
        }
        cy.get('.c-option-list > .c-option-item:last-child').within(() => {
          cy.get('button[aria-label="Remove option"]').click()
        })
        cy.get('.c-option-list > .c-option-item').should('have.length', options.length)

        for (let i = 1; i <= options.length; i++) {
          cy.get(`.c-option-list > .c-option-item:nth-child(${i})`).within(() => {
            cy.get('input').type(`${options[i - 1]}{enter}`)
          })
        }
      })

      cy.get('.c-btns-container').within(() => {
        cy.getByDT('submit').click()
      })
    })

    cy.getByDT('createPollWrapper').should('not.visible')

    cy.getByDT('conversationWrapper').within(() => {
      cy.get('.c-message:last-child').should('have.class', 'is-type-poll')
      cy.get('.c-message:last-child .c-poll-container').within(() => {
        cy.get('.c-poll-title').should('contain', question)
        cy.get('fieldset').within(() => {
          cy.get('.c-poll-option').should('have.length', options.length)
          for (let i = 1; i <= options.length; i++) {
            cy.get(`.c-poll-option:nth-child(${i})`).should('contain', options[i - 1])
          }
        })
      })
    })
  })

  it('user2 votes the poll he created', () => {
    votePoll(11, 1)
  })

  it('pinned messages should be sorted by the created date of original messages', () => {
    cy.getByDT('numberOfPinnedMessages').click()
    cy.getByDT('pinnedMessages').within(() => {
      cy.get('.c-body>.c-pinned-message:first-child .c-pinned-message-content')
        .should('contain', 'Sending three profile pictures which are designed by Apple. Cute, right?')
      cy.get('.c-body>.c-pinned-message:last-child .c-pinned-message-content')
        .should('contain', 'Hi @all. No matter what, I will always be by your side.')
    })
  })

  it('user2 clicks the first pinned message to highlight the original message', () => {
    cy.getByDT('pinnedMessages').within(() => {
      // NOTE: Clicking on the center(which is the default position) leads to spawning 'image-viewer' modal which is not something we are checking here. So specifying 'top' instead.
      cy.get('.c-body>.c-pinned-message:first-child').click('top')
    })

    cy.getByDT('conversationWrapper').within(() => {
      cy.get('[data-index="8"] > .c-message').should('have.class', 'c-focused')
    })
  })

  it('user1 checks 2 pinned messages and the last position where he was', () => {
    switchUser(user1)

    cy.giRedirectToGroupChat()
    cy.getByDT('numberOfPinnedMessages').should('contain', '2 Pinned')
    cy.contains('Hi @all. No matter what, I will always be by your side.').should('be.visible')
  })

  it('user1 votes the poll, updates his vote, and pins it', () => {
    votePoll(11, 2)
    changeVote(11, 3)
    pinMessage(11)
    cy.getByDT('numberOfPinnedMessages').should('contain', '3 Pinned')
  })

  it('user1 sends 20 messages', () => {
    for (let i = 1; i <= 20; i++) {
      cy.giSendMessage(me, `Text-${i}`, { instantInput: true })
    }
  })

  it('user1 replies message', () => {
    cy.getByDT('conversationWrapper').scrollTo(0, 500)
    replyToMessage(9, 'Yeah, they are pretty!') // 'Sending three profile pictures which are designed by Apple. Cute, right?'

    cy.getByDT('conversationWrapper').within(() => {
      cy.get('.c-message').last().find('.c-who > span:first-child').should('contain', user1)
      cy.get('.c-message').last().find('.c-text').should('contain', 'Yeah, they are pretty!')
      cy.get('.c-message').last().should('be.visible').within(() => {
        cy.get('.c-replying').should('be.visible').click()
      })

      // HACK: scrollIntoView() should not be there
      // But cy.get('.c-reply').click() doesn't scroll to the target message
      // Because of this can not move forward to the next stages, so just used HACK
      cy.get('[data-index="8"] > .c-message')
        .should('contain', 'Sending three profile pictures which are designed by Apple. Cute, right?')
        .scrollIntoView()
        .should('be.visible')
      cy.get('.c-reply').should('not.exist')
    })
  })

  it('user1 creates a new channel and checks how the scroll position is saved for each channel', () => {
    cy.giAddNewChatroom({
      name: additionalChannelName,
      isPrivate: false,
      bypassUI: true
    })
    cy.giCheckIfJoinedChatroom(additionalChannelName, me)

    cy.giSwitchChannel(CHATROOM_GENERAL_NAME)

    cy.getByDT('conversationWrapper').within(() => {
      cy.contains('Sending three profile pictures which are designed by Apple. Cute, right?').should('be.visible')
    })

    cy.getByDT('messageInputWrapper').within(() => {
      cy.get('.c-jump-to-latest').should('exist').click()
    })

    cy.getByDT('conversationWrapper').within(() => {
      cy.get('.c-message').last().should('be.visible')
    })

    cy.getByDT('messageInputWrapper').within(() => {
      cy.get('.c-jump-to-latest').should('not.exist')
    })
  })

  it('user1 keeps an unsent draft after editing a message in the same channel', () => {
    const draft = 'This draft must survive editing another message'
    const composerTextarea = '.c-footer [data-test="messageInputWrapper"] textarea'

    cy.giSwitchChannel(additionalChannelName)
    cy.giSendMessage(me, 'A message that is about to be edited')

    cy.get(composerTextarea).type(draft)
    cy.giWaitForDraftSaved(draft)

    cy.getByDT('conversationWrapper').invoke('attr', 'data-length').then(length => {
      editMessage(Number(length), 'A message that has been edited')
    })

    cy.giSwitchChannel(CHATROOM_GENERAL_NAME)
    cy.giSwitchChannel(additionalChannelName)
    cy.get(composerTextarea).should('have.value', draft)

    cy.get(composerTextarea).type('{selectall}{del}')
    cy.giSwitchChannel(CHATROOM_GENERAL_NAME)
  })

  it('user1 keeps an unsent draft after pressing only non-editing keys', () => {
    const draft = 'This draft must survive keys that do not edit anything'
    const composerTextarea = '.c-footer [data-test="messageInputWrapper"] textarea'

    cy.giSwitchChannel(additionalChannelName)

    cy.get(composerTextarea).type(draft)
    cy.giWaitForDraftSaved(draft)
    // These keyups leave the text unchanged, which is exactly the case where the
    // draft-save guard skips saveOrDeleteMessageDraft(), so the saved draft must survive them.
    cy.get(composerTextarea).type('{leftarrow}{uparrow}')

    cy.giSwitchChannel(CHATROOM_GENERAL_NAME)
    cy.giSwitchChannel(additionalChannelName)
    cy.get(composerTextarea).should('have.value', draft)

    cy.get(composerTextarea).type('{selectall}{del}')
    cy.giSwitchChannel(CHATROOM_GENERAL_NAME)
  })

  it('user1 keeps an unsent draft when switching channels before the debounced save runs', () => {
    const draft = 'This draft must survive an instant channel switch'
    const composerTextarea = '.c-footer [data-test="messageInputWrapper"] textarea'

    cy.giSwitchChannel(additionalChannelName)

    // No cy.wait() here: switch channels before DRAFT_SAVE_DEBOUNCE_DELAY (450ms) elapses,
    // so returning to the channel relies on flushing the still-pending draft write.
    cy.get(composerTextarea).type(draft)
    cy.giSwitchChannel(CHATROOM_GENERAL_NAME)
    cy.giSwitchChannel(additionalChannelName)
    cy.get(composerTextarea).should('have.value', draft)

    cy.get(composerTextarea).type('{selectall}{del}')
    cy.giSwitchChannel(CHATROOM_GENERAL_NAME)
  })

  it('user1 sends a drafted message and no stale draft reappears afterwards', () => {
    const draft = 'This draft gets sent and must not reappear in the composer'
    const composerTextarea = '.c-footer [data-test="messageInputWrapper"] textarea'

    cy.giSwitchChannel(additionalChannelName)

    cy.get(composerTextarea).type(draft)
    cy.giWaitForDraftSaved(draft)

    cy.get('.c-footer [data-test="messageInputWrapper"]').within(() => {
      cy.getByDT('sendMessageButton').click()
    })
    cy.get(composerTextarea).should('be.empty')
    // Sending queues a draft deletion behind any in-flight write; wait until it has landed.
    cy.giWaitForDraftDeleted()

    cy.giSwitchChannel(CHATROOM_GENERAL_NAME)
    cy.giSwitchChannel(additionalChannelName)
    cy.get(composerTextarea).should('have.value', '')
    // Keep watching the draft storage past DRAFT_SAVE_DEBOUNCE_DELAY (450ms):
    // no stale debounced write may bring the sent draft back.
    cy.giWaitForDraftDeleted({ forAtLeast: 1000 })

    cy.giSwitchChannel(CHATROOM_GENERAL_NAME)
  })

  it('user1 pastes a file while editing a message, and it is ignored', () => {
    cy.giSwitchChannel(additionalChannelName)

    cy.getByDT('conversationWrapper').invoke('attr', 'data-length').then(length => {
      cy.getByDT('conversationWrapper').find(`[data-index="${Number(length) - 1}"] > .c-message`).within(() => {
        cy.get('.c-message-menu').within(() => {
          cy.get('.c-actions').invoke('attr', 'style', 'display: flex').invoke('show').should('be.visible')
          cy.get('.c-actions button[aria-label="Edit"]').click()
        })
        cy.getByDT('messageInputWrapper').within(() => {
          cy.get('textarea').then($textarea => {
            const win = $textarea[0].ownerDocument.defaultView
            const clipboardData = new win.DataTransfer()
            clipboardData.items.add(new win.File(['file content'], 'pasted.txt', { type: 'text/plain' }))
            // Errors thrown by the paste handler are reported synchronously, while the event is dispatched.
            const consoleError = cy.spy(win.console, 'error')
            $textarea[0].dispatchEvent(new win.ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))
            consoleError.restore()
            expect(consoleError.callCount, 'console.error calls while handling the paste').to.equal(0)
            // Let Vue re-render before checking that no attachment preview appeared.
            return new Cypress.Promise(resolve => win.requestAnimationFrame(resolve))
          })
          // Edited messages can't gain attachments, so no attachment preview may appear.
          cy.get('.c-attachment-container').should('not.exist')
          cy.getByDT('cancelEditing').click()
        })
      })
    })

    cy.giSwitchChannel(CHATROOM_GENERAL_NAME)
  })

  it('user1 edits a message and the editor stays open while saving, then recovers from a failed save', () => {
    cy.giSwitchChannel(additionalChannelName)

    cy.getByDT('conversationWrapper').invoke('attr', 'data-length').then(length => {
      editMessageWithFailedFirstSave(Number(length), 'Saved after a failed attempt')
    })

    cy.giSwitchChannel(CHATROOM_GENERAL_NAME)
  })

  it('user1 edits a message from the "More options" menu on a phone, and the editor recovers from a failed save', () => {
    cy.giSwitchChannel(additionalChannelName)
    cy.viewport(375, 812)

    cy.getByDT('conversationWrapper').invoke('attr', 'data-length').then(length => {
      editMessageWithFailedFirstSave(Number(length), 'Saved on a phone after a failed attempt', { fromMoreOptionsMenu: true })
    })

    cy.viewport(1201, 900)
    cy.giSwitchChannel(CHATROOM_GENERAL_NAME)
  })

  it('user1 checks how the infinite scroll works', () => {
    cy.giSwitchChannel(additionalChannelName)
    cy.giSwitchChannel(CHATROOM_GENERAL_NAME)

    cy.getByDT('conversationWrapper').within(() => {
      cy.contains('Yeah, they are pretty!').should('be.visible')
    })

    // Scroll up a few times to ensure we reach the top
    for (let i = 0; i < 4; i++) {
      cy.getByDT('conversationWrapper').scrollTo('top')
      // Wait period is due to debouncing in onChatScroll
      // eslint-disable-next-line cypress/no-unnecessary-waiting
      cy.wait(201)
      cy.giWaitUntilMessagesLoaded()
    }

    cy.getByDT('conversationWrapper').within(() => {
      cy.get('[data-index="0"] > .c-message .c-who > span:first-child').should('contain', user1)
      cy.get('[data-index="0"] > .c-message .c-notification').should('contain', `Joined ${CHATROOM_GENERAL_NAME}`)
    })

    cy.giLogout()
  })
})

describe('Chatroom messages are rendered in chain order with unsent messages at the bottom', () => {
  const orderingGroupName = 'Ordering'
  const orderingSuffix = randomUserSuffix()
  const orderingUser1 = `order1${orderingSuffix}`
  const orderingUser2 = `order2${orderingSuffix}`
  let orderingInvitationLink

  function assertRenderedInOrder () {
    cy.getByDT('conversationWrapper').find('[data-index]').should('have.length.at.least', 2).then($items => {
      const items = [...$items]
        .map(el => ({
          index: Number(el.getAttribute('data-index')),
          height: Number(el.getAttribute('data-height')),
          unsent: !!el.querySelector('.c-message.pending, .c-message.failed')
        }))
        .sort((a, b) => a.index - b.index)
      expect(items.every(item => Number.isFinite(item.height)), 'every rendered message has a height').to.equal(true)
      const firstUnsent = items.findIndex(item => item.unsent)
      const sent = firstUnsent < 0 ? items : items.slice(0, firstUnsent)
      const unsent = firstUnsent < 0 ? [] : items.slice(firstUnsent)
      expect(unsent.every(item => item.unsent), 'unsent messages are only at the bottom').to.equal(true)
      const heights = sent.map(item => item.height)
      expect(heights, 'sent messages are ordered by height').to.deep.equal([...heights].sort((a, b) => a - b))
    })
  }

  function assertNothingPendingOrFailed () {
    cy.getByDT('conversationWrapper').within(() => {
      cy.get('.c-message.pending').should('not.exist')
      cy.get('.c-message.failed').should('not.exist')
    })
  }

  // The virtual scroller doesn't keep the DOM in render order, so messages are
  // looked up through their `data-index`.
  function renderedItems ($items) {
    return [...$items].sort((a, b) => Number(a.getAttribute('data-index')) - Number(b.getAttribute('data-index')))
  }

  function itemWithText (items, text) {
    return items.find(item => item.querySelector('.c-text')?.textContent.includes(text))
  }

  function assertLastMessage (text, { pending }) {
    cy.getByDT('conversationWrapper').find('[data-index]').should($items => {
      const last = renderedItems($items).pop()
      expect(last.querySelector('.c-text')?.textContent, 'last message').to.contain(text)
      expect(!!last.querySelector('.c-message.pending'), 'last message is still being sent').to.equal(pending)
    })
  }

  function assertCopies (text, count) {
    cy.getByDT('conversationWrapper').find('[data-index]').should($items => {
      const withText = renderedItems($items).filter(item => item.querySelector('.c-text')?.textContent.includes(text))
      expect(withText, `copies of "${text}"`).to.have.length(count)
    })
  }

  function sendWithoutWaiting (text) {
    cy.getByDT('messageInputWrapper').within(() => {
      cy.get('textarea').invoke('val', text).trigger('input').trigger('keyup')
      cy.getByDT('sendMessageButton').click()
    })
  }

  // Selectors registered in the tab take priority over the `gi.actions/*`
  // route to the service worker, so these wrappers see every message sent
  // from the chat and can delay or stop its publication. The `beforeRequest`
  // hook runs right before the event is POSTed to the server, and the
  // service worker waits for the promise it returns.
  const ADD_MESSAGE = 'gi.actions/chatroom/addMessage'

  function wrapAddMessage (wrapBeforeRequest) {
    overrideSelector(ADD_MESSAGE, (sbp) => (params) => sbp('gi.actions/*', ADD_MESSAGE, {
      ...params,
      hooks: { ...params.hooks, beforeRequest: wrapBeforeRequest(params.hooks.beforeRequest) }
    }))
  }

  function unwrapAddMessage () {
    restoreSelector(ADD_MESSAGE)
  }

  // Sends `text` but stops it right before it reaches the server, and yields
  // the signed event so that the test can publish it later.
  function prepareUnsentMessage (text) {
    let preparedEvent = null
    wrapAddMessage(() => (message) => {
      preparedEvent = message.serialize()
      throw new Error('Not sent: the test publishes this message later')
    })
    sendWithoutWaiting(text)
    cy.wrap(null).should(() => { expect(preparedEvent, 'prepared message').to.be.a('string') })
    unwrapAddMessage()
    return cy.wrap(null).then(() => preparedEvent)
  }

  // Shows the next message sent as pending, but holds its publication until
  // `release()` is called. Later attempts (e.g., after a conflict) go through.
  function holdNextPublish () {
    const hold = { isHolding: false, release: null }
    const held = new Promise(resolve => { hold.release = resolve })
    let isFirstAttempt = true
    wrapAddMessage((beforeRequest) => async (...args) => {
      await beforeRequest?.(...args)
      if (isFirstAttempt) {
        isFirstAttempt = false
        hold.isHolding = true
        await held
      }
    })
    return cy.wrap(hold)
  }

  // Sends `text`, which ChatMain's own hook shows as pending, then fails its
  // publication, so that it's shown with "Resend message"
  function sendAndFail (text) {
    wrapAddMessage((beforeRequest) => async (...args) => {
      await beforeRequest?.(...args)
      throw new Error('Simulated send failure')
    })
    sendWithoutWaiting(text)
    cy.getByDT('conversationWrapper').find('.c-message.failed').should('contain', text)
    unwrapAddMessage()
  }

  it(`${orderingUser1} creates '${orderingGroupName}' and sends several messages back to back`, () => {
    cy.visit('/')
    cy.giSignup(orderingUser1, { bypassUI: true })
    cy.giCreateGroup(orderingGroupName, { bypassUI: true })

    cy.giRedirectToGroupChat()
    cy.giCheckIfJoinedChatroom(CHATROOM_GENERAL_NAME, orderingUser1)

    for (let i = 1; i <= 4; i++) {
      cy.giSendMessage(orderingUser1, `Rapid message ${i}`, { instantInput: true })
      assertRenderedInOrder()
    }
    assertNothingPendingOrFailed()

    cy.getByDT('dashboard').click()
    cy.giGetInvitationAnyone().then(url => {
      orderingInvitationLink = url
    })
    cy.giLogout()
  })

  it(`${orderingUser2} joins and both members' messages stay in order`, () => {
    cy.giAcceptGroupInvite(orderingInvitationLink, {
      username: orderingUser2,
      existingMemberUsername: orderingUser1,
      groupName: orderingGroupName,
      shouldLogoutAfter: false,
      bypassUI: true
    })

    cy.giRedirectToGroupChat()
    assertRenderedInOrder()

    for (let i = 1; i <= 3; i++) {
      cy.giSendMessage(orderingUser2, `Reply from ${orderingUser2} ${i}`, { instantInput: true })
      assertRenderedInOrder()
    }
    assertNothingPendingOrFailed()
  })

  it(`${orderingUser2}'s message arrives while ${orderingUser1}'s is still being sent`, () => {
    const otherDeviceText = `Sent from another device by ${orderingUser2}`
    const desktopText = `Sent from desktop by ${orderingUser1}`
    let preparedEvent
    let hold

    // Signed by orderingUser2 now, published later while orderingUser1's
    // message is pending, so that both are written for the same height.
    prepareUnsentMessage(otherDeviceText).then(event => { preparedEvent = event })

    cy.giSwitchUser(orderingUser1)
    cy.giRedirectToGroupChat()
    assertRenderedInOrder()
    assertNothingPendingOrFailed()
    assertLastMessage(`Reply from ${orderingUser2} 3`, { pending: false })

    holdNextPublish().then(h => { hold = h })
    sendWithoutWaiting(desktopText)
    assertLastMessage(desktopText, { pending: true })
    cy.wrap(null).should(() => { expect(hold.isHolding, 'publication held').to.equal(true) })

    cy.wrap(null).then(() => cy.request({
      method: 'POST',
      url: `${API_URL}/event`,
      headers: { 'Content-Type': 'application/json' },
      body: preparedEvent
    }))
    cy.getByDT('conversationWrapper').find('.c-text').should('contain', otherDeviceText)
    assertRenderedInOrder()
    assertLastMessage(desktopText, { pending: true })

    // The server rejects the held event because its height is taken; it is
    // signed again for the next height and sent.
    cy.wrap(null).then(() => hold.release())
    cy.getByDT('conversationWrapper').find('.c-message.pending').should('not.exist')
    assertRenderedInOrder()
    assertNothingPendingOrFailed()
    assertLastMessage(desktopText, { pending: false })
    cy.getByDT('conversationWrapper').find('[data-index]').should($items => {
      const items = renderedItems($items)
      const heightOf = (text) => Number(itemWithText(items, text)?.getAttribute('data-height'))
      expect(heightOf(desktopText), 'height of the message sent from desktop').to.be.greaterThan(heightOf(otherDeviceText))
    })

    unwrapAddMessage()
    cy.giLogout()
  })

  it(`${orderingUser1} resends a failed message once, even if Resend fires twice`, () => {
    const text = `Resent once by ${orderingUser1}`
    cy.giLogin(orderingUser1, { bypassUI: true })
    cy.giRedirectToGroupChat()

    sendAndFail(text)

    // A text message is handed to `addMessage` from within the click handler,
    // so the number of calls is final as soon as both clicks have run. The
    // resent copy itself can be confirmed before the next render, so it isn't
    // always shown as pending.
    let sends = 0
    wrapAddMessage((beforeRequest) => {
      sends++
      return beforeRequest
    })
    // Both clicks are handled before Vue re-renders, like a fast double click
    cy.getByDT('conversationWrapper').contains('.c-failure-link', 'Resend message').then(([link]) => {
      link.click()
      link.click()
    })
    cy.wrap(null).then(() => {
      expect(sends, 'messages sent by Resend').to.equal(1)
    })
    unwrapAddMessage()

    assertLastMessage(text, { pending: false })
    assertNothingPendingOrFailed()
    assertCopies(text, 1)
    assertRenderedInOrder()
    cy.giLogout()
  })

  it(`${orderingUser1} keeps a failed message if resending it is refused before it is sent`, () => {
    const text = `Kept after a refused resend by ${orderingUser1}`
    cy.giLogin(orderingUser1, { bypassUI: true })
    cy.giRedirectToGroupChat()

    sendAndFail(text)

    // No key has this ID, so the service worker refuses to sign the resent
    // message. That happens before ChatMain's hook could show the new copy.
    let refusal = null
    overrideSelector(ADD_MESSAGE, (sbp) => (params) => sbp('gi.actions/*', ADD_MESSAGE, {
      ...params,
      signingKeyId: 'no-such-key'
    }).catch((e) => {
      refusal = e
      throw e
    }))
    cy.getByDT('conversationWrapper').contains('.c-failure-link', 'Resend message').click()
    cy.wrap(null).should(() => {
      expect(refusal?.cause?.name, 'resend refused').to.equal('GIErrorMissingSigningKeyError')
    })
    unwrapAddMessage()

    cy.getByDT('conversationWrapper').find('.c-message.failed').should('contain', text)
    assertCopies(text, 1)

    // The message can still be resent
    cy.getByDT('conversationWrapper').contains('.c-failure-link', 'Resend message').click()
    assertLastMessage(text, { pending: false })
    assertNothingPendingOrFailed()
    assertCopies(text, 1)
    assertRenderedInOrder()
    cy.giLogout()
  })

  it(`${orderingUser1} gets a new message back in the message box if sending it is refused`, () => {
    const marker = `Put back after a refused send by ${orderingUser1}`
    const text = `${marker} for ${makeMentionFromUsername(orderingUser2).me} today`
    cy.giLogin(orderingUser1, { bypassUI: true })
    cy.giRedirectToGroupChat()

    // No key has this ID, so the service worker refuses to sign the message.
    // That happens before ChatMain's hook could show it.
    let refusal = null
    overrideSelector(ADD_MESSAGE, (sbp) => (params) => sbp('gi.actions/*', ADD_MESSAGE, {
      ...params,
      signingKeyId: 'no-such-key'
    }).catch((e) => {
      refusal = e
      throw e
    }))
    sendWithoutWaiting(text)
    cy.wrap(null).should(() => {
      expect(refusal?.cause?.name, 'send refused').to.equal('GIErrorMissingSigningKeyError')
    })
    unwrapAddMessage()

    // The user is told, and the message is back as it was typed
    cy.contains('.c-toast-container[data-area="chat-main"] .c-toast-card', "Your message couldn't be sent. Please try again.")
      .find('.c-toast-close').click()
    cy.getByDT('messageInputWrapper').find('textarea').should('have.value', text)
    assertCopies(marker, 0)

    // It can be sent again
    cy.getByDT('messageInputWrapper').within(() => {
      cy.getByDT('sendMessageButton').click()
    })
    cy.getByDT('messageInputWrapper').find('textarea').should('have.value', '')
    assertLastMessage(marker, { pending: false })
    assertNothingPendingOrFailed()
    assertCopies(marker, 1)
    assertRenderedInOrder()
    cy.giLogout()
  })

  it(`${orderingUser1} resends a failed message that reached the server after all, and both copies stay`, () => {
    const text = `Delivered after all by ${orderingUser1}`
    cy.giLogin(orderingUser1, { bypassUI: true })
    cy.giRedirectToGroupChat()

    // Shown, then failed, as if the response to its POST had been lost. Its
    // signed event is kept, so that it can reach the server later.
    let lostEvent = null
    wrapAddMessage((beforeRequest) => async (message, ...args) => {
      lostEvent = message.serialize()
      await beforeRequest?.(message, ...args)
      throw new Error('Simulated: the response to the POST was lost')
    })
    sendWithoutWaiting(text)
    cy.getByDT('conversationWrapper').find('.c-message.failed').should('contain', text)
    unwrapAddMessage()

    // The resend waits before ChatMain's hook, which is where the failed
    // message is replaced by its new copy
    const hold = { isHolding: false, release: null }
    const held = new Promise(resolve => { hold.release = resolve })
    let isFirstAttempt = true
    wrapAddMessage((beforeRequest) => async (...args) => {
      if (isFirstAttempt) {
        isFirstAttempt = false
        hold.isHolding = true
        await held
      }
      return beforeRequest?.(...args)
    })
    cy.getByDT('conversationWrapper').contains('.c-failure-link', 'Resend message').click()
    cy.wrap(null).should(() => { expect(hold.isHolding, 'resend held').to.equal(true) })

    // Meanwhile, the first attempt reaches the server
    cy.wrap(null).then(() => cy.request({
      method: 'POST',
      url: `${API_URL}/event`,
      headers: { 'Content-Type': 'application/json' },
      body: lostEvent
    }))
    cy.getByDT('conversationWrapper').find('[data-index]').should($items => {
      const delivered = renderedItems($items).filter(item =>
        item.querySelector('.c-text')?.textContent.includes(text) &&
        !item.querySelector('.c-message.pending, .c-message.failed'))
      expect(delivered, 'the delivered copy, shown as sent').to.have.length(1)
    })

    // The resend goes through as well (signed again after a conflict), and
    // both copies stay on screen, as on the server
    cy.wrap(null).then(() => hold.release())
    cy.getByDT('conversationWrapper').find('.c-message.pending').should('not.exist')
    unwrapAddMessage()
    assertNothingPendingOrFailed()
    assertCopies(text, 2)
    assertRenderedInOrder()
    cy.giLogout()
  })
})
