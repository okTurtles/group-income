import { randomUserSuffix } from '../support/lib.js'

import { TABLET } from '../../../frontend/views/utils/breakpoints.js'

const WIDTH_MOBILE = TABLET - 10

const dreamersGroupName = 'Dreamers'
const turtlesGroupName = 'Turtles'
const username = `user-${randomUserSuffix()}`

/* === Fake notifications === */

const fakeNotificationsForDreamers = [
  {
    type: 'MEMBER_ADDED',
    data: {
      memberID: 'greg'
    }
  },
  {
    type: 'MEMBER_ADDED',
    data: {
      memberID: 'kate'
    }
  },
  {
    type: 'NEW_PROPOSAL',
    data: {
      creatorID: 'greg',
      subtype: 'CHANGE_MINCOME',
      value: '$1000'
    }
  },
  {
    type: 'MEMBER_ADDED',
    data: {
      memberID: 'bot'
    }
  },
  {
    type: 'NEW_PROPOSAL',
    data: {
      creatorID: 'kate',
      subtype: 'REMOVE_MEMBER'
    }
  }
]

const otherFakeNotificationsForDreamers = [
  {
    type: 'MEMBER_REMOVED',
    data: {
      memberID: 'bot'
    }
  },
  {
    type: 'MEMBER_ADDED',
    data: {
      memberID: 'john'
    }
  }
]

const fakeNotificationsForTurtles = [
  {
    type: 'MEMBER_ADDED',
    data: {
      memberID: 'alice'
    }
  },
  {
    type: 'MEMBER_ADDED',
    data: {
      memberID: 'bob'
    }
  },
  {
    type: 'MEMBER_ADDED',
    data: {
      memberID: 'john'
    }
  }
]

const fakePrivateNotifications = [
  {
    type: 'CONTRIBUTION_REMINDER',
    data: {
      date: '2022-04-23'
    }
  },
  {
    type: 'INCOME_DETAILS_OLD',
    data: {
      months: 6,
      lastUpdatedDate: new Date().toISOString()
    }
  }
]

const serverMessage = {
  type: 'SERVER_MESSAGE',
  data: {
    message: { text: 'Down for <b>maintenance</b> & updates:\n  - on Saturday' },
    date: new Date().toISOString().slice(0, 10)
  }
}

/* === Helper functions === */

const cyCheckBellsBadge = (expectedCount) => {
  if (expectedCount) {
    cy.getByDT('alertNotification').each(elem => {
      cy.wrap(elem).should('have.text', expectedCount)
    })
  } else {
    cy.getByDT('alertNotification').should('not.exist')
  }
}

const cyCheckDashboardsBadge = (expectedCount) => {
  if (expectedCount) {
    cy.getByDT('dashboardBadge').should('have.text', expectedCount)
  } else {
    cy.getByDT('dashboardBadge').should('not.exist')
  }
}

const cyCheckDreamersBadge = (expectedCount) => {
  if (expectedCount) {
    cy.getByDT(`groupBadge-${dreamersGroupName}`).should('exist')
  } else {
    cy.getByDT(`groupBadge-${dreamersGroupName}`).should('not.exist')
  }
}

const cyCheckListLength = (expectedCount) => {
  cy.get('.c-item-content').should('have.length', expectedCount)
}

const cyCheckTurtlesBadge = (expectedCount) => {
  if (expectedCount) {
    cy.getByDT(`groupBadge-${turtlesGroupName}`).should('exist')
  } else {
    cy.getByDT(`groupBadge-${turtlesGroupName}`).should('not.exist')
  }
}

// Using `cy.window().its('sbp').then(...)` in the following helper functions didn't work,
// likely because of async issues. So they need an explicit reference to `sbp`.

const emitGroupNotifications = (fakeNotifications, sbp) => {
  const { currentGroupId } = sbp('state/vuex/state')

  for (const { type, data = {} } of fakeNotifications) {
    sbp('gi.notifications/emit', type, { ...data, groupID: currentGroupId })
  }
}

const emitPrivateNotifications = (fakeNotifications, sbp) => {
  for (const { type, data = {} } of fakeNotifications) {
    sbp('gi.notifications/emit', type, data)
  }
}

// NOTE: this doesn't work if the notification card is already open.
const openNotificationCard = () => {
  cy.getByDT('notificationBell').click()
  cy.getByDT('notificationCard').should('be.visible')
}

// Switches to another group, using SBP to bypass the UI.
//
// The given group name must exist and be unique.
// These assumptions might not hold in the general case,
// so do not re-use this function outside controlled tests.
const switchGroup = (groupName, sbp) => {
  const getters = sbp('state/vuex/getters')
  const { contractID } = getters.groupsByName.find(g => g.groupName === groupName)
  sbp('state/vuex/commit', 'setCurrentGroupId', { contractID })
  expect(getters.groupSettings.groupName).to.equal(groupName)
}

/* === Tests === */

