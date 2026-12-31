'use strict'

import sbp from '@sbp/sbp'
import type { Notification, NotificationData, NotificationTemplate } from './types.ts'
import templates from './templates.ts'
import { makeNotificationHash } from './utils.ts'
import { KV_KEYS } from '~/frontend/utils/constants.ts'
import { CHELONIA_STATE_MODIFIED, NOTIFICATION_EMITTED, NOTIFICATION_REMOVED } from '~/frontend/utils/events.js'

const runKvAction = (caller: string, selector: string, ...args: any[]): void => {
  sbp(selector, ...args).catch((e) => {
    console.error(`[${caller}] Error from '${selector}':`, e)
  })
}

// How long to wait for the notification statuses to be usable, e.g. while
// logging in or while the service worker is starting up.
const STATUS_WAIT_TIMEOUT = 20000
const STATUS_WAIT_INTERVAL = 250

// Waits until the KV slot is active. It doesn't need to be loaded: writes based
// on an outdated value are retried on the current one. (Also, its status is never
// 'loaded' for users who haven't had any notification yet.)
const waitForNotificationStatuses = async (identityContractID: string): Promise<void> => {
  const deadline = Date.now() + STATUS_WAIT_TIMEOUT
  while (true) {
    try {
      // Throws if the slot isn't active
      sbp('chelonia/kv/read', identityContractID, KV_KEYS.NOTIFICATIONS)
      return
    } catch (e) {
      if (Date.now() >= deadline) throw e
    }
    await new Promise(resolve => setTimeout(resolve, STATUS_WAIT_INTERVAL))
  }
}

/*
 * NOTE: do not refactor occurences of `sbp('state/vuex/state')` by defining a shared constant in the
 *   outer scope, because login actions might invalidate it by calling `replaceState()`.
 */
sbp('sbp/selectors/register', {
  /*
   * Creates and dispatches a new notification.
   * NOTE: two arguments (type, data) need to be minimal to be identifiable
   *       for each notification in order to avoid the following two problems
   *       Problem 1 - same hash for different notifications
   *       Problem 2 - different hash for the same notifications
   *       for example, adding needless 'createdDate' inside the data could cause the Problem 2
   *                    removing necessary 'createdDate' from the data could cause the Problem 1
   * https://github.com/okTurtles/group-income/pull/2129#discussion_r1659219172
   */
  'gi.notifications/emit' (
    type: string,
    data: NotificationData,
    // `timestamp` overrides the notification's time, and `silent` adds it to the
    // list without displaying a native notification.
    { timestamp, silent = false }: { timestamp?: number, silent?: boolean } = {}
  ) {
    const template: NotificationTemplate = templates[type](data)

    if (template.scope === 'group' && !data.groupID) {
      throw new TypeError('Incomplete notification data: `data.groupID` is required.')
    }

    // Creates the notification object in a single step.
    const notification = {
      ...template,
      hash: makeNotificationHash({ ...data, type }),
      avatarUserID: template.avatarUserID || sbp('state/vuex/getters').ourIdentityContractId,
      // Sets 'groupID' if this notification only pertains to a certain group.
      ...(template.scope === 'group' ? { groupID: data.groupID } : {}),
      // Store integer timestamps rather than ISO strings here to make age comparisons easier.
      timestamp: timestamp ?? new Date(data.createdDate ? data.createdDate : sbp('chelonia/time')).getTime(),
      type
    }
    const rootState = sbp('chelonia/rootState')
    if (rootState.notifications.items.some(item => item.hash === notification.hash)) {
      // We cannot throw here, as this code might be called from within a contract side effect.
      return console.error('[gi.notifications/emit] This notification is already in the store.', notification.hash)
    }
    const index = rootState.notifications.items.findLastIndex(item => item.timestamp < notification.timestamp)
    rootState.notifications.items.splice(Math.max(0, index), 0, notification)
    sbp('okTurtles.events/emit', CHELONIA_STATE_MODIFIED)
    runKvAction('gi.notifications/emit', 'gi.actions/identity/kv/addNotificationStatus', notification)
    sbp('okTurtles.events/emit', NOTIFICATION_EMITTED, notification, { silent })
  },
  /*
   * For notifications that each device creates by itself, rather than in response
   * to a contract message. Only the user's first device to get here notifies them.
   * The others silently add the notification to their list, with the same time.
   * Rejects if that can't be determined (e.g. when offline), so that the caller
   * can try again later.
   */
  async 'gi.notifications/emitOncePerUser' (type: string, data: NotificationData) {
    const getIdentityContractID = () => sbp('chelonia/rootState').loggedIn?.identityContractID
    const identityContractID = getIdentityContractID()
    if (!identityContractID) throw new Error('Unable to emit a notification without an active session')

    await waitForNotificationStatuses(identityContractID)
    const existing = await sbp('gi.actions/identity/kv/claimNotificationStatus', {
      contractID: identityContractID,
      hash: makeNotificationHash({ ...data, type }),
      timestamp: new Date(sbp('chelonia/time')).getTime()
    })
    // The user might have logged out in the meantime
    if (getIdentityContractID() !== identityContractID) return

    sbp('gi.notifications/emit', type, data, existing ? { timestamp: existing.timestamp, silent: true } : {})
  },
  'gi.notifications/markAsRead' (notification: Notification) {
    runKvAction('gi.notifications/markAsRead', 'gi.actions/identity/kv/markNotificationStatusRead', notification.hash)
  },
  'gi.notifications/markAllAsRead' (groupID: string) {
    const rootState = sbp('chelonia/rootState')
    if (!rootState.notifications) return
    const identityContractID = rootState.loggedIn?.identityContractID
    const status = identityContractID ? sbp('chelonia/kv/read', identityContractID, KV_KEYS.NOTIFICATIONS) || {} : {}
    const hashes = rootState.notifications.items.filter(item => {
      return !(status[item.hash]?.read ?? item.read) && (!groupID || !item.groupID || item.groupID === groupID)
    }).map(item => item.hash)
    runKvAction('gi.notifications/markAllAsRead', 'gi.actions/identity/kv/markNotificationStatusRead', hashes)
  },
  'gi.notifications/remove' (hashes: string | string[]) {
    if (!Array.isArray(hashes)) hashes = [hashes]
    const rootState = sbp('chelonia/rootState')
    if (!rootState.notifications) return
    const hashesSet = new Set(hashes)
    const indices = rootState.notifications.items.map((item, index) => {
      if (hashesSet.has(item.hash)) {
        hashesSet.delete(item.hash)
        return index
      }
      return false
    }).filter((v) => v !== false).sort().map((v, i) => v - i)
    indices.forEach((index) => rootState.notifications.items.splice(index, 1))
    sbp('okTurtles.events/emit', NOTIFICATION_REMOVED, hashes)
  }
})