describe('Notifications', () => {
  it('creates a user and two groups', () => {
    cy.visit('/').its('sbp').then(async sbp => {
      if (sbp('state/vuex/state').loggedIn) {
        await sbp('gi.actions/identity/logout')
      }
    })
    cy.giSignup(username, { bypassUI: true })
    cy.giCreateGroup(dreamersGroupName, { bypassUI: true })
    cy.giCreateGroup(turtlesGroupName, { bypassUI: true })
    // The sidebar should now be visible and have two group buttons and one "+" button.
    cy.getByDT('groupsList').find('button').should('have.length', 4)
  })

  it('should not display any red badge yet', () => {
    cyCheckBellsBadge(0)
    cyCheckDashboardsBadge(0)
    cyCheckDreamersBadge(0)
    cyCheckTurtlesBadge(0)
  })

  it('should display a placeholder in the notification list', () => {
    openNotificationCard()
    cy.getByDT('notificationCard').should('contain', 'Nothing to see here... yet!')
    cyCheckListLength(0)
  })

  it('adds notifications in the first group', () => {
    cy.window().its('sbp').then(sbp => {
      switchGroup(dreamersGroupName, sbp)

      emitGroupNotifications(fakeNotificationsForDreamers, sbp)
      const expectedCount = fakeNotificationsForDreamers.length

      cyCheckBellsBadge(expectedCount)
      cyCheckDashboardsBadge(expectedCount)
      cyCheckDreamersBadge(expectedCount)
      cyCheckTurtlesBadge(0)

      cyCheckListLength(expectedCount)
    })
  })
})

describe('Notifications - second part', () => {
  it('adds user-specific notifications', () => {
    cy.window().its('sbp').then(sbp => {
      emitPrivateNotifications(fakePrivateNotifications, sbp)

      // The bell badge's counter should have increased.
      cyCheckBellsBadge(fakeNotificationsForDreamers.length + fakePrivateNotifications.length)
      // Both group badges should be unaffected.
      cyCheckDreamersBadge(fakeNotificationsForDreamers.length)
      cyCheckTurtlesBadge(0)
    })
  })

  it('switches to the other group', () => {
    cy.window().its('sbp').then(sbp => {
      switchGroup(turtlesGroupName, sbp)
      // Note that we previously added fake user-specific items that are still unread.
      cyCheckBellsBadge(fakePrivateNotifications.length)
      cyCheckTurtlesBadge(0)
    })
  })

  it('adds group notifications in Turtles', () => {
    cy.window().its('sbp').then(sbp => {
      emitGroupNotifications(fakeNotificationsForTurtles, sbp)

      // The bell badge's counter should have increased.
      cyCheckBellsBadge(fakePrivateNotifications.length + fakeNotificationsForTurtles.length)
      // The other group's counter should be unmodified.
      cyCheckDreamersBadge(fakeNotificationsForDreamers.length)
      // Now the group should have unread notifications.
      cyCheckTurtlesBadge(fakeNotificationsForTurtles.length)
    })
  })

  it('switches back to the first group', () => {
    cy.window().its('sbp').then(sbp => {
      switchGroup(dreamersGroupName, sbp)

      cyCheckBellsBadge(fakeNotificationsForDreamers.length + fakePrivateNotifications.length)
      cyCheckDreamersBadge(fakeNotificationsForDreamers.length)
      cyCheckTurtlesBadge(fakeNotificationsForTurtles.length)
    })
  })

  it('adds remaining group notifications', () => {
    cy.window().its('sbp').then(sbp => {
      emitGroupNotifications(otherFakeNotificationsForDreamers, sbp)

      cyCheckBellsBadge(
        fakeNotificationsForDreamers.length +
        otherFakeNotificationsForDreamers.length +
        fakePrivateNotifications.length
      )
      cyCheckDreamersBadge(
        fakeNotificationsForDreamers.length +
        otherFakeNotificationsForDreamers.length
      )
      cyCheckTurtlesBadge(fakeNotificationsForTurtles.length)
    })
  })
})

describe('Notifications - category subtitles', () => {
  // Skipping this part because it doesn't pass on Travis.
  it.skip('should update category titles after skipping two hours', () => {
    // All listed notifications are currently "new". Only the 'NEW' subtitle should be visible.
    cy.get('.is-subtitle').should('have.length', 1)
    cy.get('.is-subtitle').eq(0).should('have.text', 'NEW')

    // Skip two hours.
    cy.clock(Date.now())
    cy.visit('/')
    cy.tick(2 * 60 * 60 * 1e3)

    // Re-open the notification card since `cy.visit()` closed it.
    openNotificationCard()

    // All listed notifications should now be "older". No category subtitle should be visible.
    cy.get('.is-subtitle').should('not.exist')

    cy.window().its('sbp').then(sbp => {
      // Emit a new notification.
      emitPrivateNotifications([{ type: 'INCOME_DETAILS_OLD', data: { months: 3, lastUpdatedDate: new Date().toISOString() } }], sbp)
      // Both subtitles should now be visible since "new" as well as "older" notifications are listed.
      cy.get('.is-subtitle').should('have.length', 2)
      cy.get('.is-subtitle').eq(0).should('have.text', 'NEW')
      cy.get('.is-subtitle').eq(1).should('have.text', 'OLDER')
      // Mark the new notification as unread so as not to influence next tests according to whether this test was skipped.
      const getters = sbp('state/vuex/getters')
      const [unreadNotification] = getters.currentGroupUnreadNotifications
      sbp('gi.notifications/markAsRead', unreadNotification)
    })
  })
  // From now on, the clock has been restored.
  // Do not try adding new notifications as they would already be considered two hours too old.
})

describe('Notifications - markAsUnread and markAllAsUnread', () => {
  it('should decrease the badge counter when marking an unread notification as read', () => {
    cy.window().its('sbp').then(sbp => {
      const getters = sbp('state/vuex/getters')
      const [unreadNotification] = getters.currentGroupUnreadNotifications

      sbp('gi.notifications/markAsRead', unreadNotification)

      // Both bell's counter and current group's counter should have decreased by one.
      cyCheckBellsBadge(
        fakeNotificationsForDreamers.length +
        otherFakeNotificationsForDreamers.length +
        fakePrivateNotifications.length +
        -1
      )
      cyCheckDreamersBadge(
        fakeNotificationsForDreamers.length +
        otherFakeNotificationsForDreamers.length +
        -1
      )
      // Other group's counter shouldn't have changed.
      cyCheckTurtlesBadge(fakeNotificationsForTurtles.length)
    })
  })

  it("clicking on 'mark all as unread' should clear both the bell icon's badge as well as the current group avatar's badge", () => {
    cy.window().its('sbp').then(sbp => {
      cy.getByDT('markAllAsRead_In_Tooltip').click()

      cyCheckBellsBadge(0)
      cyCheckDreamersBadge(0)
      // Other group's counter shouldn't have changed.
      cyCheckTurtlesBadge(fakeNotificationsForTurtles.length)
      // close the notification-card tooltip
      cy.getByDT('closeProfileCard').click()
    })
  })

  it('switches to the second group and mark all its notifications as unread via the button in the notification modal', { viewportWidth: WIDTH_MOBILE }, () => {
    // make sure the test-specific config override is done properly first
    cy.window().its('innerWidth').should('be.lte', WIDTH_MOBILE)
    cy.window().its('sbp').then(sbp => {
      switchGroup(turtlesGroupName, sbp)

      // expand the navigation menu
      cy.getByDT('NavigationToggleBtn').click()
      cy.get('nav.c-navigation').should('be.visible')

      // open the notification modal
      cy.getByDT('notificationBell').click()
      cy.getByDT('notificationModal').should('be.visible')

      // click on 'mark all as read' button in the modal & close out of it
      cy.getByDT('MarkAllAsRead_In_Modal').click()
      cy.closeModal()

      cyCheckBellsBadge(0)
      cyCheckDreamersBadge(0)
      cyCheckTurtlesBadge(0)
    })
  })

  it("shows the server admin's text as it is, not as HTML or mentions", () => {
    cy.window().its('sbp').then(sbp => {
      // How a mention of the user looks in a chat message
      const mention = `@${sbp('state/vuex/state').loggedIn.identityContractID}`
      const text = `${serverMessage.data.message.text}, ${mention}`
      emitPrivateNotifications([{ ...serverMessage, data: { ...serverMessage.data, message: { text } } }], sbp)
      cyCheckBellsBadge(1)
      openNotificationCard()
      cy.get('.c-item-text').first().should(([el]) => {
        expect(el.innerText).to.equal(text)
      })
      cy.get('.c-item-title').should('have.text', 'Message from the server')
    })
  })

  it('shows the notifications that came while no tab was open', () => {
    const daysAgo = (days) => new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString()
    const ofType = (sbp) => sbp('state/vuex/getters').notifications.filter(item => item.type === serverMessage.type)
    cy.window().its('sbp').then(async sbp => {
      // The tab shows an unread one as read after 60 days, and removes it after 180
      for (const days of [200, 90]) {
        await sbp('gi.notifications/emit', serverMessage.type, { message: { text: `${days} days old` }, createdDate: daysAgo(days) })
      }
    })
    // The service worker sends them to the tab separately from its answer
    cy.window().its('sbp').should(sbp => {
      expect(ofType(sbp).map(({ body }) => body)).to.include('90 days old')
    })
    cy.window().its('sbp').then(async sbp => {
      // Only the service worker has them then, and not what the tab has saved
      ofType(sbp).forEach(({ hash }) => sbp('state/vuex/commit', 'removeNotification', hash))
      await sbp('state/vuex/save')
      expect(ofType(sbp)).to.have.length(0)
    })
    cy.reload()
    cy.getByDT('app').should('have.attr', 'data-logged-in', 'yes')
    cyCheckBellsBadge(1)
    cy.window().its('sbp').should(sbp => {
      const bodies = sbp('state/vuex/state').notifications.items.map(({ body }) => body)
      expect(bodies).to.include('90 days old')
      expect(bodies).not.to.include('200 days old')
    })
    openNotificationCard()
    cy.get('.c-item-text').first().should('contain', 'on Saturday')
  })

  it('log out', () => {
    // sets up the next integration test
    cy.giLogout({ bypassUI: true })
  })
})
